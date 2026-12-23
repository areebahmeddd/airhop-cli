// What each control-socket method does, in terms of Airhop's own services
// and stores.
//
// Each follows the path the app's screen for the same action takes, through
// the same functions: sending is the thread's send without its undo window,
// joining is the Join sheet's, adding a contact is Add Contact's for a pasted
// code. Where the app asks a question in a dialog, the command line asked it
// before calling.

import { peerFingerprint, safetyCode } from "@core/crypto/fingerprint";
import { generateChannelKey } from "@core/mesh/rooms/channel-crypto";
import {
  GROUP_MAX_MEMBERS,
  groupFingerprint,
} from "@core/mesh/rooms/group-protocol";
import { MAX_FILE_BYTES } from "@core/mesh/wire/file-packet";
import { hasRemoteMediaMarkerPrefix } from "@core/mesh/wire/message-interaction";
import { PRIVATE_MESSAGE_MAX_CONTENT_BYTES } from "@core/mesh/wire/noise-payload";
import { privateMediaStableID } from "@core/mesh/wire/private-media-id";
import { privateVideoStableID } from "@core/mesh/wire/private-video-id";
import {
  DEFAULT_DM_RELAYS,
  MAX_CUSTOM_RELAYS,
  validateRelayUrl,
} from "@core/nostr/geo-relay";
import { decodeGeohash, encodeGeohash } from "@core/nostr/geohash-presence";
import { newMessageId } from "@core/router/message-router";
import {
  clampPublicText,
  isPublicRoom,
  PUBLIC_MESSAGE_MAX_CHARS,
} from "@features/chat/compose-budget";
import { joinGroupInvite } from "@features/chat/join-group-invite";
import { leaveConversation } from "@features/chat/leave-conversation";
import {
  isBlockedThread,
  setAsideBlockedThread,
} from "@features/chat/set-aside-blocked-thread";
import { readContactCode } from "@features/contacts/read-contact-code";
import { stripIsolates, t } from "@i18n";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import {
  adoptIntoAttachmentCache,
  holdAttachmentFile,
} from "@services/attachment-cache";
import { mediaRefusedNotice } from "@services/attachment-send";
import { applyAirhopLink } from "@services/link-router";
import { clearLocationCache } from "@services/location-service";
import { getMeshService, type MeshService } from "@services/mesh-service";
import { transmitMessage, type SendNotice } from "@services/message-send";
import { applyPresence } from "@services/presence-service";
import { applyInternetAvailability } from "@services/tor-routing";
import { useBlockedStore } from "@store/blocked-store";
import { useChatStore, type ChatMessage } from "@store/chat-store";
import { hasKeys, useContactsStore } from "@store/contacts-store";
import { useGroupStore } from "@store/group-store";
import { useMeshStateStore } from "@store/mesh-state-store";
import { isPerson, usePeerStore } from "@store/peer-store";
import { useSettingsStore } from "@store/settings-store";
import {
  dmChannel,
  GEO_CHANNEL_PRECISION,
  groupChannel,
  groupIDOf,
  isDmChannel,
  isGroupChannel,
  isValidGeohash,
  normalizeGeohash,
  peerIDOfDm,
} from "@utils/channel-key";
import { sortConversationsByActivity } from "@utils/conversation-order";
import {
  channelInviteLink,
  MAX_CHANNEL_NAME,
  parseAirhopLink,
} from "@utils/deep-link";
import { expandEmote } from "@utils/emote";
import { BRIDGE_CHANNEL, canSendMedia } from "@utils/media-policy";
import { resolveDisplayName } from "@utils/peer-display-name";
import { sumUnread } from "@utils/unread";
import { safetyNumberWords } from "@utils/username";
import { truncateToUtf8Bytes, utf8ByteLength } from "@utils/utf8-budget";
import { File, mimeTypeForName, Paths } from "expo-file-system";
import { readNetworkState } from "expo-network";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  API_VERSION,
  type ChatRef,
  type NodeLocationView,
  type RelaysView,
  type SettingsUpdate,
  type SettingsView,
  type StatusView,
} from "../api/protocol";
import {
  invalidParams,
  notFound,
  refused,
  tooLarge,
  unavailable,
} from "../api/rpc-error";
import type { Handlers } from "../api/rpc-server";
import type { BluezBleModule } from "../radio/bluez-ble-module";
import {
  isValidLocation,
  readNodeLocation,
  writeNodeLocation,
  type NodeLocation,
} from "../storage/node-location";
import { downloadName, savedPathFor } from "./downloads";
import { resolveChat, resolveGroup, resolvePeer } from "./references";
import {
  chatKind,
  chatLabel,
  chatView,
  contactView,
  groupView,
  isThreadRow,
  messageView,
  peerView,
  SEALED_MESSAGE_MAX_CHARS,
} from "./views";

// The location channels Airhop resolves from the device's own position. With
// no location set they stay empty, so they are listed only once something
// lands in one.
const LOCATION_LEVELS = new Set(Object.keys(GEO_CHANNEL_PRECISION));

// The default page; a read may ask for more, up to all the chat keeps.
const DEFAULT_READ_LIMIT = 50;

