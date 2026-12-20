// The daemon as `airhop daemon` runs it, Airhop's whole mesh included, driven
// over its socket the way the commands drive it. There is no radio (the
// system bus is replaced by one that is never there) and no internet (the
// relay socket goes through a SOCKS5 port nothing listens on), so everything
// stays on this machine.

import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ErrorCode, type NodeEvent } from "../../src/api/protocol";
import { RpcClient } from "../../src/api/rpc-client";
import { type RpcError } from "../../src/api/rpc-error";
import { startDaemon, type RunningDaemon } from "../../src/daemon/daemon";
import type * as DbusConnectionModule from "../../src/radio/dbus-connection";
import { fileMode } from "../file-mode";

vi.mock("../../src/radio/dbus-connection", async (importOriginal) => {
  const actual = await importOriginal<typeof DbusConnectionModule>();
  return {
    ...actual,
    DbusConnection: {
      system: () => Promise.reject(new Error("no system bus in tests")),
    },
  };
});

let root: string;
let dir: string;
let socketPath: string;
let daemon: RunningDaemon;
let client: RpcClient;
const events: NodeEvent[] = [];

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "airhop-cli-daemon-"));
  dir = path.join(root, "data");
  socketPath = path.join(root, "run", "airhop.sock");
  daemon = await startDaemon({
    dataDir: dir,
    adapter: null,
    socks5: { host: "127.0.0.1", port: 1 },
    socketPath,
    sharedSocket: false,
  });
  client = await RpcClient.connect([socketPath]);
  client.onEvent((event) => events.push(event));
  await client.call("subscribe", {});
}, 60_000);

afterAll(async () => {
  client.close();
  await daemon.stop();
  rmSync(root, { recursive: true, force: true });
});

