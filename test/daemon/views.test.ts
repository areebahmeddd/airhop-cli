import type { ChatMessage } from "@store/chat-store";
import { beforeEach, describe, expect, it } from "vitest";
import { useTempStorage } from "../temp-storage";

// Airhop's stores open their partitions as they load.
const load = () => import("../../src/daemon/views");

beforeEach(() => {
  useTempStorage();
});

function row(
  channel: string,
  senderID: string,
  senderNickname: string,
): ChatMessage {
  return {
    id: "m1",
    channel,
    senderID,
    senderNickname,
    text: "hello",
    timestampMs: 0,
    isMine: false,
  };
}

describe("messageView's sender", () => {
  it("names a room's sender as the app's thread does, by the name stored with the message", async () => {
    const { messageView } = await load();
    const pubkey = "ab".repeat(32);
    expect(
      messageView(row("#bluetooth", "0011223344556677", "maya#6677"))
        .senderName,
    ).toBe("maya#6677");
    expect(
      messageView(row("geohash:u4pruy", `nostr_${pubkey}`, "maya#abab"))
        .senderName,
    ).toBe("maya#abab");
  });

  it("names a DM's sender as the chat itself is named", async () => {
    const { chatLabel, messageView } = await load();
    const peer = "0011223344556677";
    expect(messageView(row(`dm:${peer}`, peer, "maya")).senderName).toBe(
      chatLabel(`dm:${peer}`),
    );
  });
});

describe("messageView of a photo sent over the internet", () => {
  it("shows the file it carries and never the marker's URL or key", async () => {
    const { encodeRemoteMediaMarker } =
      await import("@core/mesh/wire/message-interaction");
    const { messageView } = await load();
    const marker = encodeRemoteMediaMarker({
      kind: "image",
      mimeType: "image/jpeg",
      sizeBytes: 48_000,
      fileName: "harbor.jpg",
      url: "https://blossom.example.com/abc",
      key: new Uint8Array(32).fill(7),
      cipherSha256: "aa".repeat(32),
      plainSha256: "bb".repeat(32),
    });
    const view = messageView({
      ...row("dm:0011223344556677", "0011223344556677", ""),
      text: marker,
    });
    expect(view.text).toBe("");
    expect(view.attachment).toEqual({
      type: "image",
      name: "harbor.jpg",
      sizeBytes: 48_000,
      durationMs: null,
      path: null,
    });
    expect(JSON.stringify(view)).not.toContain("blossom.example.com");
  });
});

describe("messageView of a marker it cannot read", () => {
  it("names it rather than printing the key it still carries", async () => {
    const { messageView } = await load();
    const unreadable = "[bitchat-media:v1:bm90LWEtZGVzY3JpcHRvcg]";
    const view = messageView({
      ...row("#bluetooth", "0011223344556677", "maya"),
      text: unreadable,
    });
    expect(view.attachment).toBeNull();
    expect(view.text).not.toContain("bitchat-media");
    expect(view.text.length).toBeGreaterThan(0);
  });
});

describe("isThreadRow", () => {
  it("leaves a reaction out, as the app draws it as a chip rather than a bubble", async () => {
    const { encodeReaction } =
      await import("@core/mesh/wire/message-interaction");
    const { isThreadRow } = await load();
    const message = row("#bluetooth", "0011223344556677", "maya");
    expect(isThreadRow(message)).toBe(true);
    expect(
      isThreadRow({ ...message, id: "m2", text: encodeReaction("👍", "m1") }),
    ).toBe(false);
  });
});
