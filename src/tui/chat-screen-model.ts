// What the chat screen shows, kept apart from how it draws it: the
// connection to the node, the chat list, the open thread and the status, fed
// by the node's events. The screen subscribes and re-renders; tests drive it
// with a fake client.

import type { ApiClient } from "../api/api-client";
import {
  MAX_READ_LIMIT,
  type ChatView,
  type MessageView,
  type NodeEvent,
  type StatusView,
} from "../api/protocol";
import {
  DaemonGoneError,
  DaemonUnreachableError,
  RECONNECT_DELAY_MS,
} from "../api/rpc-client";
import { RpcError } from "../api/rpc-error";
import { didYouMean } from "../commands/did-you-mean";
import { readFileToSend } from "../commands/file-to-send";
import { joinTarget } from "../commands/join-target";
import { RADIO_FIX, sanitize } from "../commands/output";
import { describeError } from "../log";

// A chat passed through on the way to another is not read: opening one marks
// it read (sending read receipts in a DM) only once it has stayed open this
// long.
const READ_DWELL_MS = 1_000;
// Events arrive in bursts (a sync reply fills a chat, a spammer floods one);
// refetching, and marking the open chat read, once per burst is enough.
const REFRESH_DELAY_MS = 150;
const DAEMON_GONE = "The daemon went away; waiting for it to come back";
const NOT_CONNECTED = "Not connected to the node";
const NO_CHAT = "No chat is open";
// A read dwell that has not started: the open chat's thread has yet to show.
const DWELL_OWED = { cancel(): void {} };
// Long enough to read a passing notice, such as "Reconnected", or a diagnostic.
const INFO_NOTICE_MS = 6_000;
// The most any chat keeps (a DM, group or private channel); the daemon
// says when a row leaves, so a public room's shorter thread stays in step.
const THREAD_LIMIT = MAX_READ_LIMIT;
// Airhop's ROOM_REPLAY_WINDOW_MS: a public message older than this on arrival
// is history a relay or a sync replayed, not news, and rings nothing.
export const ROOM_REPLAY_WINDOW_MS = 5 * 60 * 1000;
// Airhop's ARRIVED_COOLDOWN_MS, the floor between two arrival haptics: one
// bell for a burst, however many messages it carries.
export const BELL_GAP_MS = 3_000;

export type ConnectionState =
  "connecting" | "connected" | "reconnecting" | "ended";

export interface Notice {
  text: string;
  tone: "info" | "error";
}

export interface ScreenState {
  connection: ConnectionState;
  status: StatusView | null;
  chats: ChatView[];
  selected: string | null;
  messages: MessageView[];
  // Whether `messages` is the open chat's thread yet, rather than empty while
  // it loads.
  loaded: boolean;
  notice: Notice | null;
  // The latest diagnostic from a node running in this process.
  log: string | null;
  // Why the screen ended, when it did on its own.
  ended: string | null;
}

export interface ChatScreenModelOptions {
  // Resolves a connected client; with `reconnects`, it is called again
  // whenever the connection drops.
  connect: () => Promise<ApiClient>;
  reconnects: boolean;
  setTimer?: (fn: () => void, ms: number) => { cancel(): void };
  // The terminal's bell, the chat screen's counterpart to the app's haptic.
  bell?: () => void;
}

// What Tab completes after a slash, each a command below or, for /hug and
// /slap, one sent as a message. /msg and /q stay as unlisted aliases.
export const SLASH_COMMANDS = [
  "dm",
  "file",
  "help",
  "hug",
  "join",
  "leave",
  "quit",
  "slap",
];

// Short enough for an 80-column status line.
const HELP =
  "/join <link or geohash>  /dm <peer>  /file <path>  /leave  /hug  /slap  /quit";

