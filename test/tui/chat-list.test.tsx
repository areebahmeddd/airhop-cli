import { renderToString } from "ink";
import { describe, expect, it } from "vitest";
import { ChatList } from "../../src/tui/chat-list";
import { chat, lines } from "../fixtures";

describe("ChatList", () => {
  it("marks the open chat with a glyph that needs no color, and shows unread counts", () => {
    const out = renderToString(
      <ChatList
        chats={[chat("#bluetooth"), chat("#ops", { unread: 3 })]}
        selected="#bluetooth"
        width={20}
        height={4}
        color={false}
      />,
      { columns: 20 },
    );
    expect(lines(out)[0]).toMatch(/^› #bluetooth/);
    expect(lines(out)[1]).toMatch(/^ {2}#ops +3$/);
  });

  it("marks a verified contact's DM", () => {
    const out = renderToString(
      <ChatList
        chats={[
          chat("dm:ab", {
            kind: "dm",
            label: "alice",
            verified: true,
            unread: 2,
          }),
        ]}
        selected={null}
        width={20}
        height={2}
        color={false}
      />,
      { columns: 20 },
    );
    expect(lines(out)[0]).toMatch(/^ {2}alice ✓ +2$/);
  });

  it("keeps a long or hostile label to one row", () => {
    const out = renderToString(
      <ChatList
        chats={[
          chat("x", {
            label: "a very long channel name\u001b[2J that goes on",
          }),
        ]}
        selected={null}
        width={16}
        height={2}
        color={false}
      />,
      { columns: 16 },
    );
    expect(lines(out)[0]).not.toContain("\u001b[2J");
    expect(lines(out)[0]?.endsWith("…")).toBe(true);
  });
});
