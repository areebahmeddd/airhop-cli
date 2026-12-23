// Conversations: listing, reading, writing, joining and leaving them, and the
// files that travel in them.

import type { Command } from "commander";
import { writeFileSync } from "node:fs";
import { constants } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ApiClient } from "../api/api-client";
import {
  MAX_READ_LIMIT,
  type ChatView,
  type MessageView,
} from "../api/protocol";
import {
  DaemonGoneError,
  DaemonUnreachableError,
  RECONNECT_DELAY_MS,
} from "../api/rpc-client";
import { clipToWidth } from "../tui/clip-to-width";
import { action, withClient, type CommandContext } from "./context";
import { examples } from "./examples";
import { CommandError, ExitCode } from "./exit-codes";
import { readFileToSend } from "./file-to-send";
import { joinTarget } from "./join-target";
import {
  formatAgo,
  formatBytes,
  kindWord,
  messageLine,
  sanitize,
  type Output,
} from "./output";
import { readStdin } from "./prompt";
import { printQr } from "./qr-text";

// A reconnect rereads at most MAX_READ_LIMIT rows, so remembering the last
// 1,000 IDs printed keeps any of them from printing twice.
const FOLLOW_SEEN_MAX = 1_000;

function chatLine(output: Output, chat: ChatView): string {
  const unread =
    chat.unread > 0 ? output.style("bold", ` (${String(chat.unread)})`) : "";
  const kind = output.style("dim", kindWord(chat).padEnd(10));
  const when =
    chat.lastActivityMs > 0
      ? output.style("dim", formatAgo(chat.lastActivityMs))
      : "";
  const preview =
    chat.preview === null ? "" : clipToWidth(`  ${sanitize(chat.preview)}`, 60);
  return `${kind} ${sanitize(chat.label)}${unread}  ${when}${output.style("dim", preview)}`;
}

function jsonLine(output: Output, value: unknown): void {
  output.line(JSON.stringify(value));
}

async function messageText(words: string[]): Promise<string> {
  if (words.length === 0 || (words.length === 1 && words[0] === "-")) {
    if (process.stdin.isTTY === true) {
      throw new CommandError(
        "Nothing to send: give the words, or pipe them in",
        ExitCode.Usage,
      );
    }
    return readStdin();
  }
  return words.join(" ");
}

