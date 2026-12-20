// The full-screen chat: header, chat list, thread, composer and status line,
// laid out to the terminal's size and redrawn when it changes. Until the node
// first answers, the whole screen is the welcome alone.

import { Box, useInput, usePaste, useWindowSize, type Key } from "ink";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { sanitize } from "../commands/output";
import { ChatList } from "./chat-list";
import type { ChatScreenModel } from "./chat-screen-model";
import { applyCompletion, completionsFor, type Completion } from "./completion";
import { Composer } from "./composer";
import { FindBar } from "./find-bar";
import { HeaderBar } from "./header-bar";
import {
  editLine,
  EMPTY_EDITOR,
  graphemes,
  measure,
  type EditorKey,
  type EditorState,
} from "./line-editor";
import { StatusLine } from "./status-line";
import { findPattern, threadRows } from "./thread-rows";
import { maxScroll, revealRow, ThreadView } from "./thread-view";
import { Welcome } from "./welcome";

// A Tab completion in progress: the line it started from, and which option
// the line now shows.
interface Cycle {
  base: EditorState;
  completion: Completion;
  index: number;
  shown: EditorState;
}

// A find in the open chat, which takes the composer's row while it is open:
// what it looks for, the match it is on (none yet means the newest), and how
// far back the thread was scrolled when it opened, for Esc to return to.
interface Find {
  query: EditorState;
  current: string | null;
  origin: number;
}

interface ChatScreenProps {
  model: ChatScreenModel;
  color: boolean;
  onQuit: () => void;
}

// Below this the two columns stop making sense, and the list goes.
const MIN_COLUMNS_FOR_LIST = 60;
const LIST_WIDTH = 24;
// Header, the rules above and below the body, composer and status line.
const CHROME_ROWS = 5;

// Scrolled back, the view keeps its place as rows arrive below, but never
// past the thread's first row (it keeps only the newest messages).
export function anchoredScroll(
  scrolledBack: number,
  added: number,
  max: number,
): number {
  return scrolledBack > 0 ? Math.min(scrolledBack + added, max) : 0;
}

// An edit that changes what the find looks for starts it again from the
// newest match; moving the cursor keeps its place.
function typed(find: Find, query: EditorState): Find {
  return {
    ...find,
    query,
    current: query.text === find.query.text ? find.current : null,
  };
}

function editorKey(input: string, key: Key): EditorKey | null {
  if (key.backspace)
    return key.meta ? { kind: "delete-word" } : { kind: "backspace" };
  if (key.delete) return { kind: "delete" };
  if (key.leftArrow)
    return key.ctrl || key.meta ? { kind: "word-left" } : { kind: "left" };
  if (key.rightArrow)
    return key.ctrl || key.meta ? { kind: "word-right" } : { kind: "right" };
  if (key.home) return { kind: "home" };
  if (key.end) return { kind: "end" };
  if (key.ctrl) {
    switch (input) {
      case "a":
        return { kind: "home" };
      case "e":
        return { kind: "end" };
      case "b":
        return { kind: "left" };
      case "f":
        return { kind: "right" };
      case "w":
        return { kind: "delete-word" };
      case "u":
        return { kind: "clear-before" };
      case "k":
        return { kind: "clear-after" };
      case "d":
        return { kind: "delete" };
      default:
        return null;
    }
  }
  if (key.meta) {
    if (input === "b") return { kind: "word-left" };
    if (input === "f") return { kind: "word-right" };
    return null;
  }
  if (key.escape || key.tab || key.return || key.upArrow || key.downArrow)
    return null;
  if (key.pageUp || key.pageDown) return null;
  return input.length > 0 ? { kind: "insert", text: input } : null;
}

