// Airhop's store records, as the control socket shows them.
//
// Every name and line goes through Airhop's own display rules (contact
// labels, group names, system rows in the catalog's words), with the
// directional isolates its translator adds stripped: a terminal draws them as
// stray glyphs.

import { groupFingerprint } from "@core/mesh/rooms/group-protocol";
import {
  hasRemoteMediaMarkerPrefix,
  parseReaction,
  parseRemoteMediaMarker,
  type RemoteMediaKind,
} from "@core/mesh/wire/message-interaction";
import { PRIVATE_MESSAGE_MAX_CONTENT_BYTES } from "@core/mesh/wire/noise-payload";
import {
  isPublicRoom,
  PUBLIC_MESSAGE_MAX_CHARS,
} from "@features/chat/compose-budget";
import { stripIsolates, t } from "@i18n";
import { hexToBytes } from "@noble/hashes/utils.js";
import { useBlockedStore } from "@store/blocked-store";
import type { ChatMessage } from "@store/chat-store";
import { useChatStore } from "@store/chat-store";
import {
  isVerified,
  useContactsStore,
  type Contact,
} from "@store/contacts-store";
import type { StoredGroup } from "@store/group-store";
import { isPerson, usePeerStore, type NearbyPeer } from "@store/peer-store";
import {
  GEO_CHANNEL_PRECISION,
  groupChannel,
  isDmChannel,
  isGroupChannel,
  isManualGeoChannel,
  peerIDOfDm,
} from "@utils/channel-key";
import {
  channelLabel,
  conversationDisplayName,
} from "@utils/conversation-display-name";
import { lastActivityMs } from "@utils/conversation-order";
import { messagePreviewText } from "@utils/message-preview";
import { messageBody, messageText } from "@utils/message-text";
import {
  resolveDisplayName,
  resolvePeerOwnName,
} from "@utils/peer-display-name";
import { previewRow } from "@utils/thread-interactions";
import type {
  AttachmentView,
  ChatKind,
  ChatView,
  ContactView,
  GroupView,
  MessageView,
  PeerView,
} from "../api/protocol";
import { savedPathFor } from "./downloads";

export function chatKind(channel: string): ChatKind {
  if (isDmChannel(channel)) return "dm";
  if (isGroupChannel(channel)) return "group";
  if (isManualGeoChannel(channel) || channel in GEO_CHANNEL_PRECISION)
    return "location";
  if (useChatStore.getState().channelKeys[channel] !== undefined)
    return "private";
  return "public";
}

export function chatLabel(channel: string): string {
  if (isDmChannel(channel))
    return stripIsolates(resolveDisplayName(peerIDOfDm(channel)));
  if (isGroupChannel(channel))
    return stripIsolates(conversationDisplayName(channel));
  return stripIsolates(channelLabel(channel));
}

export function chatView(channel: string): ChatView {
  const chat = useChatStore.getState();
  const messages = chat.messages[channel] ?? [];
  const last = previewRow(messages);
  return {
    id: channel,
    kind: chatKind(channel),
    label: chatLabel(channel),
    unread: chat.unreadCounts[channel] ?? 0,
    muted: chat.mutedChannels.includes(channel),
    pinned: chat.pinnedChannels.includes(channel),
    overInternet:
      chatKind(channel) === "location" ||
      chat.channelReach[channel] === "ble+nostr",
    teleported: isManualGeoChannel(channel),
    verified:
      isDmChannel(channel) &&
      isVerified(useContactsStore.getState().getContact(peerIDOfDm(channel))),
    lastActivityMs: lastActivityMs(channel, chat.messages),
    preview:
      last === undefined ? null : stripIsolates(messagePreviewText(last)),
    composeLimit: composeLimit(channel),
  };
}

// The ceiling Airhop's composer puts on every conversation (its maxLength),
// which is the only one a group or a private channel has: a runaway paste
// cannot build a packet nothing will carry.
export const SEALED_MESSAGE_MAX_CHARS = 2000;

export function composeLimit(
  channel: string,
): NonNullable<ChatView["composeLimit"]> {
  if (isDmChannel(channel)) {
    return { max: PRIVATE_MESSAGE_MAX_CONTENT_BYTES, unit: "bytes" };
  }
  const sealed = useChatStore.getState().channelKeys[channel] !== undefined;
  return isPublicRoom(channel, sealed)
    ? { max: PUBLIC_MESSAGE_MAX_CHARS, unit: "characters" }
    : { max: SEALED_MESSAGE_MAX_CHARS, unit: "characters" };
}

// The app draws a reaction as a chip on the message it names, never as a
// bubble. A terminal has no chips, so a thread leaves the row out.
export function isThreadRow(msg: ChatMessage): boolean {
  if (msg.isSystem === true || msg.systemKey !== undefined) return true;
  return parseReaction(msg.text) === null;
}

