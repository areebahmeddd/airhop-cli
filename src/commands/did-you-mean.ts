// The hint for a mistyped command, measured as commander measures its own:
// optimal string alignment distance, so swapped letters cost 1 edit. A match
// is within 2 edits (commander allows 3) and shares more than 40 % of the
// longer word, so a short or unrelated word gets no guess.

const MAX_EDITS = 2;
const MIN_SIMILARITY = 0.4;

// "did you mean status?", naming every candidate as close as the closest, or
// null when none is close.
export function didYouMean(
  word: string,
  candidates: readonly string[],
): string | null {
  let best = MAX_EDITS + 1;
  let matches: string[] = [];
  for (const candidate of candidates) {
    const edits = distance(word, candidate);
    const longer = Math.max(word.length, candidate.length);
    if (edits > best || (longer - edits) / longer <= MIN_SIMILARITY) continue;
    if (edits < best) {
      best = edits;
      matches = [];
    }
    matches.push(candidate);
  }
  if (matches.length === 0) return null;
  const listed =
    matches.length === 1
      ? matches[0]
      : `${matches.slice(0, -1).join(", ")} or ${matches[matches.length - 1]}`;
  return `did you mean ${listed}?`;
}

function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) =>
      i === 0 ? j : j === 0 ? i : 0,
    ),
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}
