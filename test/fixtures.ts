import type { ChatView, MessageView, StatusView } from "../src/api/protocol";

export function chat(id: string, patch: Partial<ChatView> = {}): ChatView {
  return {
    id,
    kind: "public",
    label: id,
    unread: 0,
    muted: false,
    pinned: false,
    overInternet: false,
    teleported: false,
    verified: false,
    lastActivityMs: 0,
    preview: null,
    composeLimit: { max: 1200, unit: "characters" },
    ...patch,
  };
}

export function msg(id: string, patch: Partial<MessageView> = {}): MessageView {
  return {
    id,
    chat: "#bluetooth",
    senderID: "0011223344556677",
    senderName: "alice",
    mine: false,
    system: false,
    text: id,
    timestampMs: 0,
    status: null,
    attachment: null,
    location: null,
    live: null,
    ...patch,
  };
}

export function status(
  patch: Partial<StatusView["bluetooth"]> = {},
): StatusView {
  return {
    apiVersion: 1,
    version: "0.0.0",
    airhopVersion: "0.0.0",
    pid: 1,
    startedAtMs: 0,
    dataDir: "/data",
    peerID: "0011223344556677",
    nickname: "pi",
    bluetooth: {
      adapter: "hci0",
      address: null,
      poweredOn: true,
      advertising: true,
      scanning: true,
      links: 2,
      problem: null,
      blocker: "none",
      ...patch,
    },
    internet: {
      enabled: false,
      online: false,
      relaysConnected: false,
      socks5: null,
    },
    roles: {
      relay: true,
      courier: true,
      gateway: false,
      bridge: false,
      bridgeActive: false,
    },
    presence: "online",
    location: null,
    peersNearby: 3,
    peersDirect: 2,
    unread: 0,
    wipeIncomplete: false,
  };
}

export const lines = (text: string): string[] => text.split("\n");
