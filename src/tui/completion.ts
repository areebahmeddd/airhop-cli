// Tab completion in the composer, as a pure function of the line: the word
// before the cursor completes to a slash command at the start of the line, to
// a name after @, or to a peer after /dm, /hug or /slap. Tab takes the first
// option and cycles on through the rest, as a shell or an IRC client does.

import { SLASH_COMMANDS } from "./chat-screen-model";
import { graphemes, type EditorState } from "./line-editor";

export interface Completion {
  // Where the word being completed starts, in graphemes.
  from: number;
  // The word as typed so far.
  word: string;
  options: string[];
}

function startingWith(names: readonly string[], prefix: string): string[] {
  return names.filter((name) => name.toLowerCase().startsWith(prefix));
}

export function completionsFor(
  editor: EditorState,
  names: readonly string[],
): Completion | null {
  const chars = graphemes(editor.text);
  let from = editor.cursor;
  while (from > 0 && !/\s/u.test(chars[from - 1])) from -= 1;
  const word = chars.slice(from, editor.cursor).join("");
  const before = chars.slice(0, from).join("");
  const typed = word.toLowerCase();
  let options: string[] = [];
  if (before === "" && word.startsWith("/")) {
    options = SLASH_COMMANDS.filter((c) => c.startsWith(typed.slice(1))).map(
      (c) => `/${c}`,
    );
  } else if (word.startsWith("@")) {
    options = startingWith(names, typed.slice(1)).map((name) => `@${name}`);
  } else if (/^\/(dm|msg|hug|slap)\s+$/i.test(before)) {
    options = startingWith(names, typed);
  }
  return options.length === 0 ? null : { from, word, options };
}

// The line with the word replaced by an option, the cursor after it, and a
// space to go on typing unless one is already there.
export function applyCompletion(
  editor: EditorState,
  completion: Completion,
  option: string,
): EditorState {
  const chars = graphemes(editor.text);
  const after = chars.slice(editor.cursor);
  const spaced =
    after.length > 0 && /\s/u.test(after[0]) ? option : `${option} `;
  const head = [...chars.slice(0, completion.from), ...graphemes(spaced)];
  return { text: [...head, ...after].join(""), cursor: head.length };
}
