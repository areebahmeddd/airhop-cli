// The open conversation, newest at the bottom, drawn from rows wrapped ahead
// of time: what does not fit is above the view, and Page Up reaches back by
// rows, half a view at a time, so even a message taller than the pane reads in
// full. A find's matches are underlined, and the one it is on is drawn
// inverse, which both read without color.

import { Box, Text } from "ink";
import type { Span, ThreadRows } from "./thread-rows";

interface ThreadViewProps {
  thread: ThreadRows;
  // How many rows are hidden below the view after scrolling back.
  scrolledBack: number;
  // The rows of the message the find is on.
  current: { from: number; to: number } | null;
  width: number;
  height: number;
  color: boolean;
}

// The row the "newer below" line takes while scrolled back.
function viewRows(height: number, scrolledBack: number): number {
  return Math.max(1, scrolledBack > 0 ? height - 1 : height);
}

// As far back as Page Up goes: the thread's first row at the top of the view.
export function maxScroll(thread: ThreadRows, height: number): number {
  return Math.max(0, thread.rows.length - viewRows(height, 1));
}

// How far back to scroll so a row is in view: as it is when it already is,
// else with the row at the top, its message reading on below it.
export function revealRow(
  scrolledBack: number,
  row: number,
  total: number,
  height: number,
): number {
  const end = total - scrolledBack;
  if (row >= end - viewRows(height, scrolledBack) && row < end)
    return scrolledBack;
  const back = total - row - viewRows(height, 1);
  return Math.max(0, Math.min(back, total - viewRows(height, 1)));
}

function SpanText({
  span,
  current,
  color,
}: {
  span: Span;
  current: boolean;
  color: boolean;
}) {
  const mark = span.mark === true;
  return (
    <Text
      dimColor={span.style === "dim" || span.style === "failed"}
      bold={span.style === "bold"}
      color={color && span.style === "failed" ? "red" : undefined}
      inverse={mark && current}
      underline={mark && !current}
    >
      {span.text}
    </Text>
  );
}

export function ThreadView({
  thread,
  scrolledBack,
  current,
  width,
  height,
  color,
}: ThreadViewProps) {
  const end = thread.rows.length - scrolledBack;
  const start = Math.max(0, end - viewRows(height, scrolledBack));
  // Messages that begin below the view.
  const newer = thread.starts.filter((at) => at >= end).length;
  return (
    <Box
      flexDirection="column"
      justifyContent="flex-end"
      width={width}
      height={height}
      overflow="hidden"
    >
      {thread.rows.slice(start, end).map((row, index) => {
        const at = start + index;
        const onCurrent =
          current !== null && at >= current.from && at < current.to;
        return (
          <Box key={at} flexShrink={0}>
            <Text wrap="truncate-end">
              {/* A blank line in a message still takes its row. */}
              {row.length === 0
                ? " "
                : row.map((span, i) => (
                    <SpanText
                      key={i}
                      span={span}
                      current={onCurrent}
                      color={color}
                    />
                  ))}
            </Text>
          </Box>
        );
      })}
      {scrolledBack > 0 && (
        <Box flexShrink={0}>
          <Text dimColor wrap="truncate-end">
            {newer > 0
              ? `  ${String(newer)} newer below; Page Down`
              : "  More below; Page Down"}
          </Text>
        </Box>
      )}
    </Box>
  );
}
