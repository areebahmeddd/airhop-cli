import { renderToString } from "ink";
import { describe, expect, it } from "vitest";
import { Composer } from "../../src/tui/composer";
import { chat, lines } from "../fixtures";

describe("Composer", () => {
  it("shows the chat, the line and the limit used", () => {
    const out = renderToString(
      <Composer
        editor={{ text: "hello", cursor: 5 }}
        hint=""
        chat={chat("#bluetooth", {
          composeLimit: { unit: "characters", max: 2000 },
        })}
        width={60}
        row={10}
        color={false}
      />,
      { columns: 60 },
    );
    expect(out).toMatch(/^#bluetooth public > hello +5\/2000$/);
  });

  it("counts nothing for a command", () => {
    const out = renderToString(
      <Composer
        editor={{ text: "/help", cursor: 5 }}
        hint=""
        chat={chat("#bluetooth", {
          composeLimit: { unit: "characters", max: 2000 },
        })}
        width={60}
        row={10}
        color={false}
      />,
      { columns: 60 },
    );
    expect(out).toBe("#bluetooth public > /help");
  });

  it("marks a verified contact beside their name", () => {
    const out = renderToString(
      <Composer
        editor={{ text: "", cursor: 0 }}
        hint=""
        chat={chat("dm:ab", { kind: "dm", label: "alice", verified: true })}
        width={60}
        row={10}
        color={false}
      />,
      { columns: 60 },
    );
    expect(out).toBe("alice ✓ direct >");
  });

  it("scrolls a line longer than the terminal to keep the cursor in view", () => {
    const text = `${"a".repeat(100)}END`;
    const out = renderToString(
      <Composer
        editor={{ text, cursor: text.length }}
        hint=""
        chat={null}
        width={30}
        row={0}
        color={false}
      />,
      { columns: 30 },
    );
    expect(out).toContain("END");
    expect(lines(out)).toHaveLength(1);
  });

  it("draws the completion hint after the line, cut to the room left", () => {
    const draw = (width: number): string =>
      renderToString(
        <Composer
          editor={{ text: "@al", cursor: 3 }}
          hint="exandria"
          chat={null}
          width={width}
          row={0}
          color={false}
        />,
        { columns: width },
      );
    expect(draw(30)).toBe("> @alexandria");
    expect(draw(10)).toBe("> @alexa…");
  });

  it("names the chat's kind, and lets it go first when the terminal is narrow", () => {
    const draw = (width: number): string =>
      renderToString(
        <Composer
          editor={{ text: "", cursor: 0 }}
          hint=""
          chat={chat("dm:0011223344556677", { kind: "dm", label: "maya" })}
          width={width}
          row={0}
          color={false}
        />,
        { columns: width },
      );
    expect(draw(60)).toBe("maya direct >");
    expect(draw(30)).toBe("maya >");
  });
});