const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export interface HandlerContext {
  version: string;
  airhopVersion: string;
  startedAtMs: number;
  dataDir: string;
  socks5: string | null;
  radio: BluezBleModule;
  nickname: string;
  requestStop(): void;
  wipe(): Promise<{ keysDestroyed: boolean }>;
}

function mesh(): MeshService {
  const service = getMeshService();
  if (service === null) throw unavailable("The mesh is not running");
  return service;
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw invalidParams(`${name} is required`);
  }
  return value;
}

function optionalBoolean(value: unknown, name: string): boolean | undefined {
  if (value !== undefined && typeof value !== "boolean") {
    throw invalidParams(`${name} is true or false`);
  }
  return value;
}

function requireStrings(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw invalidParams(`${name} must be a list of names`);
  }
  return value as string[];
}

function chatRef(channel: string): ChatRef {
  return { chat: channel, label: chatLabel(channel) };
}

function myFingerprint(service: MeshService): string {
  return groupFingerprint(service.getContactCard().noisePubKey);
}

function findRow(channel: string, id: string): ChatMessage {
  const row = (useChatStore.getState().messages[channel] ?? []).find(
    (m) => m.id === id,
  );
  if (row === undefined) throw notFound(`No message ${id} in that chat`);
  return row;
}

function settingsView(): SettingsView {
  const settings = useSettingsStore.getState();
  return {
    gateway: settings.gatewayEnabled,
    bridge: settings.bridgeEnabled,
    internet: settings.internetEnabled,
    presence: useMeshStateStore.getState().presenceStatus,
    location: locationView(),
  };
}

function relaysView(): RelaysView {
  const settings = useSettingsStore.getState();
  return {
    custom: settings.customRelays,
    discovery: settings.geoRelayDiscovery,
    // The pool the client opened, or what it would open while it is down.
    messageRelays: [
      ...(getMeshService()?.getNostrClient()?.activeRelays ??
        DEFAULT_DM_RELAYS),
    ],
    connected: useMeshStateStore.getState().nostrConnected,
  };
}

function locationView(): NodeLocationView | null {
  const location = readNodeLocation();
  if (location === null) return null;
  const precision = GEO_CHANNEL_PRECISION["#block"] ?? 7;
  return {
    ...location,
    geohash: encodeGeohash(location.lat, location.lng, precision),
  };
}

function parseLocation(value: SettingsUpdate["location"]): NodeLocation | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object")
    throw invalidParams("location is a geohash or lat and lng");
  if ("geohash" in value) {
    const geohash = normalizeGeohash(String(value.geohash));
    if (!isValidGeohash(geohash)) throw invalidParams("That is not a geohash");
    return decodeGeohash(geohash);
  }
  const location = { lat: Number(value.lat), lng: Number(value.lng) };
  if (!isValidLocation(location)) {
    throw invalidParams("Latitude is within ±90 and longitude within ±180");
  }
  return location;
}

// A new position reaches the location channels and the bridge the way a
// granted permission does in the app: the cached fix goes, and both
// re-resolve their cell.
function applyLocation(
  location: NodeLocation | null,
  service: MeshService,
): void {
  writeNodeLocation(location);
  clearLocationCache();
  useMeshStateStore.getState().setLocationGranted(location !== null);
  service.refreshGeoChannels();
}

// The words a DM, a group or a room will carry, with the app's own budgets,
// refused rather than cut: on a command line there is no composer to stop
// the typing, and a silent trim changes what was said.
function composeText(
  channel: string,
  typed: unknown,
  nickname: string,
): string {
  if (typeof typed !== "string") throw invalidParams("text is required");
  const text = typed.trim();
  if (text.length === 0) throw invalidParams("Nothing to send");
  const isDM = isDmChannel(channel);
  const sealed = useChatStore.getState().channelKeys[channel] !== undefined;
  const publicRoom = isPublicRoom(channel, sealed);
  const emote = expandEmote(text, nickname, isDM);
  if (emote.kind === "needs-target") {
    throw invalidParams(`${emote.command} needs a @name to aim at`);
  }
  if (emote.kind === "emote") {
    // An emote is decoration that can outgrow its command, so it is clamped
    // as the app clamps it.
    if (isDM)
      return truncateToUtf8Bytes(emote.text, PRIVATE_MESSAGE_MAX_CONTENT_BYTES);
    return publicRoom ? clampPublicText(emote.text) : emote.text;
  }
  if (isDM && utf8ByteLength(text) > PRIVATE_MESSAGE_MAX_CONTENT_BYTES) {
    throw tooLarge(
      `A direct message carries at most ${String(PRIVATE_MESSAGE_MAX_CONTENT_BYTES)} bytes; this is ${String(utf8ByteLength(text))}`,
    );
  }
  if (publicRoom && Array.from(text).length > PUBLIC_MESSAGE_MAX_CHARS) {
    throw tooLarge(
      `A public room shows at most ${String(PUBLIC_MESSAGE_MAX_CHARS)} characters a message; this is ${String(Array.from(text).length)}`,
    );
  }
  if (
    !isDM &&
    !publicRoom &&
    Array.from(text).length > SEALED_MESSAGE_MAX_CHARS
  ) {
    throw tooLarge(
      `A message here carries at most ${String(SEALED_MESSAGE_MAX_CHARS)} characters; this is ${String(Array.from(text).length)}`,
    );
  }
  return text;
}

