import { describe, expect, it } from "vitest";
import type { ApiClient } from "../../src/api/api-client";
import type {
  ChatView,
  MessageView,
  MethodName,
  NodeEvent,
  ParamsOf,
  ResultOf,
} from "../../src/api/protocol";
import { DaemonUnreachableError } from "../../src/api/rpc-client";
import { RpcError } from "../../src/api/rpc-error";
import { ChatScreenModel } from "../../src/tui/chat-screen-model";
import { chat, msg, status } from "../fixtures";

class FakeClient implements ApiClient {
  calls: { method: string; params: unknown }[] = [];
  chats: ChatView[] = [chat("#bluetooth"), chat("#ops")];
  messages: Record<string, MessageView[]> = {
    "#bluetooth": [msg("a")],
    "#ops": [],
  };
  nodeStatus = status();
  private events = new Set<(e: NodeEvent) => void>();
  private closes = new Set<() => void>();
  closed = false;

  call<M extends MethodName>(
    method: M,
    params: ParamsOf<M>,
  ): Promise<ResultOf<M>> {
    this.calls.push({ method, params });
    const p = params as Record<string, unknown>;
    const answer = (): unknown => {
      switch (method) {
        case "subscribe":
          return { subscribed: true };
        case "chats":
          return this.chats;
        case "status":
          return this.nodeStatus;
        case "read":
          return {
            chat: chat(String(p.chat)),
            messages: this.messages[String(p.chat)] ?? [],
          };
        case "markRead":
          return { chat: p.chat };
        case "send":
          if (String(p.text).length > 10) throw new RpcError(4, "Too long");
          return {
            message: msg("sent", { chat: String(p.chat), mine: true }),
            notice: null,
          };
        case "openDm":
          throw new RpcError(2, "alice could be 2 peers; use a peer ID", {
            matches: ["alice 0011223344556677", "alice 8899aabbccddeeff"],
          });
        case "joinLocation":
          this.chats = [...this.chats, chat(`geohash:${String(p.geohash)}`)];
          return { chat: `geohash:${String(p.geohash)}` };
        default:
          throw new Error(`unexpected ${method}`);
      }
    };
    try {
      return Promise.resolve(answer() as ResultOf<M>);
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }
  onEvent(handler: (e: NodeEvent) => void): () => void {
    this.events.add(handler);
    return () => this.events.delete(handler);
  }
  onClose(handler: () => void): () => void {
    this.closes.add(handler);
    return () => this.closes.delete(handler);
  }
  close(): void {
    this.closed = true;
  }
  emit(event: NodeEvent): void {
    for (const h of this.events) h(event);
  }
  drop(): void {
    for (const h of [...this.closes]) h();
  }
}

// Timers run when the test says so.
function manualTimers(): {
  setTimer: (fn: () => void, ms: number) => { cancel(): void };
  runAll: () => void;
} {
  let queue: (() => void)[] = [];
  return {
    setTimer: (fn) => {
      queue.push(fn);
      return { cancel: () => (queue = queue.filter((f) => f !== fn)) };
    },
    runAll: () => {
      const now = queue;
      queue = [];
      for (const fn of now) fn();
    },
  };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe("ChatScreenModel", () => {
  it("opens #bluetooth first, and marks it read only once it stays open", async () => {
    const client = new FakeClient();
    const timers = manualTimers();
    const model = new ChatScreenModel({
      connect: async () => client,
      reconnects: false,
      setTimer: timers.setTimer,
    });
    await model.start();
    const state = model.getState();
    expect(state.connection).toBe("connected");
    expect(state.selected).toBe("#bluetooth");
    expect(state.messages.map((m) => m.id)).toEqual(["a"]);
    expect(state.loaded).toBe(true);
    expect(
      client.calls.find((c) => c.method === "read")?.params,
    ).not.toHaveProperty("markRead");
    expect(client.calls.some((c) => c.method === "markRead")).toBe(false);
    timers.runAll();
    expect(client.calls.filter((c) => c.method === "markRead")).toEqual([
      { method: "markRead", params: { chat: "#bluetooth" } },
    ]);
  });

  it("marks nothing read in a chat passed through on the way to another", async () => {
    const client = new FakeClient();
    const timers = manualTimers();
    const model = new ChatScreenModel({
      connect: async () => client,
      reconnects: false,
      setTimer: timers.setTimer,
    });
    await model.start();
    const switching = model.selectRelative(1);
    // An empty thread while it loads, not yet an empty chat.
    expect(model.getState().loaded).toBe(false);
    await switching;
    expect(model.getState().loaded).toBe(true);
    timers.runAll();
    expect(client.calls.filter((c) => c.method === "markRead")).toEqual([
      { method: "markRead", params: { chat: "#ops" } },
    ]);
  });

  it("adds what arrives in the open chat once, and marks a burst read once", async () => {
    const client = new FakeClient();
    const timers = manualTimers();
    const model = new ChatScreenModel({
      connect: async () => client,
      reconnects: false,
      setTimer: timers.setTimer,
    });
    await model.start();
    timers.runAll();
    for (let i = 0; i < 50; i++)
      client.emit({ type: "message", message: msg(`b${String(i)}`) });
    client.emit({ type: "message", message: msg("b0") });
    client.emit({
      type: "message",
      message: msg("elsewhere", { chat: "#ops" }),
    });
    expect(model.getState().messages).toHaveLength(51);
    timers.runAll();
    // Once for the dwell, then once for the whole burst.
    expect(client.calls.filter((c) => c.method === "markRead").length).toBe(2);
    client.emit({
      type: "message-updated",
      message: { ...msg("b1"), text: "edited" },
    });
    expect(model.getState().messages[2]?.text).toBe("edited");
  });

  it("keeps the thread in time order, and lets go of a row the node no longer keeps", async () => {
    const client = new FakeClient();
    client.messages["#bluetooth"] = [
      msg("a", { timestampMs: 100 }),
      msg("c", { timestampMs: 300 }),
    ];
    const timers = manualTimers();
    const model = new ChatScreenModel({
      connect: async () => client,
      reconnects: false,
      setTimer: timers.setTimer,
    });
    await model.start();
    // A late arrival, from a sync or a slow path, lands among its own time.
    client.emit({ type: "message", message: msg("b", { timestampMs: 200 }) });
    client.emit({ type: "message", message: msg("d", { timestampMs: 400 }) });
    expect(model.getState().messages.map((m) => m.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    // A disappearing message gone, or a row replaced by another copy.
    client.emit({ type: "message-removed", chat: "#bluetooth", id: "b" });
    client.emit({ type: "message-removed", chat: "#ops", id: "c" });
    expect(model.getState().messages.map((m) => m.id)).toEqual(["a", "c", "d"]);
  });

  it("does not mark a chat read that was reached while a burst was pending", async () => {
    const client = new FakeClient();
    const timers = manualTimers();
    const model = new ChatScreenModel({
      connect: async () => client,
      reconnects: false,
      setTimer: timers.setTimer,
    });
    await model.start();
    timers.runAll();
    client.emit({ type: "message", message: msg("b") });
    await model.select("#ops");
    timers.runAll();
    // #bluetooth's dwell mark, then #ops's own dwell; no mark carried across.
    expect(client.calls.filter((c) => c.method === "markRead")).toEqual([
      { method: "markRead", params: { chat: "#bluetooth" } },
      { method: "markRead", params: { chat: "#ops" } },
    ]);
  });

  it("rings the bell as Airhop pings: elsewhere, unmuted, fresh, and once a burst", async () => {
    const client = new FakeClient();
    client.chats = [
      chat("#bluetooth"),
      { ...chat("dm:0011223344556677"), kind: "dm" },
      { ...chat("#quiet"), muted: true },
    ];
    const timers = manualTimers();
    let bells = 0;
    const model = new ChatScreenModel({
      connect: async () => client,
      reconnects: false,
      setTimer: timers.setTimer,
      bell: () => (bells += 1),
    });
    await model.start();
    timers.runAll();
    const fresh = (id: string, chatID: string): MessageView => ({
      ...msg(id, { chat: chatID }),
      timestampMs: Date.now(),
    });
    client.emit({ type: "message", message: fresh("open", "#bluetooth") });
    client.emit({ type: "message", message: fresh("muted", "#quiet") });
    client.emit({
      type: "message",
      message: msg("replayed", { chat: "#bluetooth" }),
    });
    client.emit({
      type: "message",
      message: { ...fresh("mine", "dm:0011223344556677"), mine: true },
    });
    expect(bells).toBe(0);
    client.emit({
      type: "message",
      message: fresh("dm1", "dm:0011223344556677"),
    });
    client.emit({
      type: "message",
      message: fresh("dm2", "dm:0011223344556677"),
    });
    expect(bells).toBe(1);
    timers.runAll();
    client.emit({
      type: "message",
      message: fresh("dm3", "dm:0011223344556677"),
    });
    expect(bells).toBe(2);
    timers.runAll();
    // A chat the list has yet to show: history replayed into a location
    // channel stays quiet, a new DM does not.
    client.emit({
      type: "message",
      message: msg("history", { chat: "geohash:9q8yy" }),
    });
    expect(bells).toBe(2);
    client.emit({
      type: "message",
      message: fresh("hello", "dm:8899aabbccddeeff"),
    });
    expect(bells).toBe(3);
  });

  it("clears an info notice and a diagnostic after a while, and keeps an error and help", async () => {
    const client = new FakeClient();
    const timers = manualTimers();
    const model = new ChatScreenModel({
      connect: async () => client,
      reconnects: false,
      setTimer: timers.setTimer,
    });
    await model.start();
    model.setNotice({ text: "Sending notes.txt", tone: "info" });
    model.pushLog("warn radio: BlueZ (bluetoothd) is not running");
    timers.runAll();
    expect(model.getState().notice).toBeNull();
    expect(model.getState().log).toBeNull();
    model.setNotice({ text: "No such peer", tone: "error" });
    timers.runAll();
    expect(model.getState().notice).toEqual({
      text: "No such peer",
      tone: "error",
    });
    await model.submit("/help");
    timers.runAll();
    expect(model.getState().notice?.text).toMatch(/^\/join/);
  });

  it("says what to do while the radio is down, and takes it back once it is up", async () => {
    const client = new FakeClient();
    const timers = manualTimers();
    client.nodeStatus = status({ problem: "no-bluez", poweredOn: false });
    const model = new ChatScreenModel({
      connect: async () => client,
      reconnects: false,
      setTimer: timers.setTimer,
    });
    await model.start();
    expect(model.getState().notice).toEqual({
      text: "BlueZ is not running: sudo systemctl enable --now bluetooth",
      tone: "error",
    });
    client.nodeStatus = status();
    client.emit({ type: "status" });
    timers.runAll();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(model.getState().notice).toBeNull();
    expect(model.getState().status?.bluetooth.problem).toBeNull();
  });

  it("sends, and keeps the line when the node refuses it", async () => {
    const client = new FakeClient();
    const model = new ChatScreenModel({
      connect: async () => client,
      reconnects: false,
    });
    await model.start();
    expect(await model.submit("hello")).toBe(true);
    expect(await model.submit("much too long a line")).toBe(false);
    expect(model.getState().notice).toEqual({
      text: "Too long",
      tone: "error",
    });
    expect(await model.submit("   ")).toBe(false);
    // The next action clears it, so it is never read as that one's.
    expect(await model.submit("hi")).toBe(true);
    expect(model.getState().notice).toBeNull();
    await model.submit("/join");
    expect(model.getState().notice?.text).toMatch(/^Usage/);
    expect(await model.submit("/dm alice")).toBe(false);
    expect(model.getState().notice?.text).toBe(
      "alice could be 2 peers; use a peer ID: alice 0011223344556677, alice 8899aabbccddeeff",
    );
    expect(await model.submit("/join #9q8yy")).toBe(true);
    expect(model.getState().notice).toBeNull();
  });

  it("runs its own commands, and passes /hug through as a message", async () => {
    const client = new FakeClient();
    const model = new ChatScreenModel({
      connect: async () => client,
      reconnects: false,
    });
    await model.start();
    expect(await model.submit("/join #9q8yy")).toBe(true);
    expect(model.getState().selected).toBe("geohash:9q8yy");
    expect(await model.submit("/nonsense")).toBe(false);
    expect(model.getState().notice).toEqual({
      text: "Unknown command /nonsense; /help lists them",
      tone: "error",
    });
    await model.submit("/lave");
    expect(model.getState().notice?.text).toBe(
      "Unknown command /lave; did you mean /leave?",
    );
    await model.submit("/hug");
    expect(client.calls.at(-1)).toMatchObject({
      method: "send",
      params: { text: "/hug" },
    });
  });

  it("waits for a daemon that went away and picks up where it was", async () => {
    let client = new FakeClient();
    const timers = manualTimers();
    let reachable = true;
    const model = new ChatScreenModel({
      connect: async () => {
        if (!reachable)
          throw new DaemonUnreachableError([
            { socketPath: "/s", code: "ENOENT" },
          ]);
        return client;
      },
      reconnects: true,
      setTimer: timers.setTimer,
    });
    await model.start();
    await model.select("#ops");
    reachable = false;
    client.drop();
    expect(model.getState().connection).toBe("reconnecting");
    timers.runAll();
    await tick();
    expect(model.getState().connection).toBe("reconnecting");
    // A send tried meanwhile says why it went nowhere, until the node is back.
    await model.submit("anyone?");
    expect(model.getState().notice?.text).toBe("Not connected to the node");
    reachable = true;
    client = new FakeClient();
    timers.runAll();
    await tick();
    await tick();
    expect(model.getState().connection).toBe("connected");
    expect(model.getState().selected).toBe("#ops");
    expect(model.getState().notice?.text).toBe("Reconnected");
  });

  it("stops waiting for a daemon whose socket refuses this user", async () => {
    const client = new FakeClient();
    const timers = manualTimers();
    let refuse = false;
    const model = new ChatScreenModel({
      connect: async () => {
        if (refuse)
          throw new DaemonUnreachableError([
            { socketPath: "/s", code: "EACCES" },
          ]);
        return client;
      },
      reconnects: true,
      setTimer: timers.setTimer,
    });
    await model.start();
    refuse = true;
    client.drop();
    timers.runAll();
    await tick();
    expect(model.getState().connection).toBe("ended");
  });

  it("ends when an in-process node stops, or the node is wiped", async () => {
    const client = new FakeClient();
    const model = new ChatScreenModel({
      connect: async () => client,
      reconnects: false,
    });
    await model.start();
    client.emit({ type: "shutdown", reason: "wiped" });
    expect(model.getState().connection).toBe("ended");
    expect(model.getState().ended).toBe("This node was wiped");
  });
});
