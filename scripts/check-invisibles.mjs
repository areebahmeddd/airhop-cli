// Rejects invisible characters in this repository's text files.
//
// A literal control byte where an escape was meant (a character class written
// with the raw bytes instead of `\u0000-\u001f`) makes a regex match nothing,
// so the check it guards accepts everything, and makes git treat the file as
// binary, so no diff of it is readable. Bidirectional overrides and
// zero-width characters (Trojan Source, CVE-2021-42574) let source read one
// way to a reviewer and run another. Escape sequences are unaffected; only the
// literal character is refused.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { cliRoot } from "./aliases.mjs";

const TEXT_FILE =
  /\.(ts|tsx|js|mjs|cjs|mts|json|md|ya?ml|sh|service|sysusers)$|(^|\/)debian\//;

// Top-level folders not authored here: dependencies, build output, and the
// Airhop submodule, which checks itself.
const SKIPPED = new Set(["node_modules", "airhop", "dist", "coverage", ".git"]);

// Numeric, because this file is subject to its own rule. Tab, newline and
// carriage return are the only invisibles a text file needs.
const FORBIDDEN = [
  {
    name: "control character",
    ranges: [[0x00, 0x08], [0x0b, 0x0c], [0x0e, 0x1f], [0x7f]],
  },
  {
    name: "bidirectional override",
    ranges: [
      [0x202a, 0x202e],
      [0x2066, 0x2069],
    ],
  },
  {
    name: "zero-width character",
    ranges: [[0x200b, 0x200f], [0x2060], [0xfeff]],
  },
];

function forbiddenName(codePoint) {
  for (const { name, ranges } of FORBIDDEN) {
    for (const [low, high = low] of ranges) {
      if (codePoint >= low && codePoint <= high) return name;
    }
  }
  return null;
}

function textFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (dir === cliRoot && SKIPPED.has(entry.name)) return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return textFiles(full);
    const relative = path.relative(cliRoot, full).replaceAll("\\", "/");
    return entry.isFile() && TEXT_FILE.test(relative) ? [relative] : [];
  });
}

const files = textFiles(cliRoot);

let found = 0;
for (const file of files) {
  let text;
  try {
    text = readFileSync(path.join(cliRoot, file), "utf8");
  } catch {
    continue;
  }
  text.split(/\r?\n/).forEach((line, index) => {
    for (let column = 0; column < line.length; column += 1) {
      const name = forbiddenName(line.charCodeAt(column));
      if (name === null) continue;
      found += 1;
      const hex = line
        .charCodeAt(column)
        .toString(16)
        .toUpperCase()
        .padStart(4, "0");
      console.error(
        `${file}:${index + 1}:${column + 1}: ${name} U+${hex}; write the escape instead`,
      );
    }
  });
}

if (found > 0) process.exit(1);
console.error(`No invisible characters in ${files.length} files`);