// What opening a DM from the app's peer list does: the conversation exists,
// and a Noise session starts if none is up.
function openDm(peerID: string, service: MeshService): string {
  if (peerID === service.peerID) throw refused("That is this node");
  if (useBlockedStore.getState().isBlocked(peerID)) {
    throw refused("That peer is blocked; airhop peer unblock them first");
  }
  const channel = dmChannel(peerID);
  const chat = useChatStore.getState();
  if (!chat.channels.includes(channel)) {
    chat.addChannel(channel);
    service.prepareDmSession(peerID);
  }
  return channel;
}

// The strip the thread shows above the composer after a send.
function noticeText(notice: SendNotice): string {
  switch (notice) {
    case "queued":
      return t("chat.thread.no_route");
    case "no-reach":
      return useSettingsStore.getState().internetEnabled
        ? t("chat.thread.no_reach")
        : t("chat.thread.no_reach_offline");
    case "gateway":
      return t("chat.thread.via_gateway");
    case "no-group-key":
      return t("chat.thread.no_group_key");
    case "group-queued":
      return t("chat.thread.group_queued");
  }
}

// Why a file never left, in the words the thread shows under it. A file
// takes only a direct link, so unlike a message it is neither queued nor
// carried: it failed.
function fileRefusalText(channel: string): string {
  switch (mediaRefusedNotice(channel, "document")) {
    case "media-securing":
      return t("chat.thread.media_securing");
    case "media-unsupported":
      return t("chat.thread.media_unsupported");
    case "media-far":
      return t("chat.thread.attach_note");
    default:
      return noticeText("no-reach");
  }
}

// A conversation this node may write into right now.
function checkWritable(channel: string): void {
  if (
    isDmChannel(channel) &&
    useBlockedStore.getState().isBlocked(peerIDOfDm(channel))
  ) {
    throw refused("That peer is blocked; airhop peer unblock them first");
  }
  if (isGroupChannel(channel)) {
    const id = groupIDOf(channel);
    const groups = useGroupStore.getState();
    if (groups.invite(id) !== undefined && groups.get(id) === undefined) {
      throw refused("That group is an invite; airhop group accept it first");
    }
    if (groups.get(id) === undefined)
      throw refused("This node is no longer in that group");
  }
}

function resolveInvite(reference: string): string {
  const raw = reference.trim().replace(/^group:/, "");
  const invites = useGroupStore.getState().invites;
  const byID = invites.filter((invite) => invite.groupID === raw.toLowerCase());
  if (byID.length === 1) return byID[0].groupID;
  const byName = invites.filter(
    (invite) => stripIsolates(invite.name).toLowerCase() === raw.toLowerCase(),
  );
  if (byName.length === 1) return byName[0].groupID;
  if (byName.length > 1)
    throw invalidParams(`More than one invite is called ${raw}; use its id`);
  throw notFound(`No invite called ${raw}`);
}

// Group members are named like peers, and must be people this node has keys
// for: a roster entry is a key, not a name.
function memberCandidates(
  references: string[],
  service: MeshService,
): string[] {
  const peerIDs = references.map((reference) => {
    const peerID = resolvePeer(reference);
    const peer = usePeerStore.getState().getPeer(peerID);
    const contact = useContactsStore.getState().getContact(peerID);
    const hasNoiseKey =
      (peer !== undefined &&
        peer.noisePubKeyHex.length > 0 &&
        isPerson(peer)) ||
      hasKeys(contact);
    if (!hasNoiseKey || peerID === service.peerID) {
      throw refused(
        `${reference} cannot join a group: this node holds no keys for them yet`,
      );
    }
    return peerID;
  });
  return [...new Set(peerIDs)];
}

// A roster counts its creator; Airhop refuses one past GROUP_MAX_MEMBERS
// without saying why, so the reason is given here first.
function checkRosterSize(size: number): void {
  if (size > GROUP_MAX_MEMBERS) {
    throw refused(
      `A group holds at most ${String(GROUP_MAX_MEMBERS)} people, its creator included`,
    );
  }
}

// A name whose stable ID is already a row in the chat (the same voice note or
// photo sent twice) would be taken for the first copy by the receiver, so it
// goes out as `name (1)`, which derives no stable ID.
function unusedMediaName(
  channel: string,
  name: string,
  stableIDFor: (name: string) => string | null,
): string {
  const rows = useChatStore.getState().messages[channel] ?? [];
  const taken = (candidate: string): boolean => {
    const id = stableIDFor(candidate);
    return id !== null && rows.some((m) => m.id === id);
  };
  if (!taken(name)) return name;
  const extension = path.extname(name);
  const stem = name.slice(0, name.length - extension.length);
  let n = 1;
  while (taken(`${stem} (${String(n)})${extension}`)) n += 1;
  return `${stem} (${String(n)})${extension}`;
}