export function ChatScreen({ model, color, onQuit }: ChatScreenProps) {
  const state = useSyncExternalStore(model.subscribe, model.getState);
  const { columns, rows } = useWindowSize();
  const [editor, setEditor] = useState<EditorState>(EMPTY_EDITOR);
  const [scrolledBack, setScrolledBack] = useState(0);
  const [sending, setSending] = useState(false);
  const [cycle, setCycle] = useState<Cycle | null>(null);
  const [find, setFind] = useState<Find | null>(null);
  // Another chat, however it was reached, opens at its newest message with no
  // find or Tab cycle carried over; reset while rendering, as React advises
  // for state that follows a changing value.
  const [shown, setShown] = useState(state.selected);
  if (shown !== state.selected) {
    setShown(state.selected);
    setScrolledBack(0);
    setFind(null);
    setCycle(null);
  }

  const chat = state.chats.find((c) => c.id === state.selected) ?? null;
  const limit = chat?.composeLimit ?? null;
  const showList = columns >= MIN_COLUMNS_FOR_LIST;
  const listWidth = showList ? LIST_WIDTH : 0;
  const bodyHeight = Math.max(1, rows - CHROME_ROWS);
  // The list's right border and a column of space beside it.
  const threadWidth = Math.max(1, columns - (showList ? listWidth + 2 : 0));
  const page = Math.max(1, Math.floor(bodyHeight / 2));
  const query = find?.query.text ?? null;
  const pattern = useMemo(
    () => (query === null ? null : findPattern(query)),
    [query],
  );
  // Wrapped once per change to the thread, the width or what a find looks
  // for, not per keystroke in the composer.
  const thread = useMemo(
    () => threadRows(state.messages, threadWidth, pattern),
    [state.messages, threadWidth, pattern],
  );
  const furthest = maxScroll(thread, bodyHeight);
  const matchIDs = thread.matches.map((at) => state.messages[at].id);
  const pinned =
    find === null || find.current === null
      ? -1
      : matchIDs.indexOf(find.current);
  const position = pinned >= 0 ? pinned : matchIDs.length - 1;
  const currentAt = position >= 0 ? thread.matches[position] : null;
  const currentID = currentAt === null ? null : state.messages[currentAt].id;
  const currentRows =
    currentAt === null
      ? null
      : {
          from: thread.starts[currentAt],
          to: thread.starts[currentAt + 1] ?? thread.rows.length,
        };
  // Why the thread pane is empty, when it is; a thread still loading is not.
  const empty =
    state.selected === null
      ? "No chats yet"
      : state.loaded && state.messages.length === 0
        ? "No messages here yet"
        : null;
  // Until the node first answers there is nothing to list, read or send.
  const starting = state.connection === "connecting";
  // A command may run past the chat's limit; a message may not.
  const fits = (text: string): boolean =>
    limit === null ||
    text.startsWith("/") ||
    measure(text, limit.unit) <= limit.max;

  // Who Tab completes to: the open chat's senders, most recent first, and the
  // people with a DM. A room shows a sender as `nick#last4`, but a mention, as
  // in the app, is the bare nickname. A name with a space in it cannot be one
  // word.
  const names = useMemo(() => {
    const seen = new Set<string>();
    for (const m of state.messages.toReversed()) {
      if (!m.mine && !m.system)
        seen.add(sanitize(m.senderName).replace(/#[0-9a-f]{4}$/u, ""));
    }
    for (const c of state.chats)
      if (c.kind === "dm") seen.add(sanitize(c.label));
    return [...seen].filter((name) => name.length > 0 && !/\s/u.test(name));
  }, [state.messages, state.chats]);
  // Any edit since the last Tab ends the cycle.
  const cycling = cycle !== null && cycle.shown === editor ? cycle : null;
  const completion = cycling?.completion ?? completionsFor(editor, names);
  // The first option's rest, drawn faintly after the cursor at the line's end.
  const atEnd = editor.cursor === graphemes(editor.text).length;
  const hint =
    cycling === null && completion !== null && atEnd
      ? graphemes(completion.options[0])
          .slice(graphemes(completion.word).length)
          .join("")
      : "";
  const choices =
    completion !== null && completion.options.length > 1
      ? { options: completion.options, current: cycling?.index ?? null }
      : null;

  const choose = (
    base: EditorState,
    found: Completion,
    index: number,
  ): void => {
    const next = applyCompletion(base, found, found.options[index]);
    if (!fits(next.text)) return;
    setEditor(next);
    setCycle({ base, completion: found, index, shown: next });
  };

  // A find that moves, starts on the newest match or is redrawn at a new size
  // brings its first marked row into view, and holds that match while
  // messages arrive.
  useEffect(() => {
    if (currentRows === null || currentID === null) return;
    setFind((f) =>
      f === null || f.current === currentID ? f : { ...f, current: currentID },
    );
    let row = currentRows.from;
    while (
      row < currentRows.to - 1 &&
      !thread.rows[row].some((span) => span.mark === true)
    )
      row += 1;
    setScrolledBack((n) => revealRow(n, row, thread.rows.length, bodyHeight));
  }, [query, currentID, threadWidth, bodyHeight]);

  const lastSeen = useRef<string | null>(null);
  const lastID = state.messages.at(-1)?.id ?? null;
  useEffect(() => {
    const previous = lastSeen.current;
    lastSeen.current = lastID;
    if (previous === null || previous === lastID) return;
    const at = state.messages.findIndex((m) => m.id === previous);
    if (at >= 0) {
      const added =
        thread.rows.length - (thread.starts[at + 1] ?? thread.rows.length);
      setScrolledBack((n) => anchoredScroll(n, added, furthest));
      setFind(
        (f) => f && { ...f, origin: anchoredScroll(f.origin, added, furthest) },
      );
    }
  }, [lastID, state.messages, thread, furthest]);

  const scroll = (key: Key): boolean => {
    if (key.pageUp) setScrolledBack((n) => Math.min(furthest, n + page));
    // From where the view is drawn, which a resize or a shorter thread may
    // have pulled in from where it was left.
    else if (key.pageDown)
      setScrolledBack((n) => Math.max(0, Math.min(n, furthest) - page));
    else return false;
    return true;
  };

  // Older is up the thread, as the find starts from the newest; both ends
  // wrap around, as Tab's choices do.
  const step = (delta: number): void => {
    const total = matchIDs.length;
    if (total === 0) return;
    const next = matchIDs[(position + delta + total) % total];
    setFind((f) => f && { ...f, current: next });
  };

  const findKey = (input: string, key: Key): void => {
    if (key.escape) {
      setScrolledBack(Math.min(find?.origin ?? 0, furthest));
      setFind(null);
    } else if (key.return) {
      setFind(null);
    } else if (key.upArrow || (key.ctrl && (input === "r" || input === "p"))) {
      step(-1);
    } else if (key.downArrow || (key.ctrl && input === "n")) {
      step(1);
    } else if (!scroll(key)) {
      const edit = editorKey(input, key);
      if (edit !== null) setFind((f) => f && typed(f, editLine(f.query, edit)));
    }
  };

  // A paste arrives whole, line breaks and all; the composer is one line.
  usePaste((text) => {
    if (starting) return;
    const edit = { kind: "insert", text } as const;
    if (find !== null) setFind((f) => f && typed(f, editLine(f.query, edit)));
    else setEditor((current) => editLine(current, edit, fits));
  });

  useInput((input, key) => {
    if (key.ctrl && input === "c") {
      onQuit();
      return;
    }
    if (starting) return;
    if (find !== null) {
      findKey(input, key);
      return;
    }
    // A notice left over would hide the find's keys.
    if (key.ctrl && input === "r") {
      if (chat === null) return;
      model.setNotice(null);
      setFind({
        query: EMPTY_EDITOR,
        current: null,
        origin: Math.min(scrolledBack, furthest),
      });
      return;
    }
    if (key.escape) {
      model.setNotice(null);
      return;
    }
    if (key.upArrow || (key.ctrl && input === "p")) {
      void model.selectRelative(-1);
      return;
    }
    if (key.downArrow || (key.ctrl && input === "n")) {
      void model.selectRelative(1);
      return;
    }
    if (key.tab) {
      const step = key.shift ? -1 : 1;
      if (cycling !== null) {
        const count = cycling.completion.options.length;
        choose(
          cycling.base,
          cycling.completion,
          (cycling.index + step + count) % count,
        );
      } else if (completion !== null) {
        choose(
          editor,
          completion,
          key.shift ? completion.options.length - 1 : 0,
        );
      }
      return;
    }
    // At the line's end, Right takes the hint, as in fish.
    if (
      key.rightArrow &&
      !key.ctrl &&
      !key.meta &&
      hint !== "" &&
      completion !== null
    ) {
      choose(editor, completion, 0);
      return;
    }
    if (scroll(key)) return;
    if (key.return) {
      if (sending) return;
      const line = editor.text;
      setSending(true);
      void model.submit(line).then((clear) => {
        setSending(false);
        if (!clear) return;
        // Whatever was typed while the send was out stays.
        setEditor((current) =>
          current.text.startsWith(line)
            ? {
                text: current.text.slice(line.length),
                cursor: Math.max(0, current.cursor - graphemes(line).length),
              }
            : current,
        );
        setScrolledBack(0);
      });
      return;
    }
    const edit = editorKey(input, key);
    if (edit === null) return;
    setEditor((current) => editLine(current, edit, fits));
  });

  if (starting)
    return (
      <Welcome caption="Joining the mesh…" width={columns} height={rows} />
    );

  return (
    <Box flexDirection="column" width={columns} height={rows}>
      <HeaderBar
        status={state.status}
        connection={state.connection}
        color={color}
      />
      <Box
        height={bodyHeight + 2}
        flexShrink={0}
        borderStyle="single"
        borderDimColor
        borderLeft={false}
        borderRight={false}
      >
        {showList && (
          <Box
            width={listWidth + 1}
            flexShrink={0}
            borderStyle="single"
            borderDimColor
            borderTop={false}
            borderBottom={false}
            borderLeft={false}
          >
            <ChatList
              chats={state.chats}
              selected={state.selected}
              width={listWidth}
              height={bodyHeight}
              color={color}
            />
          </Box>
        )}
        <Box marginLeft={showList ? 1 : 0}>
          {empty === null ? (
            <ThreadView
              thread={thread}
              scrolledBack={Math.min(scrolledBack, furthest)}
              current={currentRows}
              width={threadWidth}
              height={bodyHeight}
              color={color}
            />
          ) : (
            <Welcome caption={empty} width={threadWidth} height={bodyHeight} />
          )}
        </Box>
      </Box>
      {find === null ? (
        <Composer
          editor={editor}
          hint={hint}
          chat={chat}
          width={columns}
          row={bodyHeight + 3}
          color={color}
        />
      ) : (
        <FindBar
          editor={find.query}
          matches={
            pattern === null ? null : { position, total: matchIDs.length }
          }
          width={columns}
          row={bodyHeight + 3}
          color={color}
        />
      )}
      <StatusLine
        choices={find === null ? choices : null}
        notice={state.notice}
        log={state.log}
        finding={find !== null}
        color={color}
      />
    </Box>
  );
}