const REMOTE_ATTACHMENT_TYPE: Record<RemoteMediaKind, AttachmentView["type"]> =
  {
    image: "image",
    audio: "voice",
    file: "document",
  };

// A photo, voice note or file sent over the internet arrives as a marker
// holding its URL and key, a capability to the plaintext. The node never
// fetches it, so it shows as what it carries and the marker stays out of every
// client.
function remoteAttachment(msg: ChatMessage): AttachmentView | null {
  if (msg.systemKey !== undefined) return null;
  const media = parseRemoteMediaMarker(messageBody(msg));
  if (media === null) return null;
  return {
    type: REMOTE_ATTACHMENT_TYPE[media.kind],
    name: media.fileName,
    sizeBytes: media.sizeBytes,
    durationMs: null,
    path: null,
  };
}

// A marker this side cannot read still carries a key, so it is never shown
// as text either.
function shownText(msg: ChatMessage): string {
  if (msg.systemKey === undefined && hasRemoteMediaMarkerPrefix(msg.text)) {
    return stripIsolates(t("chat.remote_media.body"));
  }
  return stripIsolates(messageText(msg));
}

export function messageView(msg: ChatMessage): MessageView {
  const attachment = msg.attachment;
  const remote = remoteAttachment(msg);
  return {
    id: msg.id,
    chat: msg.channel,
    senderID: msg.senderID,
    // As the app's bubbles: a room's sender by the name stored with the
    // message (a location channel's `nick#last4` lives only there), and a DM's
    // by the name the chat itself goes by.
    senderName: stripIsolates(
      msg.isMine || (!isDmChannel(msg.channel) && msg.senderNickname.length > 0)
        ? msg.senderNickname
        : msg.senderID.length > 0
          ? resolveDisplayName(msg.senderID)
          : msg.senderNickname,
    ),
    mine: msg.isMine,
    system: msg.isSystem === true,
    text: remote === null ? shownText(msg) : "",
    timestampMs: msg.timestampMs,
    status: msg.status ?? null,
    attachment:
      remote !== null
        ? remote
        : attachment === undefined
          ? null
          : {
              type: attachment.type,
              name: attachment.name ?? attachment.uri.split("/").pop() ?? "",
              sizeBytes: attachment.sizeBytes ?? null,
              durationMs: attachment.durationMs ?? null,
              path: msg.isMine ? null : savedPathFor(msg.channel, msg.id),
            },
    location:
      msg.locationPin === undefined
        ? null
        : {
            lat: msg.locationPin.lat,
            lng: msg.locationPin.lng,
            accuracyM: msg.locationPin.accuracyM ?? null,
          },
    live: msg.liveVideo !== undefined ? "video" : null,
  };
}

// A contact card may hold no key yet, or a malformed one a peer sent.
function keyFingerprint(noisePubKeyHex: string): string | null {
  if (!/^[0-9a-f]{64}$/i.test(noisePubKeyHex)) return null;
  return groupFingerprint(hexToBytes(noisePubKeyHex));
}

export function peerView(peer: NearbyPeer): PeerView {
  const contact = useContactsStore.getState().getContact(peer.peerID);
  return {
    peerID: peer.peerID,
    name: stripIsolates(resolveDisplayName(peer.peerID)),
    direct: peer.isDirect === true,
    rssi: peer.rssi ?? null,
    lastSeenMs: peer.lastSeenMs,
    contact: contact !== undefined,
    verified: isVerified(contact),
    blocked: useBlockedStore.getState().isBlocked(peer.peerID),
    relay: !isPerson(peer),
  };
}

export function contactView(contact: Contact): ContactView {
  return {
    peerID: contact.peerID,
    name: stripIsolates(resolveDisplayName(contact.peerID)),
    ownName: stripIsolates(resolvePeerOwnName(contact.peerID)),
    keyFingerprint: keyFingerprint(contact.noisePubKeyHex),
    verified: isVerified(contact),
    source: contact.source,
    addedAtMs: contact.addedAtMs,
    reachableOverInternet: (contact.nostrPubkeyHex ?? "").length > 0,
    nearby: usePeerStore.getState().getPeer(contact.peerID) !== undefined,
  };
}

export function groupView(
  group: StoredGroup,
  myFingerprint: string,
): GroupView {
  return {
    chat: groupChannel(group.groupID),
    name: stripIsolates(group.name),
    members: group.members.map((member) => ({
      name: stripIsolates(member.nickname),
      fingerprint: member.fingerprint,
      peerID: member.fingerprint.slice(0, 16),
      creator: member.fingerprint === group.creatorFingerprint,
    })),
    creator: group.creatorFingerprint === myFingerprint,
  };
}