describe("the daemon", () => {
  it("has an identity, and says why its radio is down", async () => {
    const status = await client.call("status", {});
    expect(status.peerID).toMatch(/^[0-9a-f]{16}$/);
    expect(status.bluetooth.problem).toBe("no-bus");
    expect(status.roles).toMatchObject({ relay: true, courier: true });
    const identity = await client.call("identity", {});
    expect(identity.peerID).toBe(status.peerID);
    expect(identity.contactCode.startsWith("airhop:v1/")).toBe(true);
    expect(identity.safetyWords.length).toBe(6);
    expect(identity.keyFingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keeps the keys in a 0600 file", () => {
    expect(fileMode(path.join(dir, "keychain.json"))).toBe(0o600);
  });

  it("posts to #bluetooth, stores it, and tells subscribers", async () => {
    const sent = await client.call("send", {
      chat: "#bluetooth",
      text: "hello mesh",
    });
    expect(sent.message).toMatchObject({
      mine: true,
      text: "hello mesh",
      chat: "#bluetooth",
    });
    const page = await client.call("read", { chat: "#bluetooth", limit: 10 });
    expect(page.messages.map((m) => m.text)).toContain("hello mesh");
    await new Promise((r) => setTimeout(r, 100));
    expect(
      events.some(
        (e) => e.type === "message" && e.message.text === "hello mesh",
      ),
    ).toBe(true);
  });

  it("refuses a public message longer than the app allows", async () => {
    const error = await client
      .call("send", { chat: "#bluetooth", text: "x".repeat(5_000) })
      .catch((e: unknown) => e);
    expect((error as RpcError).code).toBe(ErrorCode.TooLarge);
  });

  it("creates a private channel, leaves it, and joins it again from its link", async () => {
    const created = await client.call("createChannel", { name: "ops" });
    expect(created.link).toMatch(/^airhop:\/\/channel\/ops\?k=/);
    await client.call("leave", { chat: "#ops" });
    expect((await client.call("chats", {})).map((c) => c.id)).not.toContain(
      "#ops",
    );
    const joined = await client.call("joinChannel", { link: created.link });
    expect(joined).toEqual({ chat: "#ops", label: "#ops" });
    expect((await client.call("inviteLink", { chat: "#ops" })).link).toBe(
      created.link,
    );
  });

  it("refuses a private channel message past the app's composer ceiling", async () => {
    await client.call("createChannel", { name: "night" });
    const chat = (await client.call("chats", {})).find(
      (c) => c.id === "#night",
    );
    expect(chat?.composeLimit).toEqual({ max: 2000, unit: "characters" });
    const error = await client
      .call("send", { chat: "#night", text: "x".repeat(2_001) })
      .catch((e: unknown) => e);
    expect((error as RpcError).code).toBe(ErrorCode.TooLarge);
    await client.call("leave", { chat: "#night" });
  });

  it("refuses a channel name its invite link could not carry", async () => {
    for (const name of ["two words", "bell\u0007"]) {
      const error = await client
        .call("createChannel", { name })
        .catch((e: unknown) => e);
      expect((error as RpcError).code).toBe(ErrorCode.InvalidParams);
    }
  });

  it("joins a location channel by geohash, and takes a fixed location", async () => {
    const joined = await client.call("joinLocation", { geohash: "9q8yy" });
    expect(joined.chat).toBe("geohash:9q8yy");
    const settings = await client.call("updateSettings", {
      location: { lat: 37.7749, lng: -122.4194 },
    });
    expect(settings.location?.geohash).toBe("9q8yyk8");
    const byGeohash = await client.call("updateSettings", {
      location: { geohash: "u4pruyd" },
    });
    expect(byGeohash.location?.geohash.startsWith("u4pruyd")).toBe(true);
    const cleared = await client.call("updateSettings", { location: null });
    expect(cleared.location).toBeNull();
  });

  it("switches roles and presence", async () => {
    const roles = await client.call("updateSettings", {
      gateway: true,
      bridge: true,
    });
    expect(roles).toMatchObject({ gateway: true, bridge: true });
    // Away stops the mesh, and Airhop turns the gateway off with it.
    const away = await client.call("updateSettings", { presence: "away" });
    expect(away).toMatchObject({
      gateway: false,
      bridge: true,
      presence: "away",
    });
    const back = await client.call("updateSettings", {
      bridge: false,
      presence: "online",
    });
    expect(back).toMatchObject({
      gateway: false,
      bridge: false,
      presence: "online",
    });
  });

  it("adds a contact by peer ID, blocks and unblocks them", async () => {
    const added = await client.call("addContact", { code: "0123456789abcdef" });
    expect(added).toMatchObject({
      peerID: "0123456789abcdef",
      withKeys: false,
    });
    expect((await client.call("contacts", {})).map((c) => c.peerID)).toContain(
      "0123456789abcdef",
    );
    const { chat } = await client.call("openDm", { peer: "0123456789abcdef" });
    const listed = async () =>
      (await client.call("chats", {})).map((c) => c.id);
    expect(await listed()).toContain(chat);
    await client.call("block", { peer: "0123456789abcdef" });
    expect((await client.call("blocked", {})).map((b) => b.peerID)).toEqual([
      "0123456789abcdef",
    ]);
    expect(await listed()).not.toContain(chat);
    const refused = await client
      .call("send", { chat: "0123456789abcdef", text: "hi" })
      .catch((e: unknown) => e);
    expect((refused as RpcError).code).toBe(ErrorCode.Refused);
    await client.call("unblock", { peer: "0123456789abcdef" });
    expect(await listed()).toContain(chat);
  });

  it("refuses a file in a room that carries none, and says when nobody took one", async () => {
    const data = Buffer.from("notes").toString("base64");
    const refused = await client
      .call("sendFile", {
        chat: "geohash:9q8yy",
        name: "a.txt",
        dataBase64: data,
      })
      .catch((e: unknown) => e);
    expect((refused as RpcError).code).toBe(ErrorCode.Refused);
    // No radio here, so nobody is in range: the file never leaves, and the
    // command says so rather than report it sent.
    const unsent = await client
      .call("sendFile", {
        chat: "#bluetooth",
        name: "../../a.txt",
        dataBase64: data,
      })
      .catch((e: unknown) => e);
    expect((unsent as RpcError).code).toBe(ErrorCode.Refused);
    const page = await client.call("read", { chat: "#bluetooth", limit: 200 });
    const row = page.messages.findLast((m) => m.attachment !== null);
    expect(row).toMatchObject({
      status: "failed",
      attachment: { name: "a.txt" },
    });
  });

  it("keeps relays of its own, and never discovery off with none to use", async () => {
    const refusedOff = await client
      .call("updateRelays", { discovery: false })
      .catch((e: unknown) => e);
    expect((refusedOff as RpcError).code).toBe(ErrorCode.Refused);
    expect(await client.call("relays", {})).toMatchObject({
      custom: [],
      discovery: true,
    });
    const added = await client.call("updateRelays", {
      add: "relay.example.com",
    });
    expect(added.custom).toEqual(["wss://relay.example.com"]);
    const repeat = await client
      .call("updateRelays", { add: "wss://relay.example.com/" })
      .catch((e: unknown) => e);
    expect((repeat as RpcError).code).toBe(ErrorCode.Refused);
    expect(
      (await client.call("updateRelays", { discovery: false })).discovery,
    ).toBe(false);
    // Removing the last one turns discovery back on, as in the app.
    const removed = await client.call("updateRelays", {
      remove: "relay.example.com",
    });
    expect(removed).toMatchObject({ custom: [], discovery: true });
  });

  it("checks every setting before changing any", async () => {
    const before = await client.call("settings", {});
    const refused = await client
      .call("updateSettings", {
        gateway: !before.gateway,
        presence: "busy" as "away",
      })
      .catch((e: unknown) => e);
    expect((refused as RpcError).code).toBe(ErrorCode.InvalidParams);
    expect((await client.call("settings", {})).gateway).toBe(before.gateway);
  });

  it("refuses a read limit that is not a whole number", async () => {
    const refused = await client
      .call("read", { chat: "#bluetooth", limit: "ten" as unknown as number })
      .catch((e: unknown) => e);
    expect((refused as RpcError).code).toBe(ErrorCode.InvalidParams);
  });

  it("saves a file that arrives under a visible name, and deletes it with its message", async () => {
    const source = path.join(root, "incoming.bin");
    writeFileSync(source, "report");
    // Loaded now, after the daemon configured storage, as the daemon loads it.
    const { useChatStore } = await import("@store/chat-store");
    useChatStore.getState().addMessage({
      id: "inbound-file",
      channel: "#bluetooth",
      senderID: "0123456789abcdef",
      senderNickname: "carol",
      text: "",
      timestampMs: Date.now(),
      isMine: false,
      attachment: {
        type: "document",
        uri: pathToFileURL(source).href,
        name: ".hidden report.pdf",
      },
    });
    const downloads = path.join(dir, "downloads");
    expect(readdirSync(downloads)).toEqual(["hidden_report.pdf"]);
    const page = await client.call("read", { chat: "#bluetooth", limit: 200 });
    const row = page.messages.find((m) => m.id === "inbound-file");
    expect(row?.attachment?.path).toBe(
      path.join(downloads, "hidden_report.pdf"),
    );
    const file = await client.call("getFile", {
      chat: "#bluetooth",
      message: "inbound-file",
    });
    expect(file.name).toBe("hidden_report.pdf");
    useChatStore.getState().removeMessage("#bluetooth", "inbound-file");
    expect(readdirSync(downloads)).toEqual([]);
  });

  it("leaves a file the person put where a saved one was", async () => {
    const source = path.join(root, "incoming-2.bin");
    writeFileSync(source, "notes");
    const { useChatStore } = await import("@store/chat-store");
    useChatStore.getState().addMessage({
      id: "inbound-notes",
      channel: "#bluetooth",
      senderID: "0123456789abcdef",
      senderNickname: "carol",
      text: "",
      timestampMs: Date.now(),
      isMine: false,
      attachment: {
        type: "document",
        uri: pathToFileURL(source).href,
        name: "notes.txt",
      },
    });
    const saved = path.join(dir, "downloads", "notes.txt");
    rmSync(saved);
    writeFileSync(saved, "mine");
    useChatStore.getState().removeMessage("#bluetooth", "inbound-notes");
    expect(readFileSync(saved, "utf8")).toBe("mine");
  });

  it("still shows a chat whose saved file it can no longer check", async () => {
    const source = path.join(root, "incoming-3.bin");
    writeFileSync(source, "plan");
    const { useChatStore } = await import("@store/chat-store");
    useChatStore.getState().addMessage({
      id: "inbound-plan",
      channel: "#bluetooth",
      senderID: "0123456789abcdef",
      senderNickname: "carol",
      text: "",
      timestampMs: Date.now(),
      isMine: false,
      attachment: {
        type: "document",
        uri: pathToFileURL(source).href,
        name: "plan.txt",
      },
    });
    const downloads = path.join(dir, "downloads");
    const pathOf = async (): Promise<string | null | undefined> => {
      const page = await client.call("read", {
        chat: "#bluetooth",
        limit: 200,
      });
      return page.messages.find((m) => m.id === "inbound-plan")?.attachment
        ?.path;
    };
    chmodSync(downloads, 0o000);
    try {
      expect(await pathOf()).toBeNull();
    } finally {
      chmodSync(downloads, 0o700);
    }
    // Not forgotten for it: the file is still the node's once it can look.
    expect(await pathOf()).toBe(path.join(downloads, "plan.txt"));
  });

  it("lets a saved file go with Airhop's media retention", async () => {
    const source = path.join(root, "incoming-4.bin");
    writeFileSync(source, "old");
    const { useChatStore } = await import("@store/chat-store");
    useChatStore.getState().addMessage({
      id: "inbound-old",
      channel: "#bluetooth",
      senderID: "0123456789abcdef",
      senderNickname: "carol",
      text: "",
      timestampMs: Date.now(),
      isMine: false,
      attachment: {
        type: "document",
        uri: pathToFileURL(source).href,
        name: "old.txt",
      },
    });
    const saved = path.join(dir, "downloads", "old.txt");
    const { sweepSavedMedia } = await import("../../src/daemon/downloads");
    const day = 24 * 60 * 60 * 1000;
    // A week, the app's default.
    sweepSavedMedia(Date.now() + 6 * day);
    expect(existsSync(saved)).toBe(true);
    sweepSavedMedia(Date.now() + 8 * day);
    expect(existsSync(saved)).toBe(false);
  });

  it("answers an unknown chat with not found", async () => {
    const missing = await client
      .call("read", { chat: "#nope" })
      .catch((e: unknown) => e);
    expect((missing as RpcError).code).toBe(ErrorCode.NotFound);
  });

  it("wipes itself: keys, stores and the data directory", async () => {
    const result = await client.call("wipe", { confirm: true });
    expect(result.keysDestroyed).toBe(true);
    expect(await daemon.done).toBe("wiped");
    expect(existsSync(dir)).toBe(false);
  });
});
