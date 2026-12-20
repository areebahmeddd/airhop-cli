import type * as Ink from "ink";
import { render, renderToString } from "ink";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { anchoredScroll, ChatScreen } from "../../src/tui/chat-screen";
import type {
  ChatScreenModel,
  ScreenState,
} from "../../src/tui/chat-screen-model";
import { chat, lines, msg, status } from "../fixtures";

// The screen sizes itself from the terminal, which renderToString does not set.
vi.mock("ink", async (importOriginal) => ({
  ...(await importOriginal<typeof Ink>()),
  useWindowSize: () => ({ columns: 80, rows: 12 }),
}));

describe("ChatScreen", () => {
  it("fills the terminal, with the body ruled off and the list beside the thread", () => {
    const state: ScreenState = {
      connection: "connected",
      status: status(),
      chats: [chat("#bluetooth"), chat("#ops")],
      selected: "#bluetooth",
      messages: [msg("hello")],
      loaded: true,
      notice: null,
      log: null,
      ended: null,
    };
    const model = {
      subscribe: () => () => undefined,
      getState: () => state,
    } as unknown as ChatScreenModel;
    const out = lines(
      renderToString(
        <ChatScreen model={model} color={false} onQuit={() => undefined} />,
        {
          columns: 80,
        },
      ),
    );
    const rule = out.findIndex((line) => line.startsWith("─"));
    expect(rule).toBe(1);
    expect(out[rule]).toBe("─".repeat(80));
    expect(out[rule + 1]).toMatch(/^› #bluetooth +│/);
    const bottom = out.findIndex((line, i) => i > rule && line.startsWith("─"));
    expect(out[bottom]).toBe("─".repeat(80));
    expect(out.length - bottom - 1).toBe(2);
    expect(out).toHaveLength(12);
  });
});

describe("ChatScreen's empty thread", () => {
  const draw = (patch: Partial<ScreenState>): string => {
    const state: ScreenState = {
      connection: "connected",
      status: status(),
      chats: [chat("#bluetooth")],
      selected: "#bluetooth",
      messages: [],
      loaded: true,
      notice: null,
      log: null,
      ended: null,
      ...patch,
    };
    const model = {
      subscribe: () => () => undefined,
      getState: () => state,
    } as unknown as ChatScreenModel;
    return renderToString(
      <ChatScreen model={model} color={false} onQuit={() => undefined} />,
      {
        columns: 80,
      },
    );
  };

  it("is the welcome alone until the node first answers", () => {
    const out = draw({
      connection: "connecting",
      status: null,
      chats: [],
      selected: null,
    });
    expect(out).toContain("Joining the mesh…");
    expect(out).not.toContain("─");
    expect(out).not.toContain(">");
    expect(out).not.toContain("Ctrl+C");
  });

  it("says why it is empty", () => {
    expect(draw({})).toContain("No messages here yet");
    expect(draw({ chats: [], selected: null })).toContain("No chats yet");
  });

  it("shows nothing while a chat's thread is still loading", () => {
    expect(draw({ loaded: false })).not.toContain("No messages here yet");
  });
});

describe("anchoredScroll", () => {
  it("keeps a scrolled-back view in place, but never past the thread's first row", () => {
    expect(anchoredScroll(0, 5, 200)).toBe(0);
    expect(anchoredScroll(10, 5, 200)).toBe(15);
    expect(anchoredScroll(190, 50, 199)).toBe(199);
  });
});

describe("ChatScreen's find", () => {
  // A terminal to type into, and the screen as last drawn.
  const setNotice = vi.fn();
  const open = (messages: ScreenState["messages"]) => {
    const state: ScreenState = {
      connection: "connected",
      status: status(),
      chats: [chat("#bluetooth")],
      selected: "#bluetooth",
      messages,
      loaded: true,
      notice: null,
      log: null,
      ended: null,
    };
    const model = {
      subscribe: () => () => undefined,
      getState: () => state,
      setNotice,
    } as unknown as ChatScreenModel;
    let frame = "";
    const stdout = Object.assign(new EventEmitter(), {
      columns: 80,
      rows: 12,
      isTTY: true,
      write: (data: string) => {
        frame = data;
        return true;
      },
    });
    const stdin = Object.assign(new PassThrough(), {
      isTTY: true,
      setRawMode: () => undefined,
      ref: () => undefined,
      unref: () => undefined,
    });
    const app = render(
      <ChatScreen model={model} color={false} onQuit={() => undefined} />,
      {
        stdout: stdout as never,
        stdin,
        debug: true,
        exitOnCtrlC: false,
        patchConsole: false,
      },
    );
    const press = async (keys: string): Promise<string[]> => {
      stdin.write(keys);
      await new Promise((resolve) => setTimeout(resolve, 60));
      return lines(stripVTControlCharacters(frame));
    };
    return { press, unmount: () => app.unmount() };
  };
  const thread = Array.from({ length: 20 }, (_, i) =>
    msg(`m${String(i + 1)}`, {
      text:
        { 3: "north gate", 10: "gate B", 18: "the gate" }[i + 1] ??
        `note ${String(i + 1)}`,
    }),
  );
  const ESC = "\u001b";

  it("finds from the newest match, steps older and around, and Esc goes back", async () => {
    const screen = open(thread);
    await screen.press("hi");
    let out = await screen.press("\u0012");
    expect(setNotice).toHaveBeenCalledWith(null);
    expect(out.at(-2)).toBe("find >");
    expect(out.at(-1)).toMatch(/^Ctrl\+R\/↑ older/);
    out = await screen.press("gate");
    expect(out.at(-2)).toMatch(/3 of 3$/);
    out = await screen.press(`${ESC}[A`);
    expect(out.at(-2)).toMatch(/2 of 3$/);
    expect(out.join("\n")).toContain("alice: gate B");
    expect(out.join("\n")).toContain("newer below");
    await screen.press("\u0012");
    out = await screen.press("\u0012");
    expect(out.at(-2)).toMatch(/3 of 3$/);
    out = await screen.press(ESC);
    expect(out.at(-2)).toMatch(/#bluetooth public > hi +2\/1200$/);
    expect(out.join("\n")).toContain("note 20");
    expect(out.join("\n")).not.toContain("newer below");
    screen.unmount();
  });

  it("stays at the match on Enter, and says when nothing matches", async () => {
    const screen = open(thread);
    await screen.press("\u0012");
    await screen.press("gate");
    await screen.press(`${ESC}[A`);
    let out = await screen.press("\r");
    expect(out.join("\n")).toContain("alice: gate B");
    expect(out.join("\n")).toContain("newer below");
    expect(out.at(-1)).toMatch(/^↑↓ chats/);
    await screen.press("\u0012");
    out = await screen.press("zzz");
    expect(out.at(-2)).toMatch(/No matches$/);
    screen.unmount();
  });
});
