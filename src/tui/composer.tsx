// The line being typed, with the terminal's own cursor in it, a faint
// completion hint after it and, where the chat has one, how much of its limit
// is used. The prompt names the chat and its kind, so who will read a line is
// in view as it is written.

import { Box, Text, useCursor } from "ink";
import stringWidth from "string-width";
import type { ChatView } from "../api/protocol";
import { kindWord, sanitize, VERIFIED_MARK } from "../commands/output";
import { clipToWidth } from "./clip-to-width";
import { graphemes, measure, type EditorState } from "./line-editor";

interface ComposerProps {
  editor: EditorState;
  // The rest of the first Tab completion, shown when the cursor is at the end.
  hint: string;
  chat: ChatView | null;
  width: number;
  // The screen row the composer is drawn on, for the cursor.
  row: number;
  color: boolean;
}

const PROMPT_LABEL_COLUMNS = 20;
// The kind gives way first on a narrow terminal, so the line keeps this much
// room.
const MIN_TYPING_COLUMNS = 24;

// Green is end-to-end encrypted, as in the app; the rooms anyone in range or
// on their relays can read stay plain.
function encrypted(kind: ChatView["kind"]): boolean {
  return kind === "private" || kind === "dm" || kind === "group";
}

// The slice of the line to draw so the cursor stays in view: all of it when
// it fits, else the part ending at the cursor.
export function visibleRange(
  chars: string[],
  cursor: number,
  room: number,
): [number, number] {
  const widthOf = (c: string | undefined): number =>
    c === undefined ? 0 : stringWidth(c);
  let start = 0;
  if (stringWidth(chars.slice(0, cursor).join("")) >= room) {
    start = cursor;
    let used = 0;
    while (start > 0 && used + widthOf(chars[start - 1]) <= room - 1) {
      used += widthOf(chars[start - 1]);
      start -= 1;
    }
  }
  let end = start;
  let used = 0;
  while (end < chars.length && used + widthOf(chars[end]) <= room) {
    used += widthOf(chars[end]);
    end += 1;
  }
  return [start, end];
}

export function Composer({
  editor,
  hint,
  chat,
  width,
  row,
  color,
}: ComposerProps) {
  const { setCursorPosition } = useCursor();
  const limit = chat?.composeLimit ?? null;
  // A command is not a message, and has no limit to count against.
  const count =
    limit === null || editor.text.length === 0 || editor.text.startsWith("/")
      ? ""
      : ` ${String(measure(editor.text, limit.unit))}/${String(limit.max)}`;
  const label =
    chat === null
      ? ""
      : `${clipToWidth(sanitize(chat.label), PROMPT_LABEL_COLUMNS)} `;
  const mark = chat?.verified === true ? `${VERIFIED_MARK} ` : "";
  const withKind = chat === null ? "" : `${kindWord(chat)} `;
  const kind =
    width - stringWidth(`${label}${mark}${withKind}> ${count}`) >=
    MIN_TYPING_COLUMNS
      ? withKind
      : "";
  const sealed = color && chat !== null && encrypted(chat.kind);
  const promptWidth = stringWidth(`${label}${mark}${kind}> `);
  const room = Math.max(1, width - promptWidth - stringWidth(count) - 1);
  const chars = graphemes(editor.text);
  const [start, end] = visibleRange(chars, editor.cursor, room);
  const shown = chars.slice(start, end).join("");
  const hintRoom = end === chars.length ? room - stringWidth(shown) : 0;
  // The real cursor rather than a drawn one: it shows with color off, and an
  // input method composes at it.
  setCursorPosition({
    x: promptWidth + stringWidth(chars.slice(start, editor.cursor).join("")),
    y: row,
  });
  return (
    <Box height={1} flexShrink={0} overflow="hidden">
      <Text dimColor>{label}</Text>
      {mark !== "" && <Text color={color ? "blue" : undefined}>{mark}</Text>}
      {kind !== "" && (
        <Text dimColor={!sealed} color={sealed ? "green" : undefined}>
          {kind}
        </Text>
      )}
      <Text dimColor>{"> "}</Text>
      <Text>{shown}</Text>
      {hint !== "" && hintRoom > 0 && (
        <Text dimColor>{clipToWidth(hint, hintRoom)}</Text>
      )}
      <Box flexGrow={1} />
      <Text dimColor>{count}</Text>
    </Box>
  );
}
