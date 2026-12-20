// The thread as terminal rows: each message wrapped to the pane's width
// ahead of drawing, so the view scrolls by row and a message taller than the
// pane can still be read from its first line to its last. A find marks what
// it matches in each sender's name and words, never in the time or status.

import stringWidth from "string-width";
import type { MessageView } from "../api/protocol";
import {
  formatTime,
  messageBody,
  sanitize,
  sanitizeText,
  statusWord,
} from "../commands/output";

export type SpanStyle = "dim" | "bold" | "plain" | "failed";

export interface Span {
  text: string;
  style: SpanStyle;
  // Matched by the find in progress.
  mark?: true;
}

export type Row = Span[];

export interface ThreadRows {
  rows: Row[];
  // Where each message's rows start, in message order.
  starts: number[];
  // The messages the find matches, by index, oldest first.
  matches: number[];
}

const segmenter = new Intl.Segmenter();

// What a find looks for, as typed, in any case; nothing while it is blank.
export function findPattern(query: string): RegExp | null {
  if (query.trim() === "") return null;
  return new RegExp(
    query.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    "giu",
  );
}

// The text split around each match, the matches marked. Searched in NFC, as
// the query is, so an accent typed one way finds it sent the other; the two
// forms draw the same.
function marked(raw: string, style: SpanStyle, pattern: RegExp | null): Span[] {
  if (pattern === null) return [{ text: raw, style }];
  const text = raw.normalize("NFC");
  const spans: Span[] = [];
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > at)
      spans.push({ text: text.slice(at, match.index), style });
    spans.push({ text: match[0], style, mark: true });
    at = match.index + match[0].length;
  }
  if (at < text.length || spans.length === 0)
    spans.push({ text: text.slice(at), style });
  return spans;
}

// Word wrap as Ink's own wraps text: words move whole to the next row, the
// spaces a break falls on are dropped, and a word wider than the row is cut
// between graphemes. A line break in the text starts a new row.
export function wrapSpans(spans: Span[], width: number): Row[] {
  const rows: Row[] = [[]];
  let used = 0;
  // Spaces wait for the word after them, so none ends a row.
  const pending = {
    text: "",
    style: "plain" as SpanStyle,
    mark: false,
    width: 0,
  };
  const newRow = (): void => {
    rows.push([]);
    used = 0;
    pending.text = "";
    pending.width = 0;
  };
  const put = (
    text: string,
    style: SpanStyle,
    mark: boolean,
    w: number,
  ): void => {
    const row = rows[rows.length - 1];
    const last = row.at(-1);
    if (
      last !== undefined &&
      last.style === style &&
      (last.mark === true) === mark
    ) {
      last.text += text;
    } else row.push(mark ? { text, style, mark } : { text, style });
    used += w;
  };
  const flush = (): void => {
    if (pending.width > 0)
      put(pending.text, pending.style, pending.mark, pending.width);
    pending.text = "";
    pending.width = 0;
  };
  for (const span of spans) {
    const mark = span.mark === true;
    for (const [index, line] of span.text.split("\n").entries()) {
      if (index > 0) newRow();
      for (const token of line.split(/(\s+)/u)) {
        if (token === "") continue;
        const w = stringWidth(token);
        if (/^\s/u.test(token)) {
          pending.text += token;
          pending.style = span.style;
          pending.mark = mark;
          pending.width += w;
          continue;
        }
        const gap = pending.width;
        if (used + gap + w <= width) {
          flush();
          put(token, span.style, mark, w);
          continue;
        }
        if (w <= width) {
          newRow();
          put(token, span.style, mark, w);
          continue;
        }
        if (used + gap < width) flush();
        else if (used > 0) newRow();
        for (const { segment } of segmenter.segment(token)) {
          const gw = stringWidth(segment);
          if (used > 0 && used + gw > width) newRow();
          put(segment, span.style, mark, gw);
        }
      }
    }
  }
  return rows;
}

function messageSpans(message: MessageView, pattern: RegExp | null): Span[] {
  const time = {
    text: `${formatTime(message.timestampMs)}  `,
    style: "dim",
  } as const;
  // A tab moves the terminal's cursor to a stop no width count can know.
  const body = sanitizeText(messageBody(message)).replaceAll("\t", " ");
  if (message.system) return [time, ...marked(body, "dim", pattern)];
  const status = statusWord(message);
  return [
    time,
    ...marked(
      message.mine ? "you" : sanitize(message.senderName),
      "bold",
      pattern,
    ),
    { text: ": ", style: "plain" },
    ...marked(body, "plain", pattern),
    ...(status === null
      ? []
      : [
          {
            text: ` (${status})`,
            style: status === "failed" ? "failed" : "dim",
          } as Span,
        ]),
  ];
}

export function threadRows(
  messages: MessageView[],
  width: number,
  pattern: RegExp | null = null,
): ThreadRows {
  const rows: Row[] = [];
  const starts: number[] = [];
  const matches: number[] = [];
  for (const [index, message] of messages.entries()) {
    const spans = messageSpans(message, pattern);
    if (spans.some((span) => span.mark === true)) matches.push(index);
    starts.push(rows.length);
    rows.push(...wrapSpans(spans, Math.max(1, width)));
  }
  return { rows, starts, matches };
}
