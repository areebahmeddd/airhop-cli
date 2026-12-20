// The screen while the node starts, and the thread pane with nothing to show:
// the wordmark, this CLI's version, and a line on why it is empty. Where the
// wordmark does not fit the bare name stands in, and last the line alone.

import { Box, Text } from "ink";
import { WORDMARK } from "./wordmark";

interface WelcomeProps {
  caption: string;
  width: number;
  height: number;
}

// Every row is its own child of one centered column (a nested column throws
// Ink's centering off by a row), so the wordmark's rows are padded to one
// width to stay aligned with each other.
const WORDMARK_WIDTH = Math.max(...WORDMARK.map((line) => line.length));
const WORDMARK_ROWS = WORDMARK.map((line) => line.padEnd(WORDMARK_WIDTH));
// Under the name: the version, a blank row and the caption.
const BELOW = 3;

export function Welcome({ caption, width, height }: WelcomeProps) {
  const full = width >= WORDMARK_WIDTH && height >= WORDMARK.length + BELOW;
  const compact = !full && height >= 1 + BELOW;
  const mark = full || compact;
  return (
    <Box
      flexDirection="column"
      alignItems="center"
      justifyContent="center"
      width={width}
      height={height}
      overflow="hidden"
    >
      {full &&
        WORDMARK_ROWS.map((line, row) => <Text key={String(row)}>{line}</Text>)}
      {compact && <Text bold>airhop</Text>}
      {mark && (
        <Text dimColor wrap="truncate-end">
          {`airhop-cli ${AIRHOP_CLI_VERSION}`}
        </Text>
      )}
      {mark && <Text> </Text>}
      <Text dimColor wrap="truncate-end">
        {caption}
      </Text>
    </Box>
  );
}
