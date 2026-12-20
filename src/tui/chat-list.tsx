// The left column: every conversation, the open one marked, scrolled to keep
// it in view.

import { Box, Text } from "ink";
import type { ChatView } from "../api/protocol";
import { sanitize, VERIFIED_MARK } from "../commands/output";
import { clipToWidth } from "./clip-to-width";

interface ChatListProps {
  chats: ChatView[];
  selected: string | null;
  width: number;
  height: number;
  color: boolean;
}

export function ChatList({
  chats,
  selected,
  width,
  height,
  color,
}: ChatListProps) {
  const index = Math.max(
    0,
    chats.findIndex((chat) => chat.id === selected),
  );
  const first = Math.min(
    Math.max(0, index - Math.floor(height / 2)),
    Math.max(0, chats.length - height),
  );
  const visible = chats.slice(first, first + height);
  return (
    <Box
      flexDirection="column"
      width={width}
      height={height}
      flexShrink={0}
      overflow="hidden"
    >
      {visible.map((chat) => {
        const unread = chat.unread > 0 ? ` ${String(chat.unread)}` : "";
        const isSelected = chat.id === selected;
        // The marker, not only the highlight, says which is open, so it
        // survives a terminal with no color or inverse.
        const marker = isSelected ? "› " : "  ";
        const mark = chat.verified ? ` ${VERIFIED_MARK}` : "";
        const label = clipToWidth(
          sanitize(chat.label),
          width - 2 - mark.length - unread.length,
        );
        return (
          <Box key={chat.id} height={1} flexShrink={0}>
            <Text bold={isSelected}>{marker}</Text>
            <Text inverse={isSelected} bold={chat.unread > 0}>
              {label}
            </Text>
            {mark !== "" && (
              <Text color={color ? "blue" : undefined}>{mark}</Text>
            )}
            <Box flexGrow={1} />
            <Text bold>{unread}</Text>
          </Box>
        );
      })}
    </Box>
  );
}
