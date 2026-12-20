// The composer's row while a find is open: what to look for, with the
// terminal's cursor in it, and where the find stands among its matches.

import { Box, Text, useCursor } from "ink";
import stringWidth from "string-width";
import { visibleRange } from "./composer";
import { graphemes, type EditorState } from "./line-editor";

interface FindBarProps {
  editor: EditorState;
  // Where the find stands, once there is something to look for.
  matches: { position: number; total: number } | null;
  width: number;
  // The screen row the bar is drawn on, for the cursor.
  row: number;
  color: boolean;
}

const PROMPT = "find > ";

export function FindBar({ editor, matches, width, row, color }: FindBarProps) {
  const { setCursorPosition } = useCursor();
  const count =
    matches === null
      ? ""
      : matches.total === 0
        ? " No matches"
        : ` ${String(matches.position + 1)} of ${String(matches.total)}`;
  const promptWidth = stringWidth(PROMPT);
  const room = Math.max(1, width - promptWidth - stringWidth(count) - 1);
  const chars = graphemes(editor.text);
  const [start, end] = visibleRange(chars, editor.cursor, room);
  setCursorPosition({
    x: promptWidth + stringWidth(chars.slice(start, editor.cursor).join("")),
    y: row,
  });
  const none = matches?.total === 0;
  return (
    <Box height={1} flexShrink={0} overflow="hidden">
      <Text dimColor>{PROMPT}</Text>
      <Text>{chars.slice(start, end).join("")}</Text>
      <Box flexGrow={1} />
      <Text dimColor={!none} color={color && none ? "red" : undefined}>
        {count}
      </Text>
    </Box>
  );
}
