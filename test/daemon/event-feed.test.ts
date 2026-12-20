import type { ChatMessage } from "@store/chat-store";
import { beforeEach, describe, expect, it } from "vitest";
import type { NodeEvent } from "../../src/api/protocol";
import { useTempStorage } from "../temp-storage";

beforeEach(() => {
  useTempStorage();
});

function row(id: string, text: string): ChatMessage {
  return {
    id,
    channel: "#ops",
    senderID: "0123456789abcdef",
    senderNickname: "carol",
    text,
    timestampMs: Date.now(),
    isMine: false,
  };
}

describe("the event feed", () => {
  it("removes only rows a client was sent, and every row of a chat that left", async () => {
    const { useChatStore } = await import("@store/chat-store");
    const { startEventFeed } = await import("../../src/daemon/event-feed");
    const chat = useChatStore.getState();
    chat.addChannel("#ops");
    chat.addMessage(row("hello", "hello"));
    // A reaction is folded into its message, never sent as a row of its own.
    chat.addMessage(row("reaction", "[react:hello:👍]"));

    const events: NodeEvent[] = [];
    const stop = startEventFeed((event) => events.push(event));
    try {
      useChatStore.getState().addMessage(row("later", "later"));
      await new Promise((resolve) => setImmediate(resolve));
      expect(events.filter((e) => e.type === "message-removed")).toEqual([]);

      useChatStore.getState().removeChannel("#ops");
      await new Promise((resolve) => setImmediate(resolve));
      const removed = events.flatMap((e) =>
        e.type === "message-removed" ? [e.id] : [],
      );
      expect(removed.toSorted()).toEqual(["hello", "later"]);
    } finally {
      stop();
    }
  });
});
