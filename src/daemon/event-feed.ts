// Turns Airhop's store changes into the events subscribed clients receive.
//
// A new row in any chat is a `message`, a row whose status or text moved is
// `message-updated`, a row that left is `message-removed`, and the chat list,
// the peer list and the node's state each have a coarse event that says only
// "read me again", coalesced so a busy room does not become a busy socket.

import { useBlockedStore } from "@store/blocked-store";
import { useChatStore, type ChatMessage } from "@store/chat-store";
import { useContactsStore } from "@store/contacts-store";
import { useMeshStateStore } from "@store/mesh-state-store";
import { usePeerStore } from "@store/peer-store";
import { useSettingsStore } from "@store/settings-store";
import type { NodeEvent } from "../api/protocol";
import { isThreadRow, messageView } from "./views";

const COALESCE_MS = 300;

// What makes a row worth re-sending: its status, its text (a system row
// rewritten), its attachment arriving, and a live video's state.
function rowSignature(msg: ChatMessage): string {
  return `${msg.status ?? ""}|${msg.text}|${msg.attachment?.uri ?? ""}|${msg.liveVideo?.state ?? ""}`;
}

export function startEventFeed(emit: (event: NodeEvent) => void): () => void {
  const known = new Map<string, Map<string, string>>();
  let lastMessages = useChatStore.getState().messages;
  for (const [channel, rows] of Object.entries(lastMessages)) {
    known.set(
      channel,
      new Map(
        rows.filter(isThreadRow).map((row) => [row.id, rowSignature(row)]),
      ),
    );
  }

  const timers = new Map<string, NodeJS.Timeout>();
  const coalesced = (type: "chats" | "peers" | "status"): void => {
    if (timers.has(type)) return;
    const timer = setTimeout(() => {
      timers.delete(type);
      emit({ type });
    }, COALESCE_MS);
    timer.unref();
    timers.set(type, timer);
  };

  // Rows are compared a tick after the store moves: a burst of changes is
  // read once, and an arriving file has been saved to downloads (which
  // happens just after its row lands) by the time its event goes out.
  let diffScheduled: NodeJS.Immediate | null = null;
  const diffMessages = (): void => {
    diffScheduled = null;
    const messages = useChatStore.getState().messages;
    if (messages === lastMessages) return;
    const previous = lastMessages;
    lastMessages = messages;
    let changed = false;
    for (const [channel, rows] of Object.entries(messages)) {
      if (previous[channel] === rows) continue;
      changed = true;
      const seen = known.get(channel) ?? new Map<string, string>();
      const next = new Map<string, string>();
      for (const row of rows) {
        if (!isThreadRow(row)) continue;
        const signature = rowSignature(row);
        const before = seen.get(row.id);
        if (before === undefined)
          emit({ type: "message", message: messageView(row) });
        else if (before !== signature)
          emit({ type: "message-updated", message: messageView(row) });
        next.set(row.id, signature);
      }
      for (const id of seen.keys()) {
        if (!next.has(id)) emit({ type: "message-removed", chat: channel, id });
      }
      known.set(channel, next);
    }
    // A chat that left (closed, or merged into another) takes its rows along.
    for (const [channel, seen] of known) {
      if (channel in messages) continue;
      for (const id of seen.keys())
        emit({ type: "message-removed", chat: channel, id });
      known.delete(channel);
      changed = true;
    }
    if (changed) coalesced("chats");
  };

  const stopChat = useChatStore.subscribe((state, prev) => {
    if (
      state.channels !== prev.channels ||
      state.unreadCounts !== prev.unreadCounts ||
      state.mutedChannels !== prev.mutedChannels ||
      state.pinnedChannels !== prev.pinnedChannels
    ) {
      coalesced("chats");
    }
    if (state.messages !== lastMessages && diffScheduled === null) {
      diffScheduled = setImmediate(diffMessages);
    }
  });

  // A contact verified or renamed changes how its DM is listed.
  const stopContacts = useContactsStore.subscribe((state, prev) => {
    if (state.contacts !== prev.contacts) coalesced("chats");
  });
  // A block or unblock hides or brings back the person's threads.
  const stopBlocked = useBlockedStore.subscribe((state, prev) => {
    if (
      state.blockedPeerIDs !== prev.blockedPeerIDs ||
      state.blockedAliases !== prev.blockedAliases
    ) {
      coalesced("chats");
    }
  });
  const stopPeers = usePeerStore.subscribe((state, prev) => {
    if (state.peers !== prev.peers) coalesced("peers");
  });
  // A position set or cleared shows or hides the empty location channels.
  const stopMesh = useMeshStateStore.subscribe((state, prev) => {
    coalesced("status");
    if (state.locationGranted !== prev.locationGranted) coalesced("chats");
  });
  const stopSettings = useSettingsStore.subscribe((state, prev) => {
    if (
      state.gatewayEnabled !== prev.gatewayEnabled ||
      state.bridgeEnabled !== prev.bridgeEnabled ||
      state.internetEnabled !== prev.internetEnabled
    ) {
      coalesced("status");
    }
  });

  return () => {
    stopChat();
    stopContacts();
    stopBlocked();
    stopPeers();
    stopMesh();
    stopSettings();
    if (diffScheduled !== null) clearImmediate(diffScheduled);
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  };
}