// A message placed where its time puts it, as the chat store places it: one
// that arrives late (a sync reply, a slow path over several hops) lands among
// its own time rather than at the bottom.
function inTimeOrder(
  messages: MessageView[],
  message: MessageView,
): MessageView[] {
  let at = messages.length;
  while (at > 0 && (messages[at - 1]?.timestampMs ?? 0) > message.timestampMs)
    at -= 1;
  return [...messages.slice(0, at), message, ...messages.slice(at)];
}

function defaultTimer(fn: () => void, ms: number): { cancel(): void } {
  const handle = setTimeout(fn, ms);
  handle.unref();
  return { cancel: () => clearTimeout(handle) };
}

export class ChatScreenModel {
  private state: ScreenState = {
    connection: "connecting",
    status: null,
    chats: [],
    selected: null,
    messages: [],
    loaded: false,
    notice: null,
    log: null,
    ended: null,
  };
  private readonly listeners = new Set<() => void>();
  private client: ApiClient | null = null;
  private detach: (() => void)[] = [];
  private stopped = false;
  private retry: { cancel(): void } | null = null;
  private refreshChats: { cancel(): void } | null = null;
  private refreshStatus: { cancel(): void } | null = null;
  private readDwell: { cancel(): void } | null = null;
  private readMark: { cancel(): void } | null = null;
  private noticeExpiry: { cancel(): void } | null = null;
  private logExpiry: { cancel(): void } | null = null;
  private bellQuiet: { cancel(): void } | null = null;
  private readonly setTimer: NonNullable<ChatScreenModelOptions["setTimer"]>;

  constructor(private readonly options: ChatScreenModelOptions) {
    this.setTimer = options.setTimer ?? defaultTimer;
  }

