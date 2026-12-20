// What `channel join` and the chat screen's /join were given: a geohash for
// a location channel, or an invite link or #name for any other.

// A geohash, with or without the # its chat label carries. The alphabet has no
// a, i, l or o, so most words (bluetooth among them) can never be one; a word
// that can (#test) is the cell, as its label reads, and a public room of that
// name is joined by its link.
const GEOHASH = /^#?[0-9b-hjkmnp-z]{2,12}$/i;

export type JoinTarget = { geohash: string } | { link: string };

export function joinTarget(text: string): JoinTarget {
  const trimmed = text.trim();
  if (GEOHASH.test(trimmed))
    return { geohash: trimmed.replace(/^#/, "").toLowerCase() };
  return { link: trimmed };
}