// Prints the chat's tail, then each message as it arrives, until Ctrl+C or
// the node is wiped. A daemon that restarts is waited for and picked up
// again; nothing seen is printed twice.
async function follow(
  context: CommandContext,
  chat: string,
  limit: number,
): Promise<void> {
  const { output } = context;
  const seen = new Set<string>();
  const print = (message: MessageView): void => {
    if (seen.has(message.id)) return;
    seen.add(message.id);
    if (seen.size > FOLLOW_SEEN_MAX) {
      const oldest = seen.values().next();
      if (oldest.done !== true) seen.delete(oldest.value);
    }
    if (output.json) jsonLine(output, message);
    else output.line(messageLine(output, message));
  };

  let interrupted: NodeJS.Signals | null = null;
  let wiped = false;
  // Settles once, whatever step the loop is at when the follow has to end.
  let finish: () => void = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const onSignal = (signal: NodeJS.Signals): void => {
    // The conventional exit for a command a signal ended: 128 plus its number.
    const code = 128 + constants.signals[signal];
    // A second one ends it even while a daemon that stopped answering holds a
    // call open.
    if (interrupted !== null) process.exit(code);
    interrupted = signal;
    process.exitCode = code;
    finish();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    let first = true;
    while (interrupted === null && !wiped) {
      let client: ApiClient;
      try {
        client = await context.connect();
      } catch (error) {
        if (
          first ||
          !(error instanceof DaemonUnreachableError) ||
          error.permissionDenied
        ) {
          throw error;
        }
        await Promise.race([finished, sleep(RECONNECT_DELAY_MS)]);
        continue;
      }
      try {
        // A Ctrl+C while connecting ends the follow here, not at the next
        // message.
        if (interrupted !== null) break;
        const closed = new Promise<void>((resolve) => client.onClose(resolve));
        let chatID: string | null = null;
        client.onEvent((event) => {
          if (event.type === "message" && event.message.chat === chatID)
            print(event.message);
          if (event.type === "shutdown" && event.reason === "wiped") {
            wiped = true;
            finish();
          }
        });
        await client.call("subscribe", {});
        const page = await client.call("read", { chat, limit });
        chatID = page.chat.id;
        if (!first) output.note("Reconnected");
        for (const message of page.messages) print(message);
        first = false;
        await Promise.race([closed, finished]);
        if (interrupted === null && !wiped) {
          output.note("The daemon went away; waiting for it to come back");
        }
      } catch (error) {
        if (!(error instanceof DaemonGoneError) || first) throw error;
      } finally {
        client.close();
      }
    }
    // The chat went with the node, and nothing will come back to follow.
    if (wiped && interrupted === null) {
      throw new CommandError("This node was wiped", ExitCode.NoDaemon);
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

export function registerChatCommands(program: Command): void {
  const chat = program.command("chat").description("conversations");

  examples(
    chat
      .command("list", { isDefault: true })
      .description("every conversation, most recent first")
      .option("-a, --all", "include empty location channels")
      .action(
        action(async (context, options) => {
          const chats = await withClient(context, (client) =>
            client.call("chats", { all: options.all === true }),
          );
          if (context.output.json) context.output.data(chats);
          else if (chats.length === 0) context.output.note("No chats yet");
          else
            for (const c of chats)
              context.output.line(chatLine(context.output, c));
        }),
      ),
    [
      "airhop chat list",
      "airhop chat list --json | jq '.[] | select(.unread > 0)'",
    ],
  );

  examples(
    chat
      .command("read <chat>")
      .description(
        "the latest messages in a chat; a chat is its name, #channel or a peer",
      )
      .option(
        "-n, --lines <count>",
        `how many messages, up to ${MAX_READ_LIMIT}`,
        "20",
      )
      .option("-f, --follow", "keep printing messages as they arrive")
      .option(
        "--mark-read",
        "mark the chat read, which sends read receipts in a DM",
      )
      .action(
        action(async (context, options, chatRef: string) => {
          const limit = Number(options.lines);
          if (!Number.isInteger(limit) || limit < 1 || limit > MAX_READ_LIMIT) {
            throw new CommandError(
              `--lines takes a whole number from 1 to ${MAX_READ_LIMIT}`,
              ExitCode.Usage,
            );
          }
          if (options.follow === true) {
            if (options.markRead === true) {
              await withClient(context, (client) =>
                client.call("markRead", { chat: chatRef }),
              );
            }
            await follow(context, chatRef, limit);
            return;
          }
          const page = await withClient(context, (client) =>
            client.call("read", {
              chat: chatRef,
              limit,
              markRead: options.markRead === true,
            }),
          );
          const { output } = context;
          if (output.json) {
            output.data(page);
            return;
          }
          for (const message of page.messages)
            output.line(messageLine(output, message));
          if (page.messages.length === 0)
            output.note(`Nothing in ${sanitize(page.chat.label)} yet`);
        }),
      ),
    [
      "airhop chat read '#bluetooth'",
      "airhop chat read alice -n 50",
      "airhop chat read '#bluetooth' --follow",
    ],
  );

  examples(
    chat
      .command("send <chat> [words...]")
      .description("send a message; with no words, or -, it is read from stdin")
      .option(
        "--nearby",
        "in #bluetooth, keep it off the bridge: radio range only",
      )
      .action(
        action(async (context, options, chatRef: string, words: unknown) => {
          const text = await messageText(words as string[]);
          const result = await withClient(context, (client) =>
            client.call("send", {
              chat: chatRef,
              text,
              nearbyOnly: options.nearby === true,
            }),
          );
          if (context.output.json) context.output.data(result);
          else if (result.notice !== null)
            context.output.note(result.notice.text);
        }),
      ),
    [
      "airhop chat send '#bluetooth' hello from the Pi",
      "airhop chat send alice 'see you at 6'",
      "uptime | airhop chat send ops-room",
    ],
  );

  examples(
    chat
      .command("mark-read <chat>")
      .description(
        "clear a chat's unread count; in a DM this sends read receipts",
      )
      .action(
        action(async (context, _options, chatRef: string) => {
          const result = await withClient(context, (client) =>
            client.call("markRead", { chat: chatRef }),
          );
          if (context.output.json) context.output.data(result);
        }),
      ),
    ["airhop chat mark-read alice"],
  );

  examples(
    chat
      .command("leave <chat>")
      .description("leave a channel or group, or close a DM")
      .action(
        action(async (context, _options, chatRef: string) => {
          const result = await withClient(context, (client) =>
            client.call("leave", { chat: chatRef }),
          );
          if (context.output.json) context.output.data(result);
          else context.output.note(`Left ${sanitize(result.label)}`);
        }),
      ),
    ["airhop chat leave '#ops'", "airhop chat leave 9q8yy"],
  );

  const channel = program
    .command("channel")
    .description("private and location channels");

  examples(
    channel
      .command("join <link-or-geohash>")
      .description(
        "join a private channel from its invite link, or a location channel by geohash",
      )
      .action(
        action(async (context, _options, target: string) => {
          const parsed = joinTarget(target);
          const result = await withClient(context, (client) =>
            "geohash" in parsed
              ? client.call("joinLocation", { geohash: parsed.geohash })
              : client.call("joinChannel", { link: parsed.link }),
          );
          if (context.output.json) context.output.data(result);
          else context.output.note(`Joined ${sanitize(result.label)}`);
        }),
      ),
    [
      "airhop channel join 'airhop://channel/ops?k=…'",
      "airhop channel join 9q8yy",
    ],
  );

  examples(
    channel
      .command("create <name>")
      .description(
        "create a private channel with a fresh key, and print its invite link",
      )
      .option("--internet", "carry it over Nostr as well as Bluetooth")
      .action(
        action(async (context, options, name: string) => {
          const result = await withClient(context, (client) =>
            client.call("createChannel", {
              name,
              overInternet: options.internet === true,
            }),
          );
          if (context.output.json) context.output.data(result);
          else {
            context.output.note(
              `Created ${sanitize(result.label)}; anyone with this link can join:`,
            );
            context.output.line(result.link);
          }
        }),
      ),
    ["airhop channel create ops", "airhop channel create ops --internet"],
  );

  examples(
    channel
      .command("invite <chat>")
      .description("print a private channel's invite link")
      .option("--qr", "draw it as a QR code a phone can scan")
      .option("--invert", "draw the QR code dark on light")
      .action(
        action(async (context, options, chatRef: string) => {
          const result = await withClient(context, (client) =>
            client.call("inviteLink", { chat: chatRef }),
          );
          if (context.output.json) context.output.data(result);
          else {
            if (options.qr === true) {
              printQr(context.output, result.link, options.invert === true);
            }
            context.output.line(result.link);
          }
        }),
      ),
    ["airhop channel invite '#ops' --qr"],
  );

  const file = program
    .command("file")
    .description("send a file, or save one that arrived");

  examples(
    file
      .command("send <chat> <path>")
      .description(
        "send a file of up to 1 MiB over Bluetooth, into #bluetooth or a DM with someone nearby",
      )
      .action(
        action(async (context, _options, chatRef: string, filePath: string) => {
          const file = await readFileToSend(filePath);
          const result = await withClient(context, (client) =>
            client.call("sendFile", {
              chat: chatRef,
              name: file.name,
              dataBase64: file.dataBase64,
            }),
          );
          if (context.output.json) context.output.data(result);
          else
            context.output.note(
              `Sending ${sanitize(file.name)} (${formatBytes(file.size)})`,
            );
        }),
      ),
    [
      "airhop file send alice ./notes.pdf",
      "airhop file send '#bluetooth' ./map.png",
    ],
  );

  examples(
    file
      .command("get <chat> <message-id>")
      .description("save a message's file; message ids are in chat read --json")
      .option("-o, --output <path>", "where to write it; - for stdout")
      .action(
        action(async (context, options, chatRef: string, messageID: string) => {
          const result = await withClient(context, (client) =>
            client.call("getFile", { chat: chatRef, message: messageID }),
          );
          const bytes = Buffer.from(result.dataBase64, "base64");
          const target =
            typeof options.output === "string" ? options.output : null;
          if (target === "-") {
            process.stdout.write(bytes);
            return;
          }
          // The node sends one safe path segment; a name is still never
          // trusted as a path.
          const destination =
            target ?? (path.basename(sanitize(result.name)) || "file");
          try {
            // A name the sender chose never overwrites a file already here.
            writeFileSync(destination, bytes, {
              flag: target === null ? "wx" : "w",
            });
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            throw new CommandError(
              code === "EEXIST"
                ? `${destination} already exists; pick another name with -o`
                : `Cannot write ${destination} (${code ?? "error"})`,
            );
          }
          if (context.output.json) {
            context.output.data({
              path: path.resolve(destination),
              name: result.name,
            });
          } else {
            context.output.note(
              `Saved ${sanitize(destination)} (${formatBytes(bytes.length)})`,
            );
          }
        }),
      ),
    ["airhop file get '#bluetooth' 6f1c… -o map.png"],
  );
}