  // ---- For React's useSyncExternalStore ----

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): ScreenState => this.state;

  private update(patch: Partial<ScreenState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  // ---- Lifecycle ----

  async start(): Promise<void> {
    await this.attach();
  }

  stop(): void {
    this.stopped = true;
    this.retry?.cancel();
    this.refreshChats?.cancel();
    this.refreshStatus?.cancel();
    this.readDwell?.cancel();
    this.readMark?.cancel();
    this.noticeExpiry?.cancel();
    this.logExpiry?.cancel();
    this.bellQuiet?.cancel();
    this.release();
  }

  private release(): void {
    for (const off of this.detach) off();
    this.detach = [];
    this.client?.close();
    this.client = null;
  }

  private async attach(): Promise<void> {
    if (this.stopped) return;
    let client: ApiClient;
    try {
      client = await this.options.connect();
    } catch (error) {
      if (this.options.reconnects && this.state.connection === "reconnecting") {
        // Only a daemon that is not there yet is worth waiting for; one that
        // refuses this user, or anything stranger, will not change.
        if (
          error instanceof DaemonUnreachableError &&
          !error.permissionDenied
        ) {
          this.scheduleReconnect();
        } else {
          this.end(describeError(error));
        }
        return;
      }
      throw error;
    }
    if (this.stopped) {
      client.close();
      return;
    }
    this.client = client;
    this.detach.push(client.onEvent((event) => this.onEvent(event)));
    this.detach.push(client.onClose(() => this.onClosed()));
    try {
      await client.call("subscribe", {});
      // Back from a restart, a radio still down says again what to do, since
      // the daemon's going away took its advice off the status line.
      const wasReconnecting = this.state.connection === "reconnecting";
      // Connected once there is something to show, so an empty list before
      // then never reads as no chats.
      await Promise.all([this.loadChats(), this.loadStatus(wasReconnecting)]);
      this.update({ connection: "connected" });
      // "Reconnected" replaces the outage's notice, but not advice the fresh
      // status put in its place.
      const stale = [DAEMON_GONE, NOT_CONNECTED];
      if (wasReconnecting && stale.includes(this.state.notice?.text ?? "")) {
        this.setNotice({ text: "Reconnected", tone: "info" });
      }
      if (this.state.selected === null) {
        const first =
          this.state.chats.find((chat) => chat.id === "#bluetooth") ??
          this.state.chats[0];
        if (first !== undefined) await this.select(first.id);
      } else {
        await this.loadThread(this.state.selected);
      }
    } catch (error) {
      if (error instanceof DaemonGoneError) return;
      throw error;
    }
  }

  private onClosed(): void {
    this.release();
    if (this.stopped || this.state.connection === "ended") return;
    if (!this.options.reconnects) {
      this.end("The node stopped");
      return;
    }
    this.update({
      connection: "reconnecting",
      notice: { text: DAEMON_GONE, tone: "error" },
    });
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    this.retry?.cancel();
    this.retry = this.setTimer(() => {
      this.retry = null;
      this.attach().catch((error: unknown) => this.end(describeError(error)));
    }, RECONNECT_DELAY_MS);
  }

  private end(reason: string): void {
    this.update({ connection: "ended", ended: reason });
    this.stop();
  }

  // ---- Events ----

  private onEvent(event: NodeEvent): void {
    switch (event.type) {
      case "message":
        if (this.rings(event.message)) this.ringBell();
        if (event.message.chat === this.state.selected) {
          if (!this.state.messages.some((m) => m.id === event.message.id)) {
            this.update({
              messages: inTimeOrder(this.state.messages, event.message).slice(
                -THREAD_LIMIT,
              ),
            });
          }
          // The thread is open, so what arrives in it is read, as in the app,
          // unless the chat was only just reached and may be passed by.
          if (!event.message.mine && this.readDwell === null)
            this.markReadSoon();
        }
        this.scheduleChats();
        return;
      case "message-updated":
        if (event.message.chat === this.state.selected) {
          this.update({
            messages: this.state.messages.map((m) =>
              m.id === event.message.id ? event.message : m,
            ),
          });
        }
        return;
      case "message-removed":
        if (event.chat === this.state.selected) {
          this.update({
            messages: this.state.messages.filter((m) => m.id !== event.id),
          });
        }
        return;
      case "chats":
        this.scheduleChats();
        return;
      // A DM goes by the name its peer announces, so the list reads again.
      case "peers":
        this.scheduleStatus();
        this.scheduleChats();
        return;
      case "status":
        this.scheduleStatus();
        return;
      case "shutdown":
        if (event.reason === "wiped") this.end("This node was wiped");
        return;
    }
  }

  // Airhop's rules for an app in use: a message pings only from a chat other
  // than the one open, and never from a muted chat or as replayed public
  // history.
  private rings(message: MessageView): boolean {
    if (message.mine) return false;
    if (message.system || message.chat === this.state.selected) return false;
    const chat = this.state.chats.find((c) => c.id === message.chat);
    if (chat?.muted === true) return false;
    // A chat the list has yet to show (joined from another shell a moment
    // ago) goes by its ID: only a DM or a group is surely private.
    const publicRoom =
      chat === undefined
        ? !message.chat.startsWith("dm:") && !message.chat.startsWith("group:")
        : chat.kind === "public" || chat.kind === "location";
    return !(
      publicRoom && Date.now() - message.timestampMs > ROOM_REPLAY_WINDOW_MS
    );
  }

  private ringBell(): void {
    if (this.options.bell === undefined || this.bellQuiet !== null) return;
    this.options.bell();
    this.bellQuiet = this.setTimer(() => {
      this.bellQuiet = null;
    }, BELL_GAP_MS);
  }

  private scheduleChats(): void {
    this.refreshChats ??= this.setTimer(() => {
      this.refreshChats = null;
      void this.loadChats().catch(() => {});
    }, REFRESH_DELAY_MS);
  }

  private scheduleStatus(): void {
    this.refreshStatus ??= this.setTimer(() => {
      this.refreshStatus = null;
      void this.loadStatus().catch(() => {});
    }, REFRESH_DELAY_MS);
  }

  private async loadChats(): Promise<void> {
    const client = this.client;
    if (client === null) return;
    const chats = await client.call("chats", {});
    // A chat left from another shell takes the screen to the next one.
    const selected = this.state.selected;
    if (selected !== null && !chats.some((chat) => chat.id === selected)) {
      this.update({ chats, selected: null, messages: [], loaded: false });
      const next = chats.find((chat) => chat.id === "#bluetooth") ?? chats[0];
      if (next !== undefined) await this.select(next.id);
      return;
    }
    this.update({ chats });
  }

  // A radio gone down says what to do about it until dismissed, and once it
  // is back the advice goes too; the header names the reason all along.
  private async loadStatus(fresh = false): Promise<void> {
    const client = this.client;
    if (client === null) return;
    const status = await client.call("status", {});
    const before = fresh
      ? null
      : (this.state.status?.bluetooth.problem ?? null);
    const problem = status.bluetooth.problem;
    this.update({ status });
    if (problem === before) return;
    if (problem !== null) {
      this.setNotice({ text: RADIO_FIX[problem], tone: "error" });
    } else if (
      before !== null &&
      this.state.notice?.text === RADIO_FIX[before]
    ) {
      this.setNotice(null);
    }
  }

  private async loadThread(chat: string): Promise<void> {
    const client = this.client;
    if (client === null) return;
    const page = await client.call("read", { chat, limit: THREAD_LIMIT });
    if (this.state.selected !== chat) return;
    this.update({ messages: page.messages, loaded: true });
    // A chat is read once it has been open a moment, counted from when its
    // messages show, so one passed through on the way to another is not.
    this.readDwell?.cancel();
    this.readDwell = this.setTimer(() => {
      this.readDwell = null;
      if (this.state.selected === chat) this.markSelectedRead();
    }, READ_DWELL_MS);
  }

  private markReadSoon(): void {
    const chat = this.state.selected;
    this.readMark ??= this.setTimer(() => {
      this.readMark = null;
      // Not a chat reached since, which still owes its dwell.
      if (this.state.selected === chat && this.readDwell === null)
        this.markSelectedRead();
    }, REFRESH_DELAY_MS);
  }

  private markSelectedRead(): void {
    const chat = this.state.selected;
    if (chat === null || this.client === null) return;
    void this.client.call("markRead", { chat }).catch(() => {});
  }

  // ---- What the person does ----

  async select(chat: string): Promise<void> {
    if (chat === this.state.selected) return;
    this.update({ selected: chat, messages: [], loaded: false });
    // Owed from the moment it opens, so a message arriving before its thread
    // shows does not mark it read; the dwell starts once it does.
    this.readDwell?.cancel();
    this.readDwell = DWELL_OWED;
    await this.guard(() => this.loadThread(chat));
  }

  async selectRelative(delta: number): Promise<void> {
    const chats = this.state.chats;
    if (chats.length === 0) return;
    const index = chats.findIndex((chat) => chat.id === this.state.selected);
    // From no chat open, down opens the first and up the last.
    const from = index >= 0 ? index : delta > 0 ? -1 : 0;
    const next = chats[(from + delta + chats.length) % chats.length];
    if (next !== undefined) await this.select(next.id);
  }

  // An error stays until dismissed, and so does help the person asked for.
  setNotice(notice: Notice | null, fades = notice?.tone === "info"): void {
    this.noticeExpiry?.cancel();
    this.noticeExpiry = null;
    this.update({ notice });
    if (!fades) return;
    this.noticeExpiry = this.setTimer(() => {
      this.noticeExpiry = null;
      if (this.state.notice === notice) this.update({ notice: null });
    }, INFO_NOTICE_MS);
  }

  // A diagnostic passes as an info notice does, so the keys come back; the
  // header still shows the state it was about.
  pushLog(line: string): void {
    this.logExpiry?.cancel();
    // From Airhop or a library, so possibly from a relay: drawn as text only.
    const text = sanitize(line);
    this.update({ log: text });
    this.logExpiry = this.setTimer(() => {
      this.logExpiry = null;
      if (this.state.log === text) this.update({ log: null });
    }, INFO_NOTICE_MS);
  }

  // A line from the composer: a message, or one of the screen's commands.
  // Resolves true when the composer should clear.
  async submit(line: string): Promise<boolean> {
    const text = line.trim();
    if (text.length === 0) return false;
    // What the last line left on the status line goes, so an earlier error is
    // not read as this one's.
    this.setNotice(null);
    if (text.startsWith("/") && !/^\/(hug|slap)(\s|$)/i.test(text)) {
      return this.command(text);
    }
    const chat = this.state.selected;
    if (chat === null) return this.fail(NO_CHAT);
    return this.guard(async () => {
      const result = await this.requireClient().call("send", { chat, text });
      this.setNotice(
        result.notice === null
          ? null
          : { text: result.notice.text, tone: "info" },
      );
    });
  }

  private async command(text: string): Promise<boolean> {
    const word = /^\/(\S*)/.exec(text)?.[1] ?? "";
    // The rest as typed, so a path keeps its spaces.
    const argument = text.slice(1 + word.length).trim();
    const chat = this.state.selected;
    switch (word.toLowerCase()) {
      case "help":
        this.setNotice({ text: HELP, tone: "info" }, false);
        return true;
      case "quit":
      case "q":
        this.end("");
        return true;
      case "join":
        if (argument === "") return this.usage("/join <link or geohash>");
        return this.guard(async () => {
          const target = joinTarget(argument);
          const result =
            "geohash" in target
              ? await this.requireClient().call("joinLocation", {
                  geohash: target.geohash,
                })
              : await this.requireClient().call("joinChannel", {
                  link: target.link,
                });
          await this.loadChats();
          await this.select(result.chat);
        });
      case "dm":
      case "msg":
        if (argument === "") return this.usage("/dm <peer>");
        return this.guard(async () => {
          const result = await this.requireClient().call("openDm", {
            peer: argument,
          });
          await this.loadChats();
          await this.select(result.chat);
        });
      case "file":
        if (argument === "") return this.usage("/file <path>");
        if (chat === null) return this.fail(NO_CHAT);
        return this.guard(async () => {
          const file = await readFileToSend(argument);
          await this.requireClient().call("sendFile", {
            chat,
            name: file.name,
            dataBase64: file.dataBase64,
          });
          this.setNotice({
            text: `Sending ${sanitize(file.name)}`,
            tone: "info",
          });
        });
      case "leave":
        if (chat === null) return this.fail(NO_CHAT);
        return this.guard(async () => {
          await this.requireClient().call("leave", { chat });
          await this.loadChats();
        });
      default: {
        const names = SLASH_COMMANDS.map((name) => `/${name}`);
        const hint = didYouMean(`/${word}`, names) ?? "/help lists them";
        return this.fail(`Unknown command /${word}; ${hint}`);
      }
    }
  }

  private usage(text: string): boolean {
    return this.fail(`Usage: ${text}`);
  }

  private fail(text: string): boolean {
    this.setNotice({ text, tone: "error" });
    return false;
  }

  private requireClient(): ApiClient {
    if (this.client === null) throw new Error(NOT_CONNECTED);
    return this.client;
  }

  // Runs an action and turns its failure into the status line, never a
  // crash; resolves whether it worked.
  private async guard(body: () => Promise<void>): Promise<boolean> {
    try {
      await body();
      return true;
    } catch (error) {
      if (error instanceof DaemonGoneError) return false;
      const text =
        error instanceof RpcError ? error.message : describeError(error);
      // A name that fits several says which, as the command line does.
      const matches =
        error instanceof RpcError
          ? (error.data as { matches?: unknown } | undefined)?.matches
          : undefined;
      const choices = Array.isArray(matches)
        ? `: ${matches.map(String).join(", ")}`
        : "";
      this.setNotice({ text: sanitize(`${text}${choices}`), tone: "error" });
      return false;
    }
  }
}
