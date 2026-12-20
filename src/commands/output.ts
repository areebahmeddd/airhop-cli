// How commands print: data to stdout, diagnostics to stderr, JSON when asked,
// color only on a terminal that has not opted out.

import { styleText } from "node:util";
import type {
  AttachmentView,
  ChatView,
  MessageView,
  StatusView,
} from "../api/protocol";

// One meaning per color, in every command and on the chat screen: green is
// end-to-end encrypted and blue a verified contact, as in the app, yellow is
// waiting or degraded, and red is down, failed or blocked. Everything else is
// bold for what to read first and dim for what can be skipped.
type Style = "bold" | "dim" | "red" | "green" | "yellow" | "blue";

export interface Output {
  readonly json: boolean;
  readonly color: boolean;
  // A line of data.
  line(text?: string): void;
  // The whole answer as JSON, for --json.
  data(value: unknown): void;
  // A note for the person, never for a pipe: to stderr.
  note(text: string): void;
  style(style: Style, text: string): string;
}

const KIND_WORD: Record<ChatView["kind"], string> = {
  public: "public",
  location: "location",
  private: "private",
  dm: "direct",
  group: "group",
};

// Beside a verified contact's name where the word "verified" does not fit:
// blue, as in the app, and a glyph, so it reads without color too.
export const VERIFIED_MARK = "✓";

// A chat's kind in a word, the same in `chat list` and the composer's prompt.
export function kindWord(chat: ChatView): string {
  return chat.teleported ? "teleported" : KIND_WORD[chat.kind];
}

// Each reason the radio is down, then what to do: a command after a colon,
// advice after a semicolon.
export const RADIO_FIX: Record<
  NonNullable<StatusView["bluetooth"]["problem"]>,
  string
> = {
  "no-bus": "The system D-Bus is not reachable: sudo systemctl start dbus",
  "no-bluez": "BlueZ is not running: sudo systemctl enable --now bluetooth",
  "access-denied":
    "BlueZ refused this user: sudo usermod -aG bluetooth $USER, then log in again",
  "no-adapter":
    "No Bluetooth adapter found; bluetoothctl list shows them, --adapter picks one",
  off: "The adapter is off or blocked: rfkill unblock bluetooth",
};

// Color is off for NO_COLOR (no-color.org), --no-color, or a stdout that is
// not a terminal.
export function colorWanted(
  flag: boolean,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!flag) return false;
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.TERM === "dumb") return false;
  return process.stdout.isTTY === true;
}

export function createOutput(options: {
  json: boolean;
  color: boolean;
}): Output {
  return {
    json: options.json,
    color: options.color,
    line(text = "") {
      process.stdout.write(`${text}\n`);
    },
    data(value) {
      process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
    },
    note(text) {
      process.stderr.write(`${text}\n`);
    },
    style(style, text) {
      return options.color
        ? styleText(style, text, { validateStream: false })
        : text;
    },
  };
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

// 14:05 today, 2026-12-11 14:05 otherwise, in local time.
export function formatTime(ms: number, now: number = Date.now()): string {
  const at = new Date(ms);
  const today = new Date(now);
  const clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const sameDay =
    at.getFullYear() === today.getFullYear() &&
    at.getMonth() === today.getMonth() &&
    at.getDate() === today.getDate();
  if (sameDay) return clock;
  return `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${clock}`;
}

// IEC units: every size Airhop handles is a power of two.
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

export function formatAgo(ms: number, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - ms) / 1000));
  if (seconds < 60) return `${String(seconds)} s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${String(hours)} h ago`;
  return `${String(Math.round(hours / 24))} d ago`;
}

const ATTACHMENT_WORD: Record<AttachmentView["type"], string> = {
  image: "photo",
  voice: "voice note",
  document: "file",
  video: "video",
};

// The body of a message as one line: its words, or what it carries.
export function messageBody(message: MessageView): string {
  const parts: string[] = [];
  if (message.attachment !== null) {
    const a = message.attachment;
    const size = a.sizeBytes === null ? "" : ` (${formatBytes(a.sizeBytes)})`;
    const where = a.path === null ? "" : `, saved to ${a.path}`;
    parts.push(`[${ATTACHMENT_WORD[a.type]}] ${a.name}${size}${where}`);
  }
  if (message.location !== null) {
    const { lat, lng, accuracyM } = message.location;
    const accuracy =
      accuracyM === null ? "" : ` (within ${String(Math.round(accuracyM))} m)`;
    parts.push(`[location] ${lat.toFixed(5)}, ${lng.toFixed(5)}${accuracy}`);
  }
  if (message.live === "video")
    parts.push("[live video] streaming; not shown on this node");
  if (message.text.length > 0) parts.push(message.text);
  return parts.join(" ");
}

// A status as a word: the ticks the app draws do not survive a pipe.
export function statusWord(message: MessageView): string | null {
  if (!message.mine || message.status === null) return null;
  return message.status;
}

// Control characters a peer put in a message would otherwise move the
// cursor, retitle the window or clear the screen of whoever reads it, and a
// bidirectional override would make a line read as something it is not. A
// message body keeps its tabs and line breaks.
export function sanitizeText(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "\ufffd")
      .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
  );
}

// A name, a label or a log line is one line: a tab or a line break in one
// would move the cursor and break the layout around it.
export function sanitize(text: string): string {
  return sanitizeText(text).replace(/[\t\n]/g, " ");
}

export function messageLine(
  output: Output,
  message: MessageView,
  now = Date.now(),
): string {
  const when = formatTime(message.timestampMs, now);
  const time = output.style("dim", when);
  // Later lines of a message start under its first, past the time.
  const body = sanitizeText(messageBody(message)).replaceAll(
    "\n",
    `\n${" ".repeat(when.length + 2)}`,
  );
  if (message.system) return `${time}  ${output.style("dim", body)}`;
  const who = message.mine ? "you" : sanitize(message.senderName);
  const name = output.style("bold", who);
  const status = statusWord(message);
  const tail =
    status === null
      ? ""
      : ` ${output.style(status === "failed" ? "red" : "dim", `(${status})`)}`;
  return `${time}  ${name}: ${body}${tail}`;
}
