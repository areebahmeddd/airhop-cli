// The composer's line editing, as a pure function of the line and a key, so
// it is tested without a terminal.
//
// Positions count graphemes, what a reader sees as one character, so the
// cursor never lands inside a flag, an emoji sequence or a letter and its
// accent.

export interface EditorState {
  text: string;
  // Graphemes before the cursor.
  cursor: number;
}

export type EditorKey =
  | { kind: "insert"; text: string }
  | { kind: "backspace" }
  | { kind: "delete" }
  | { kind: "left" }
  | { kind: "right" }
  | { kind: "home" }
  | { kind: "end" }
  | { kind: "word-left" }
  | { kind: "word-right" }
  | { kind: "delete-word" }
  | { kind: "clear-before" }
  | { kind: "clear-after" };

export const EMPTY_EDITOR: EditorState = { text: "", cursor: 0 };

const segmenter = new Intl.Segmenter();

export function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), ({ segment }) => segment);
}

// The composer is one line: a paste's line breaks become spaces, and C0
// control characters never reach the message.
function cleanInsert(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\r\n?|\n/g, " ").replace(/[\u0000-\u001f\u007f]/g, "");
}

function wordStartBefore(chars: string[], cursor: number): number {
  let i = cursor;
  while (i > 0 && /\s/.test(chars[i - 1] ?? "")) i -= 1;
  while (i > 0 && !/\s/.test(chars[i - 1] ?? "")) i -= 1;
  return i;
}

function wordEndAfter(chars: string[], cursor: number): number {
  let i = cursor;
  while (i < chars.length && /\s/.test(chars[i] ?? "")) i += 1;
  while (i < chars.length && !/\s/.test(chars[i] ?? "")) i += 1;
  return i;
}

export function editLine(
  state: EditorState,
  key: EditorKey,
  fits: (text: string) => boolean = () => true,
): EditorState {
  const chars = graphemes(state.text);
  const cursor = Math.min(state.cursor, chars.length);
  const join = (next: string[], at: number): EditorState => ({
    text: next.join(""),
    cursor: at,
  });
  switch (key.kind) {
    case "insert": {
      const added = graphemes(cleanInsert(key.text));
      if (added.length === 0) return state;
      // Past the limit, only as much of the insert as fits goes in, as the
      // app's composer stops taking characters at its budget. A longer insert
      // never fits where a shorter one does not, so a binary search finds the
      // most that fits, which a large paste needs.
      const build = (n: number): string[] => [
        ...chars.slice(0, cursor),
        ...added.slice(0, n),
        ...chars.slice(cursor),
      ];
      let low = 0;
      let high = added.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (fits(build(mid).join(""))) low = mid;
        else high = mid - 1;
      }
      if (low === 0) return state;
      // An accent or a joiner can merge with the grapheme before it, so the
      // cursor is counted on the line as it now reads.
      const before = [...chars.slice(0, cursor), ...added.slice(0, low)].join(
        "",
      );
      return { text: build(low).join(""), cursor: graphemes(before).length };
    }
    case "backspace":
      if (cursor === 0) return state;
      return join(
        [...chars.slice(0, cursor - 1), ...chars.slice(cursor)],
        cursor - 1,
      );
    case "delete":
      if (cursor >= chars.length) return state;
      return join(
        [...chars.slice(0, cursor), ...chars.slice(cursor + 1)],
        cursor,
      );
    case "left":
      return { text: state.text, cursor: Math.max(0, cursor - 1) };
    case "right":
      return { text: state.text, cursor: Math.min(chars.length, cursor + 1) };
    case "home":
      return { text: state.text, cursor: 0 };
    case "end":
      return { text: state.text, cursor: chars.length };
    case "word-left":
      return { text: state.text, cursor: wordStartBefore(chars, cursor) };
    case "word-right":
      return { text: state.text, cursor: wordEndAfter(chars, cursor) };
    case "delete-word": {
      const start = wordStartBefore(chars, cursor);
      return join([...chars.slice(0, start), ...chars.slice(cursor)], start);
    }
    case "clear-before":
      return join(chars.slice(cursor), 0);
    case "clear-after":
      return join(chars.slice(0, cursor), cursor);
  }
}

// What the app's composer counts against a chat's limit.
export function measure(text: string, unit: "bytes" | "characters"): number {
  return unit === "bytes"
    ? Buffer.byteLength(text, "utf8")
    : Array.from(text).length;
}