export function createHandlers(context: HandlerContext): Handlers {
  return {
    hello: () => ({ apiVersion: API_VERSION, version: context.version }),

    status: (): StatusView => {
      const meshState = useMeshStateStore.getState();
      const settings = useSettingsStore.getState();
      const chat = useChatStore.getState();
      const peers = [...usePeerStore.getState().peers.values()];
      const radio = context.radio.describe();
      const service = getMeshService();
      return {
        apiVersion: API_VERSION,
        version: context.version,
        airhopVersion: context.airhopVersion,
        pid: process.pid,
        startedAtMs: context.startedAtMs,
        dataDir: context.dataDir,
        peerID: service?.peerID ?? "",
        nickname: context.nickname,
        bluetooth: {
          adapter: radio.adapter,
          address: radio.address,
          poweredOn: radio.poweredOn,
          advertising: radio.advertising,
          scanning: radio.scanning,
          links: radio.links.length,
          problem: radio.problem,
          blocker: meshState.bleBlocker,
        },
        internet: {
          enabled: settings.internetEnabled,
          online: readNetworkState().isConnected === true,
          relaysConnected: meshState.nostrConnected,
          socks5: context.socks5,
        },
        roles: {
          relay: true,
          courier: true,
          gateway: settings.gatewayEnabled,
          bridge: settings.bridgeEnabled,
          bridgeActive: meshState.bridgeActive,
        },
        presence: meshState.presenceStatus,
        location: locationView(),
        peersNearby: peers.filter(isPerson).length,
        peersDirect: peers.filter((p) => p.isDirect === true).length,
        unread: sumUnread(chat.unreadCounts, chat.mutedChannels),
        wipeIncomplete: meshState.wipeIncomplete,
      };
    },

    identity: () => {
      const service = mesh();
      const card = service.getContactCard();
      return {
        peerID: service.peerID,
        nickname: context.nickname,
        safetyWords: safetyNumberWords(
          safetyCode(peerFingerprint(card.noisePubKey, card.signingPubKey)),
        ),
        keyFingerprint: groupFingerprint(card.noisePubKey),
        contactCode: service.getContactQR(),
      };
    },

    safetyWords: (params) => {
      const service = mesh();
      const peerID = resolvePeer(requireString(params.peer, "peer"));
      const contact = useContactsStore.getState().getContact(peerID);
      if (!hasKeys(contact)) {
        throw refused(
          "This node holds no keys for them; airhop contact add their contact code first",
        );
      }
      const ours = service.getContactCard();
      return {
        peerID,
        name: stripIsolates(resolveDisplayName(peerID)),
        ours: safetyNumberWords(
          safetyCode(peerFingerprint(ours.noisePubKey, ours.signingPubKey)),
        ),
        theirs: safetyNumberWords(
          safetyCode(
            peerFingerprint(
              hexToBytes(contact.noisePubKeyHex),
              hexToBytes(contact.signingPubKeyHex),
            ),
          ),
        ),
      };
    },

    peers: () =>
      [...usePeerStore.getState().peers.values()]
        .map(peerView)
        .sort(
          (a, b) =>
            Number(b.direct) - Number(a.direct) || b.lastSeenMs - a.lastSeenMs,
        ),

    chats: (params) => {
      const chat = useChatStore.getState();
      const { isBlocked } = useBlockedStore.getState();
      const all = params.all === true;
      const located = readNodeLocation() !== null;
      return sortConversationsByActivity(
        chat.channels,
        chat.messages,
        chat.pinnedChannels,
      )
        .filter((channel) => !isBlockedThread(channel, isBlocked))
        .filter(
          (channel) =>
            all ||
            located ||
            !LOCATION_LEVELS.has(channel) ||
            (chat.messages[channel]?.length ?? 0) > 0,
        )
        .map(chatView);
    },

    read: (params) => {
      const channel = resolveChat(requireString(params.chat, "chat"));
      const limit: unknown = params.limit ?? DEFAULT_READ_LIMIT;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1) {
        throw invalidParams("limit is a whole number of 1 or more");
      }
      const rows = useChatStore.getState().messages[channel] ?? [];
      if (params.markRead === true) markRead(channel);
      const thread = rows.filter(isThreadRow);
      return {
        chat: chatView(channel),
        messages: thread.slice(-limit).map(messageView),
      };
    },

    markRead: (params) => {
      const channel = resolveChat(requireString(params.chat, "chat"));
      markRead(channel);
      return chatRef(channel);
    },

    send: (params) => {
      const service = mesh();
      let channel = resolveChat(requireString(params.chat, "chat"), {
        create: true,
      });
      if (isDmChannel(channel)) channel = openDm(peerIDOfDm(channel), service);
      checkWritable(channel);
      const text = composeText(channel, params.text, context.nickname);
      const nearby = params.nearbyOnly === true && channel === BRIDGE_CHANNEL;
      const msg: ChatMessage = {
        id: newMessageId(),
        channel,
        senderID: service.peerID,
        senderNickname: context.nickname,
        text,
        timestampMs: Date.now(),
        isMine: true,
        status: "sending",
        ...(nearby ? { nearbyOnly: true } : {}),
      };
      const chat = useChatStore.getState();
      chat.addChannel(channel);
      chat.addMessage(msg);
      let notice: SendNotice | null = null;
      transmitMessage(msg, {
        notice: (next) => {
          notice ??= next;
        },
      });
      const stored = (useChatStore.getState().messages[channel] ?? []).find(
        (m) => m.id === msg.id,
      );
      return {
        message: messageView(stored ?? msg),
        notice:
          notice === null ? null : { code: notice, text: noticeText(notice) },
      };
    },

    sendFile: async (params) => {
      const service = mesh();
      let channel = resolveChat(requireString(params.chat, "chat"), {
        create: true,
      });
      if (isDmChannel(channel)) channel = openDm(peerIDOfDm(channel), service);
      checkWritable(channel);
      if (!canSendMedia(channel)) {
        throw refused(
          "Files go only to #bluetooth and direct messages over Bluetooth",
        );
      }
      const picked = path.basename(requireString(params.name, "name"));
      if (
        typeof params.dataBase64 !== "string" ||
        !BASE64.test(params.dataBase64)
      ) {
        throw invalidParams("dataBase64 must be base64");
      }
      const bytes = Buffer.from(params.dataBase64, "base64");
      if (bytes.length === 0) throw invalidParams("The file is empty");
      if (bytes.length > MAX_FILE_BYTES) {
        throw tooLarge(
          `Airhop sends files up to ${String(MAX_FILE_BYTES / 1024 / 1024)} MiB; this is ${(bytes.length / 1024 / 1024).toFixed(1)} MiB`,
        );
      }
      const dmPeer = isDmChannel(channel) ? peerIDOfDm(channel) : null;
      const stableIDFor = (fileName: string): string | null =>
        dmPeer === null
          ? null
          : (privateMediaStableID(service.peerID, dmPeer, fileName) ??
            privateVideoStableID(service.peerID, dmPeer, fileName));
      const name = unusedMediaName(channel, picked, stableIDFor);
      if (
        params.mimeType !== undefined &&
        typeof params.mimeType !== "string"
      ) {
        throw invalidParams("mimeType is a string");
      }
      const mimeType = params.mimeType ?? mimeTypeForName(name);
      const staged = path.join(
        fileURLToPath(Paths.cache.uri),
        `.incoming-${newMessageId()}`,
      );
      writeFileSync(staged, bytes, { mode: 0o600 });
      const uri = await adoptIntoAttachmentCache(
        pathToFileURL(staged).href,
        name,
      );

      const msg: ChatMessage = {
        id: stableIDFor(name) ?? newMessageId(),
        channel,
        senderID: service.peerID,
        senderNickname: context.nickname,
        text: "",
        timestampMs: Date.now(),
        isMine: true,
        attachment: {
          type: "document",
          uri,
          name,
          mimeType,
          sizeBytes: bytes.length,
        },
        status: "sending",
      };
      const release = holdAttachmentFile(uri);
      const chat = useChatStore.getState();
      chat.addChannel(channel);
      chat.addMessage(msg);
      let reached: boolean;
      try {
        const fileBytes = await new File(uri).bytes();
        reached = service.sendAttachment(
          channel,
          fileBytes,
          { type: "document", name, mimeType, durationMs: 0 },
          (delivered) => {
            useChatStore
              .getState()
              .setMessageStatus(channel, msg.id, delivered ? "sent" : "failed");
          },
        );
      } catch (error) {
        useChatStore.getState().setMessageStatus(channel, msg.id, "failed");
        throw error;
      } finally {
        release();
      }
      // The row stays, marked failed, as the app keeps it.
      if (!reached) {
        useChatStore.getState().setMessageStatus(channel, msg.id, "failed");
        throw refused(fileRefusalText(channel));
      }
      return { message: messageView(findRow(channel, msg.id)) };
    },

    getFile: async (params) => {
      const channel = resolveChat(requireString(params.chat, "chat"));
      const row = findRow(channel, requireString(params.message, "message"));
      const attachment = row.attachment;
      if (attachment === undefined) {
        throw hasRemoteMediaMarkerPrefix(row.text)
          ? refused("Sent over the internet; this node does not fetch it")
          : notFound("That message has no file");
      }
      const saved = row.isMine ? null : savedPathFor(channel, row.id);
      const file =
        saved !== null
          ? new File(pathToFileURL(saved).href)
          : new File(attachment.uri);
      if (!file.exists) throw notFound("The file is no longer on this node");
      const bytes = await file.bytes();
      return {
        name: downloadName(attachment.name ?? file.name),
        mimeType: attachment.mimeType ?? null,
        dataBase64: Buffer.from(bytes).toString("base64"),
      };
    },

    openDm: (params) => {
      const service = mesh();
      return chatRef(
        openDm(resolvePeer(requireString(params.peer, "peer")), service),
      );
    },

    joinChannel: (params) => {
      mesh();
      const raw = requireString(params.link, "link").trim();
      // A bare #name is the public room a keyless invite link opens.
      const link = parseAirhopLink(
        raw.startsWith("#")
          ? `airhop://channel/${encodeURIComponent(raw.slice(1))}`
          : raw,
      );
      if (link === null) {
        throw invalidParams(
          "Not an Airhop link. A channel invite looks like airhop://channel/name?k=…",
        );
      }
      const outcome = applyAirhopLink(link);
      if ("refused" in outcome) {
        throw refused(
          outcome.refused === "conflict"
            ? "That contact card names a different key from the one held for this peer"
            : "That link is damaged or its key is not valid",
        );
      }
      return chatRef(outcome.channel);
    },

    joinLocation: (params) => {
      const service = mesh();
      const geohash = normalizeGeohash(
        requireString(params.geohash, "geohash"),
      );
      if (!isValidGeohash(geohash)) {
        throw invalidParams(
          "A geohash is 2 to 12 characters of 0-9 and b-z (no a, i, l, o)",
        );
      }
      return chatRef(
        service.localGeoChannelFor(geohash) ?? service.joinGeohash(geohash),
      );
    },

    createChannel: (params) => {
      mesh();
      const name = requireString(params.name, "name")
        .trim()
        .replace(/^#*/, "#");
      const bare = name.slice(1);
      if (bare.length < 1) throw invalidParams("Name the channel");
      if (bare.length > MAX_CHANNEL_NAME) {
        throw invalidParams(
          `A channel name is at most ${String(MAX_CHANNEL_NAME)} characters`,
        );
      }
      // The app's link parser refuses both, so such a name would make a dead
      // link.
      if (/[\s\p{Cc}]/u.test(bare)) {
        throw invalidParams(
          "A channel name has no spaces or control characters",
        );
      }
      const chat = useChatStore.getState();
      const lowered = name.toLowerCase();
      const taken = chat.channels.some(
        (c) =>
          !isDmChannel(c) && !isGroupChannel(c) && c.toLowerCase() === lowered,
      );
      if (taken) throw refused(`${name} already exists here`);
      const overNostr = params.overInternet === true;
      // Every channel made here is end-to-end encrypted under a fresh key,
      // shared only through its invite link, as in the app.
      const key = generateChannelKey();
      const label = chat.joinPrivateChannel(name, key, overNostr);
      return {
        ...chatRef(label),
        link: channelInviteLink(label, key, overNostr),
      };
    },

    inviteLink: (params) => {
      const channel = resolveChat(requireString(params.chat, "chat"));
      const kind = chatKind(channel);
      if (kind !== "private" && kind !== "public") {
        throw refused("Only a #channel has an invite link");
      }
      const chat = useChatStore.getState();
      const key = chat.channelKeys[channel];
      return {
        ...chatRef(channel),
        link: channelInviteLink(
          channel,
          key,
          chat.channelReach[channel] === "ble+nostr",
        ),
      };
    },

    leave: (params) => {
      const channel = resolveChat(requireString(params.chat, "chat"));
      // Named before it goes, while its name can still be found.
      const left = chatRef(channel);
      leaveConversation(channel);
      return left;
    },

    groups: () => {
      const service = mesh();
      const groups = useGroupStore.getState();
      const mine = myFingerprint(service);
      return {
        groups: groups.groups.map((group) => groupView(group, mine)),
        invites: groups.invites.map((invite) => ({
          id: invite.groupID,
          name: stripIsolates(invite.name),
          memberCount: invite.members.length,
          receivedAtMs: invite.receivedAtMs,
        })),
      };
    },

    createGroup: (params) => {
      const service = mesh();
      const name = requireString(params.name, "name").trim();
      const members = memberCandidates(
        requireStrings(params.members, "members"),
        service,
      );
      checkRosterSize(members.length + 1);
      const groupID = service.createGroup(name, members);
      if (groupID === null) throw refused("The group could not be created");
      const channel = groupChannel(groupID);
      useChatStore.getState().addChannel(channel);
      return chatRef(channel);
    },

    addGroupMembers: (params) => {
      const service = mesh();
      const groupID = resolveGroup(requireString(params.group, "group"));
      const members = memberCandidates(
        requireStrings(params.members, "members"),
        service,
      );
      if (!service.isGroupCreator(groupID)) {
        throw refused("Only the group's creator changes who is in it");
      }
      // A fingerprint is SHA-256 of the Noise key and a peer ID its first 16
      // hex characters, so the roster names its peers without a lookup.
      const roster = useGroupStore.getState().get(groupID)?.members ?? [];
      const inIt = new Set(roster.map((m) => m.fingerprint.slice(0, 16)));
      const newcomers = members.filter((peerID) => !inIt.has(peerID));
      if (newcomers.length === 0)
        throw refused("They are in the group already");
      checkRosterSize(roster.length + newcomers.length);
      if (!service.addGroupMembers(groupID, newcomers)) {
        throw refused("The group could not be changed");
      }
      return chatRef(groupChannel(groupID));
    },

    removeGroupMember: (params) => {
      const service = mesh();
      const groupID = resolveGroup(requireString(params.group, "group"));
      if (!service.isGroupCreator(groupID)) {
        throw refused("Only the group's creator changes who is in it");
      }
      const group = useGroupStore.getState().get(groupID);
      const reference = requireString(params.member, "member")
        .trim()
        .replace(/^@/, "");
      const lowered = reference.toLowerCase();
      const members = group?.members ?? [];
      const byKey = members.filter(
        (m) =>
          m.fingerprint === lowered || m.fingerprint.slice(0, 16) === lowered,
      );
      const matches =
        byKey.length > 0
          ? byKey
          : members.filter(
              (m) => stripIsolates(m.nickname).toLowerCase() === lowered,
            );
      if (matches.length > 1) {
        throw invalidParams(
          `More than one member is called ${reference}; use their key`,
        );
      }
      const member = matches[0];
      if (member === undefined)
        throw notFound(`No member ${reference} in that group`);
      if (!service.removeGroupMember(groupID, member.fingerprint)) {
        throw refused("The creator cannot be removed");
      }
      return chatRef(groupChannel(groupID));
    },

    acceptInvite: (params) => {
      mesh();
      const groupID = resolveInvite(requireString(params.invite, "invite"));
      const channel = groupChannel(groupID);
      if (!joinGroupInvite(channel)) throw notFound("No invite to that group");
      return chatRef(channel);
    },

    declineInvite: (params) => {
      const groupID = resolveInvite(requireString(params.invite, "invite"));
      leaveConversation(groupChannel(groupID));
      return { invite: groupID };
    },

    contacts: () =>
      useContactsStore
        .getState()
        .all()
        .map(contactView)
        .sort((a, b) => a.name.localeCompare(b.name)),

    addContact: (params) => {
      const service = mesh();
      const raw = requireString(params.code, "code").trim();
      const code = readContactCode(raw);
      if (code === "expired") {
        throw refused(
          "That contact code has expired; ask them to show it again",
        );
      }
      if (code === "tampered")
        throw refused("That contact code is damaged or forged");
      if (code !== null) {
        // Pasted, never scanned in person: it may introduce a peer, never
        // replace the keys already held for one, and is not verified.
        const result = service.addVerifiedContact(code, { inPerson: false });
        if (result === "conflict") {
          throw refused(
            "That card names a different key from the one held for this peer",
          );
        }
        if (result !== "added")
          throw refused("That contact code is damaged or forged");
        useContactsStore.getState().addContact({
          peerID: code.peerID,
          noisePubKeyHex: bytesToHex(code.noisePubKey),
          signingPubKeyHex: bytesToHex(code.signingPubKey),
          nickname: code.nickname,
          addedAtMs: Date.now(),
          source: "link",
          ...(code.nostrPubKey !== undefined
            ? { nostrPubkeyHex: bytesToHex(code.nostrPubKey) }
            : {}),
        });
        return {
          peerID: code.peerID,
          name: stripIsolates(resolveDisplayName(code.peerID)),
          withKeys: true,
        };
      }
      const link = parseAirhopLink(raw);
      const bare = raw.toLowerCase();
      const peerID =
        link?.kind === "peer"
          ? link.peerID
          : /^[0-9a-f]{16}$/.test(bare)
            ? bare
            : null;
      if (peerID === null) {
        throw invalidParams(
          "Not a contact code, an airhop://peer link or a peer ID",
        );
      }
      if (peerID === service.peerID) throw refused("That is this node");
      // An ID proves nothing and seeds no session: the contact is kept, with
      // no keys, as Add Contact keeps a typed one.
      if (useContactsStore.getState().getContact(peerID) === undefined) {
        useContactsStore.getState().addContact({
          peerID,
          noisePubKeyHex: "",
          signingPubKeyHex: "",
          nickname: "",
          addedAtMs: Date.now(),
          source: "manual",
        });
      }
      return {
        peerID,
        name: stripIsolates(resolveDisplayName(peerID)),
        withKeys: false,
      };
    },

    verifyContact: (params) => {
      const peerID = resolvePeer(requireString(params.peer, "peer"));
      const contact = useContactsStore.getState().getContact(peerID);
      if (!hasKeys(contact)) {
        throw refused(
          "This node holds no keys for them; airhop contact add their contact code first",
        );
      }
      useContactsStore.getState().markVerified(peerID);
      return { peerID, name: stripIsolates(resolveDisplayName(peerID)) };
    },

    renameContact: (params) => {
      const peerID = resolvePeer(requireString(params.peer, "peer"));
      if (typeof params.name !== "string")
        throw invalidParams("name is required");
      const contact = useContactsStore.getState().getContact(peerID);
      if (!hasKeys(contact)) {
        throw refused(
          "Only a contact whose keys this node holds can be renamed",
        );
      }
      useContactsStore.getState().setLocalNickname(peerID, params.name.trim());
      return { peerID, name: stripIsolates(resolveDisplayName(peerID)) };
    },

    removeContact: (params) => {
      const peerID = resolvePeer(requireString(params.peer, "peer"));
      if (useContactsStore.getState().getContact(peerID) === undefined) {
        throw notFound("That peer is not a contact");
      }
      useContactsStore.getState().removeContact(peerID);
      return { peerID };
    },

    blocked: () =>
      useBlockedStore.getState().blockedPeerIDs.map((peerID) => ({
        peerID,
        name: stripIsolates(resolveDisplayName(peerID)),
      })),

    block: (params) => {
      const peerID = resolvePeer(requireString(params.peer, "peer"));
      const service = getMeshService();
      if (peerID === service?.peerID) throw refused("That is this node");
      useBlockedStore.getState().blockPeer(peerID);
      // Their live session goes too, as when the app blocks from a thread.
      service?.forgetPeer(peerID);
      // After forgetPeer, which records the Nostr aliases whose threads go
      // with theirs. Read in the store only, so no receipt is sent.
      setAsideBlockedThread(dmChannel(peerID));
      return { peerID, name: stripIsolates(resolveDisplayName(peerID)) };
    },

    unblock: (params) => {
      const peerID = resolvePeer(requireString(params.peer, "peer"));
      if (!useBlockedStore.getState().isBlocked(peerID))
        throw notFound("That peer is not blocked");
      useBlockedStore.getState().unblockPeer(peerID);
      return { peerID, name: stripIsolates(resolveDisplayName(peerID)) };
    },

    settings: () => settingsView(),

    updateSettings: (params) => {
      const service = mesh();
      const settings = useSettingsStore.getState();
      // Everything is checked before anything changes, so a refused update
      // leaves every setting as it was.
      const internet = optionalBoolean(params.internet, "internet");
      const gateway = optionalBoolean(params.gateway, "gateway");
      const bridge = optionalBoolean(params.bridge, "bridge");
      if (
        params.presence !== undefined &&
        !["online", "away", "invisible"].includes(params.presence)
      ) {
        throw invalidParams("presence is online, away or invisible");
      }
      const location =
        params.location === undefined
          ? undefined
          : parseLocation(params.location);
      if (internet !== undefined) {
        // Tor follows the internet switch and goes first, as on the Network
        // screen.
        applyInternetAvailability(internet);
        settings.setInternetEnabled(internet);
        service.applyInternetEnabled(internet);
      }
      if (gateway !== undefined) settings.setGatewayEnabled(gateway);
      if (bridge !== undefined) settings.setBridgeEnabled(bridge);
      if (params.presence !== undefined)
        applyPresence(params.presence, context.nickname);
      if (location !== undefined) applyLocation(location, service);
      return settingsView();
    },

    relays: () => relaysView(),

    // The Network screen's checks, said rather than skipped: the store
    // ignores a repeat, a full list and a discovery switch with no relay of
    // its own to fall back to.
    updateRelays: (params) => {
      const settings = useSettingsStore.getState();
      const discovery = optionalBoolean(params.discovery, "discovery");
      const relayURL = (value: unknown, name: string): string => {
        const url = validateRelayUrl(requireString(value, name));
        if (url === null) {
          throw invalidParams(
            "A relay is a public wss:// address with no path, such as wss://relay.example.com",
          );
        }
        return url;
      };
      const add =
        params.add === undefined ? undefined : relayURL(params.add, "add");
      const remove =
        params.remove === undefined
          ? undefined
          : relayURL(params.remove, "remove");
      let custom = settings.customRelays;
      if (add !== undefined) {
        if (custom.includes(add))
          throw refused(`${add} is already in the list`);
        if (custom.length >= MAX_CUSTOM_RELAYS) {
          throw refused(
            `The list holds at most ${String(MAX_CUSTOM_RELAYS)} relays`,
          );
        }
        custom = [...custom, add];
      }
      if (remove !== undefined) {
        if (!custom.includes(remove))
          throw notFound(`${remove} is not in the list`);
        custom = custom.filter((url) => url !== remove);
      }
      if (discovery === false && custom.length === 0) {
        throw refused(
          "Add a relay first: with discovery off, only the node's own relays are used",
        );
      }
      if (add !== undefined) settings.addCustomRelay(add);
      // Removing the last one turns discovery back on, as in the app.
      if (remove !== undefined) settings.removeCustomRelay(remove);
      if (discovery !== undefined) settings.setGeoRelayDiscovery(discovery);
      return relaysView();
    },

    wipe: (params) => {
      if (params.confirm !== true)
        throw invalidParams("A wipe needs confirm: true");
      return context.wipe();
    },

    shutdown: () => {
      context.requestStop();
      return { stopping: true };
    },

    subscribe: (_params, connection) => {
      connection.subscribe();
      return { subscribed: true };
    },
  };
}

// What opening a thread does: the count clears, and a DM's receipts and
// rings are answered with it, though never to a blocked peer.
function markRead(channel: string): void {
  useChatStore.getState().markChannelRead(channel);
  if (!isDmChannel(channel)) return;
  const peerID = peerIDOfDm(channel);
  if (useBlockedStore.getState().isBlocked(peerID)) return;
  getMeshService()?.sendReadReceipts(peerID);
  getMeshService()?.acknowledgeRingsIn(channel, peerID);
}
