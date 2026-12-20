// What a person types to name a chat, a peer or a group, resolved to the key
// Airhop stores it under.
//
// Chats: the store key itself (dm:…, group:…, geohash:…, #name), a label as
// `airhop chat list` prints it (#bluetooth, #9q8yy, a group's name), or a peer
// (@name, a nickname, a peer ID) for their direct messages.
// Peers: a peer ID, or a name as Airhop shows it, with or without a leading @.
// Groups: group:<id>, the bare id, or the group's name, with or without a
// leading #.
// A name that fits more than one is refused with the candidates listed, never
// guessed.

import { stripIsolates } from "@i18n";
import { useBlockedStore } from "@store/blocked-store";
import { useChatStore } from "@store/chat-store";
import { useContactsStore } from "@store/contacts-store";
import { useGroupStore } from "@store/group-store";
import { usePeerStore } from "@store/peer-store";
import {
  dmChannel,
  groupChannel,
  isDmChannel,
  isManualGeoChannel,
  manualGeohashOf,
  peerIDOfDm,
} from "@utils/channel-key";
import { resolveDisplayName } from "@utils/peer-display-name";
import { peerIDToUsername } from "@utils/username";
import { ErrorCode } from "../api/protocol";
import { ambiguous, invalidParams, notFound, RpcError } from "../api/rpc-error";
import { chatLabel } from "./views";

const PEER_ID = /^[0-9a-f]{16}$/;

function fold(text: string): string {
  return stripIsolates(text).normalize("NFC").toLowerCase();
}

function knownPeerIDs(): Set<string> {
  const ids = new Set<string>();
  for (const id of usePeerStore.getState().peers.keys()) ids.add(id);
  for (const id of Object.keys(useContactsStore.getState().contacts))
    ids.add(id);
  for (const id of useBlockedStore.getState().blockedPeerIDs) {
    if (PEER_ID.test(id)) ids.add(id);
  }
  for (const channel of useChatStore.getState().channels) {
    if (isDmChannel(channel) && PEER_ID.test(peerIDOfDm(channel)))
      ids.add(peerIDOfDm(channel));
  }
  return ids;
}

// The names a peer answers to: the label this node shows, the name they
// announced, and the name derived from their peer ID.
function namesOf(peerID: string): string[] {
  const names = new Set<string>([
    fold(resolveDisplayName(peerID)),
    fold(peerIDToUsername(peerID)),
  ]);
  const announced = usePeerStore.getState().getPeer(peerID)?.nickname;
  if (announced !== undefined && announced.length > 0)
    names.add(fold(announced));
  const own = useContactsStore.getState().ownNicknameFor(peerID);
  if (own !== undefined && own.length > 0) names.add(fold(own));
  return [...names];
}

export function resolvePeer(reference: string): string {
  const raw = reference.trim().replace(/^@/, "");
  if (raw.length === 0) throw invalidParams("Name a peer");
  const lowered = raw.toLowerCase();
  if (PEER_ID.test(lowered)) return lowered;
  const wanted = fold(raw);
  // name#abcd, as Airhop disambiguates two people with one name.
  const suffix = /^(.*)#([0-9a-f]{4})$/.exec(wanted);
  const matches = [...knownPeerIDs()].filter((peerID) => {
    if (suffix !== null) {
      return peerID.endsWith(suffix[2]) && namesOf(peerID).includes(suffix[1]);
    }
    return namesOf(peerID).includes(wanted);
  });
  if (matches.length === 1) return matches[0];
  if (matches.length === 0) throw notFound(`No peer called ${raw}`);
  throw ambiguous(
    `${raw} could be ${String(matches.length)} peers; use a peer ID`,
    matches.map(
      (peerID) => `${stripIsolates(resolveDisplayName(peerID))} ${peerID}`,
    ),
  );
}

export function resolveGroup(reference: string): string {
  const raw = reference.trim();
  const groups = useGroupStore.getState().groups;
  const byID = groups.filter(
    (g) => groupChannel(g.groupID) === raw || g.groupID === raw.toLowerCase(),
  );
  if (byID.length === 1) return byID[0].groupID;
  const wanted = fold(raw.replace(/^#/, ""));
  const byName = groups.filter((g) => fold(g.name) === wanted);
  if (byName.length === 1) return byName[0].groupID;
  if (byName.length === 0) throw notFound(`No group called ${raw}`);
  throw ambiguous(
    `${raw} could be ${String(byName.length)} groups; use its id`,
    byName.map((g) => `${stripIsolates(g.name)} ${groupChannel(g.groupID)}`),
  );
}

// `create`: a peer's DM may be named before it exists, as tapping a name in
// the app opens one.
export function resolveChat(
  reference: string,
  options: { create?: boolean } = {},
): string {
  const raw = reference.trim();
  if (raw.length === 0) throw invalidParams("Name a chat");
  const chat = useChatStore.getState();
  const channels = chat.channels;
  if (channels.includes(raw)) return chat.resolveChannel(raw);
  if (isDmChannel(raw) && PEER_ID.test(peerIDOfDm(raw).toLowerCase())) {
    return dmChannel(peerIDOfDm(raw).toLowerCase());
  }

  const wanted = fold(raw);
  const labelMatches = channels.filter((channel) => {
    const label = fold(chatLabel(channel));
    if (isDmChannel(channel)) return label === wanted || `@${label}` === wanted;
    if (label === wanted || `#${label}` === wanted || label === `#${wanted}`)
      return true;
    if (isManualGeoChannel(channel)) {
      const gh = manualGeohashOf(channel) ?? "";
      return wanted === gh || wanted === `#${gh}`;
    }
    return false;
  });
  if (labelMatches.length === 1) return labelMatches[0];
  if (labelMatches.length > 1) {
    throw ambiguous(
      `${raw} could be ${String(labelMatches.length)} chats; use its id from airhop chat list`,
      labelMatches,
    );
  }
  if (raw.startsWith("#"))
    throw notFound(`No chat ${raw}; airhop chat list shows them`);

  let peerID: string;
  try {
    peerID = resolvePeer(raw);
  } catch (error) {
    if (error instanceof RpcError && error.code === ErrorCode.NotFound) {
      throw notFound(`No chat or peer called ${raw}`);
    }
    throw error;
  }
  const dm = dmChannel(peerID);
  if (channels.includes(dm) || options.create === true) return dm;
  throw notFound(
    `No conversation with ${raw} yet; airhop chat send ${raw} starts one`,
  );
}
