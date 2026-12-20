// The control socket's vocabulary: every method a client may call on the
// daemon, what it takes and what it answers, and the events it pushes.
//
// JSON-RPC 2.0, one message per line. Both ends import these types and
// nothing else from each other, so a client never loads Airhop's code.

export const API_VERSION = 1;

// Airhop's MAX_FILE_BYTES, so a client refuses a file too big before sending
// it over the socket; a unit test keeps the two equal.
export const MAX_FILE_BYTES = 1024 * 1024;

// Airhop's MAX_PRIVATE_THREAD_MESSAGES, the longest any thread grows, so the
// most a read can return; a unit test keeps the two equal.
export const MAX_READ_LIMIT = 500;

// JSON-RPC's own negative codes, then the application's.
export const ErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  Internal: -32603,
  // A chat, peer, group or message that does not exist here.
  NotFound: 1,
  // A name that matches more than one thing; `data.matches` lists them.
  Ambiguous: 2,
  // Understood and refused: not the group's creator, a key conflict, a room
  // that carries no files.
  Refused: 3,
  // Over a wire budget: too long for a DM, too big a file.
  TooLarge: 4,
  // The mesh is not running (stopping, or a wipe under way).
  Unavailable: 5,
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

export type ChatKind = "public" | "location" | "private" | "dm" | "group";

export interface ChatView {
  // The store key, which every method accepts back as a chat reference.
  id: string;
  kind: ChatKind;
  // What a person calls it: #bluetooth, #9q8yy, a nickname, a group's name.
  label: string;
  unread: number;
  muted: boolean;
  pinned: boolean;
  // Reaches past Bluetooth over Nostr.
  overInternet: boolean;
  // A location channel joined by geohash rather than where the node stands,
  // which the app marks teleported.
  teleported: boolean;
  // A DM with a contact whose keys were checked in person.
  verified: boolean;
  lastActivityMs: number;
  preview: string | null;
  // The most one message may say here, as the app's composer counts it.
  composeLimit: { max: number; unit: "bytes" | "characters" };
}

export type MessageStatusView =
  | "sending"
  | "sent"
  | "carried"
  | "queued"
  | "delivered"
  | "read"
  | "failed"
  | "reclaimed";

export interface AttachmentView {
  type: "image" | "voice" | "document" | "video";
  name: string;
  sizeBytes: number | null;
  durationMs: number | null;
  // Where this node saved it, once it arrived; null for one still on its way,
  // one this node sent, or one sent over the internet, which it never fetches.
  path: string | null;
}

export interface MessageView {
  id: string;
  chat: string;
  senderID: string;
  senderName: string;
  mine: boolean;
  system: boolean;
  text: string;
  timestampMs: number;
  status: MessageStatusView | null;
  attachment: AttachmentView | null;
  location: { lat: number; lng: number; accuracyM: number | null } | null;
  // A live stream addressed to this node, shown as one line.
  live: "video" | null;
}

// A chat a method acted on: its key, and the label a person knows it by.
export interface ChatRef {
  chat: string;
  label: string;
}

// Why a message just sent has not arrived yet, in the thread's words.
export interface SendNoticeView {
  code: "queued" | "no-reach" | "gateway" | "no-group-key" | "group-queued";
  text: string;
}

export interface PeerView {
  peerID: string;
  name: string;
  // Linked to this node over Bluetooth rather than heard through others.
  direct: boolean;
  rssi: number | null;
  lastSeenMs: number;
  contact: boolean;
  verified: boolean;
  blocked: boolean;
  // A relay that is not a person (airlink firmware).
  relay: boolean;
}

export interface ContactView {
  peerID: string;
  name: string;
  ownName: string;
  keyFingerprint: string | null;
  verified: boolean;
  source: "qr" | "link" | "manual";
  addedAtMs: number;
  reachableOverInternet: boolean;
  nearby: boolean;
}

export interface GroupMemberView {
  name: string;
  fingerprint: string;
  peerID: string | null;
  creator: boolean;
}

export interface GroupView {
  chat: string;
  name: string;
  members: GroupMemberView[];
  creator: boolean;
}

export interface InviteView {
  id: string;
  name: string;
  memberCount: number;
  receivedAtMs: number;
}

export interface IdentityView {
  peerID: string;
  nickname: string;
  // The six words two people read to each other to verify, as Airhop's
  // verify screen shows them.
  safetyWords: string[];
  // SHA-256 of the Noise static key, the fingerprint Airhop shows.
  keyFingerprint: string;
  // airhop:v1/…, what Airhop's QR code carries.
  contactCode: string;
}

export type Presence = "online" | "away" | "invisible";

// Where the node stands, which its owner sets since it has no GPS. The
// geohash is the #block cell it falls in, for display.
export interface NodeLocationView {
  lat: number;
  lng: number;
  geohash: string;
}

export interface SettingsView {
  gateway: boolean;
  bridge: boolean;
  internet: boolean;
  presence: Presence;
  location: NodeLocationView | null;
}

export interface SettingsUpdate {
  gateway?: boolean;
  bridge?: boolean;
  internet?: boolean;
  presence?: Presence;
  // null clears it.
  location?: { lat: number; lng: number } | { geohash: string } | null;
}

