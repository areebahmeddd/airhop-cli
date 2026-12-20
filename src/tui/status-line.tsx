// The bottom line: Tab's choices while there are several, else the latest
// notice, else a find's keys while one is open, else the latest diagnostic or
// the keys.

import { Box, Text } from "ink";
import type { Notice } from "./chat-screen-model";

interface StatusLineProps {
  // The options Tab completes to, and the one the line shows while cycling.
  choices: { options: string[]; current: number | null } | null;
  notice: Notice | null;
  log: string | null;
  finding: boolean;
  color: boolean;
}

// Each short enough for an 80-column terminal, in the screen's own order (the
// list, the thread, the composer), then help and quit. Enter sends, as in
// every chat.
const KEYS =
  "↑↓ chats · PgUp/PgDn scroll · Ctrl+R find · Tab complete · /help · Ctrl+C quit";
// Ctrl+R again goes further back, as in a shell's history search.
const FIND_KEYS = "Ctrl+R/↑ older · ↓ newer · Enter stay here · Esc go back";

export function StatusLine({
  choices,
  notice,
  log,
  finding,
  color,
}: StatusLineProps) {
  if (choices !== null) {
    return (
      <Box height={1} flexShrink={0} overflow="hidden">
        <Text wrap="truncate-end">
          {choices.options.map((option, i) => (
            <Text
              key={option}
              bold={i === choices.current}
              dimColor={i !== choices.current}
            >
              {i === 0 ? option : `  ${option}`}
            </Text>
          ))}
        </Text>
      </Box>
    );
  }
  if (notice !== null) {
    return (
      <Box height={1} flexShrink={0} overflow="hidden">
        <Text
          color={color && notice.tone === "error" ? "red" : undefined}
          wrap="truncate-end"
        >
          {notice.text}
        </Text>
      </Box>
    );
  }
  return (
    <Box height={1} flexShrink={0} overflow="hidden">
      <Text dimColor wrap="truncate-end">
        {finding ? FIND_KEYS : (log ?? KEYS)}
      </Text>
    </Box>
  );
}
