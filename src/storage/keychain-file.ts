// The keychain: every secret Airhop's registry names, in one file with mode
// 0600 that only the owning user (the `airhop` system user, for the service)
// can read.
//
// A Raspberry Pi has no desktop keyring and no secure element, so the file mode
// is the node's only guard on a key at rest. Reads come from memory; every
// change is written through at once, atomically, because a secret that exists
// only in memory dies with the process, and mail sealed to a prekey that was
// handed out but never saved can never be opened.

import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { writeFileAtomicSync } from "./atomic-write";
import { storagePaths } from "./storage-root";

let cache: Map<string, string> | null = null;

function load(): Map<string, string> {
  if (cache !== null) return cache;
  const file = storagePaths().keychainFile;
  if (!existsSync(file)) {
    cache = new Map();
    return cache;
  }
  const mode = statSync(file).mode & 0o777;
  if ((mode & 0o077) !== 0) {
    throw new Error(
      `${file} is readable by other users (mode ${mode.toString(8)}); run chmod 600 on it`,
    );
  }
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !Object.values(parsed).every((v) => typeof v === "string")
  ) {
    throw new Error(`${file} is not a keychain file`);
  }
  cache = new Map(Object.entries(parsed as Record<string, string>));
  return cache;
}

function save(items: Map<string, string>): void {
  const file = storagePaths().keychainFile;
  if (items.size === 0) {
    rmSync(file, { force: true });
    return;
  }
  writeFileAtomicSync(file, JSON.stringify(Object.fromEntries(items)), 0o600);
}

// Reads the file now, so a fault in it (a mode others can read, a file that
// is not a keychain) reaches the person in its own words.
export function checkKeychainFile(): void {
  load();
}

export function readKeychainItem(key: string): string | null {
  return load().get(key) ?? null;
}

export function writeKeychainItem(key: string, value: string): void {
  const items = new Map(load());
  items.set(key, value);
  save(items);
  cache = items;
}

export function deleteKeychainItem(key: string): void {
  const items = load();
  if (!items.has(key)) return;
  const next = new Map(items);
  next.delete(key);
  save(next);
  cache = next;
}

// The in-memory copy, forgotten without touching the file. The wipe removes
// the file itself, and a test starts from a clean process state.
export function forgetKeychainCache(): void {
  cache = null;
}
