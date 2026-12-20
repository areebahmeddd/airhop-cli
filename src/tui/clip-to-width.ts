// Text cut to a number of terminal columns, measured as the terminal draws it:
// a CJK character or an emoji takes two, a combining mark none.

import stringWidth from "string-width";

const segmenter = new Intl.Segmenter();

export function clipToWidth(text: string, width: number): string {
  if (stringWidth(text) <= width) return text;
  if (width <= 0) return "";
  let out = "";
  let used = 0;
  // Whole graphemes, so an emoji sequence or a flag is never split; one
  // column is kept for the ellipsis.
  for (const { segment } of segmenter.segment(text)) {
    const w = stringWidth(segment);
    if (used + w > width - 1) break;
    out += segment;
    used += w;
  }
  return `${out}…`;
}
