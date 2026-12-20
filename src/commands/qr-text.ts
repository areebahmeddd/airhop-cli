// A QR code drawn with half-block characters, two rows of modules to a
// character, so a contact code fits an 80-column terminal and a phone camera
// reads it off the screen.
//
// Drawn light-on-dark by default: on a dark terminal the blocks are the light
// modules and the background shows through as the dark ones, which is how a
// scanner expects a code to look. `invert` is for a light terminal.

import { encode } from "uqr";
import type { Output } from "./output";

// Half the four modules the spec asks for, to keep a contact code inside 80
// columns; phone scanners read a two-module border off a screen.
const QUIET_ZONE = 2;

export function qrText(data: string, invert: boolean): string {
  const { data: modules, size } = encode(data, {
    ecc: "L",
    border: QUIET_ZONE,
  });
  // A cell is "lit" when the terminal should draw a block there.
  const lit = (row: number, col: number): boolean => {
    if (row >= size) return !invert;
    const dark = modules[row]?.[col] === true;
    return invert ? dark : !dark;
  };
  const lines: string[] = [];
  for (let row = 0; row < size; row += 2) {
    let line = "";
    for (let col = 0; col < size; col += 1) {
      const top = lit(row, col);
      const bottom = lit(row + 1, col);
      line += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
    }
    lines.push(line);
  }
  return lines.join("\n");
}

// A terminal narrower than the code wraps its rows, and the code no longer
// scans; null when it fits, or when the output is not a terminal.
export function narrowTerminalNote(
  drawn: string,
  columns: number | undefined,
): string | null {
  const width = Array.from(drawn.split("\n")[0] ?? "").length;
  if (columns === undefined || columns >= width) return null;
  return `The QR code needs ${String(width)} columns and this terminal has ${String(columns)}; widen it to scan the code`;
}

export function printQr(output: Output, data: string, invert: boolean): void {
  const drawn = qrText(data, invert);
  output.line(drawn);
  const note = narrowTerminalNote(
    drawn,
    process.stdout.isTTY ? process.stdout.columns : undefined,
  );
  if (note !== null) output.note(note);
}