// The relays the node reaches people through, as the app's Network screen
// sets them.
export interface RelaysView {
  // Added here; used beside the ones found near each location, or alone with
  // discovery off.
  custom: string[];
  // Whether location channels also use the relays found near them.
  discovery: boolean;
  // Where DMs and the offline inbox go.
  messageRelays: string[];
  connected: boolean;
}

// Checked whole before any part of it applies.
export interface RelaysUpdate {
  add?: string;
  remove?: string;
  discovery?: boolean;
}

export type RadioProblem =
  "no-bus" | "no-bluez" | "access-denied" | "no-adapter" | "off";

export interface StatusView {
  apiVersion: number;
  version: string;
  airhopVersion: string;
  pid: number;
  startedAtMs: number;
  dataDir: string;
  peerID: string;
  nickname: string;
  bluetooth: {
    adapter: string | null;
    address: string | null;
    poweredOn: boolean;
    advertising: boolean;
    scanning: boolean;
    links: number;
    problem: RadioProblem | null;
    // Airhop's own reading of why the mesh radio cannot run, if it cannot.
    blocker: string;
  };
  internet: {
    enabled: boolean;
    online: boolean;
    relaysConnected: boolean;
    socks5: string | null;
  };
  roles: {
    relay: boolean;
    courier: boolean;
    gateway: boolean;
    bridge: boolean;
    bridgeActive: boolean;
  };
  presence: Presence;
  location: NodeLocationView | null;
  peersNearby: number;
  peersDirect: number;
  unread: number;
  wipeIncomplete: boolean;
}

export type NodeEvent =
  | { type: "message"; message: MessageView }
  | { type: "message-updated"; message: MessageView }
  // A row left its chat: it disappeared, aged out of what the chat keeps, or
  // was replaced by another copy of the same message.
  | { type: "message-removed"; chat: string; id: string }
  | { type: "chats" }
  | { type: "peers" }
  | { type: "status" }
  // The daemon is going away: stopping, or wiped.
  | { type: "shutdown"; reason: "stopping" | "wiped" };

export interface Methods {
  hello: {
    params: { client: string };
    result: { apiVersion: number; version: string };
  };
  status: { params: Record<string, never>; result: StatusView };
  identity: { params: Record<string, never>; result: IdentityView };
  safetyWords: {
    params: { peer: string };
    result: { peerID: string; name: string; ours: string[]; theirs: string[] };
  };
  peers: { params: Record<string, never>; result: PeerView[] };
  chats: { params: { all?: boolean }; result: ChatView[] };
  read: {
    params: { chat: string; limit?: number; markRead?: boolean };
    result: { chat: ChatView; messages: MessageView[] };
  };
  markRead: { params: { chat: string }; result: ChatRef };
  send: {
    params: { chat: string; text: string; nearbyOnly?: boolean };
    result: { message: MessageView; notice: SendNoticeView | null };
  };
  sendFile: {
    params: {
      chat: string;
      name: string;
      dataBase64: string;
      mimeType?: string;
    };
    result: { message: MessageView };
  };
  getFile: {
    params: { chat: string; message: string };
    result: { name: string; mimeType: string | null; dataBase64: string };
  };
  openDm: { params: { peer: string }; result: ChatRef };
  joinChannel: { params: { link: string }; result: ChatRef };
  joinLocation: { params: { geohash: string }; result: ChatRef };
  createChannel: {
    params: { name: string; overInternet?: boolean };
    result: ChatRef & { link: string };
  };
  inviteLink: { params: { chat: string }; result: ChatRef & { link: string } };
  leave: { params: { chat: string }; result: ChatRef };
  groups: {
    params: Record<string, never>;
    result: { groups: GroupView[]; invites: InviteView[] };
  };
  createGroup: { params: { name: string; members: string[] }; result: ChatRef };
  addGroupMembers: {
    params: { group: string; members: string[] };
    result: ChatRef;
  };
  removeGroupMember: {
    params: { group: string; member: string };
    result: ChatRef;
  };
  acceptInvite: { params: { invite: string }; result: ChatRef };
  declineInvite: { params: { invite: string }; result: { invite: string } };
  contacts: { params: Record<string, never>; result: ContactView[] };
  addContact: {
    params: { code: string };
    result: { peerID: string; name: string; withKeys: boolean };
  };
  verifyContact: {
    params: { peer: string };
    result: { peerID: string; name: string };
  };
  renameContact: {
    params: { peer: string; name: string };
    result: { peerID: string; name: string };
  };
  removeContact: { params: { peer: string }; result: { peerID: string } };
  blocked: {
    params: Record<string, never>;
    result: { peerID: string; name: string }[];
  };
  block: { params: { peer: string }; result: { peerID: string; name: string } };
  unblock: {
    params: { peer: string };
    result: { peerID: string; name: string };
  };
  settings: { params: Record<string, never>; result: SettingsView };
  updateSettings: { params: SettingsUpdate; result: SettingsView };
  relays: { params: Record<string, never>; result: RelaysView };
  updateRelays: { params: RelaysUpdate; result: RelaysView };
  wipe: { params: { confirm: true }; result: { keysDestroyed: boolean } };
  shutdown: { params: Record<string, never>; result: { stopping: true } };
  subscribe: { params: Record<string, never>; result: { subscribed: true } };
}

export type MethodName = keyof Methods;
export type ParamsOf<M extends MethodName> = Methods[M]["params"];
export type ResultOf<M extends MethodName> = Methods[M]["result"];

export const EVENT_METHOD = "event";
