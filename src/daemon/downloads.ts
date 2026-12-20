// Files, photos and voice notes that arrive are copied out of Airhop's cache
// into the downloads folder, under the file name the sender gave them.
//
// A saved file follows Airhop's own rules for received media: it lives as long
// as its message, so a disappearing message, a cleared chat or the per-chat
// trim takes the file with it, and no longer than Airhop's media retention;
// the folder holds at most Airhop's received media quota, the oldest saved
// file going first. Which message saved to which file is remembered, so a
// chat line can say where. Files the person put in the folder themselves are
// never counted or touched: each saved file is known by its inode, change time
// and size as well as its path, so one the person moved away and replaced
// under the same name is theirs, not the node's, even where the filesystem
// gives the new file the old one's inode.

import {
  subscribeInboundMessages,
  subscribeRemovedMessages,
  type ChatMessage,
} from "@store/chat-store";
import { useSettingsStore } from "@store/settings-store";
import { safeFileName } from "@utils/safe-file-name";
import {
  constants,
  copyFileSync,
  existsSync,
  rmSync,
  statSync,
  type BigIntStats,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLogger, errorCode } from "../log";
import { openPartition, type KeyValuePartition } from "../storage/kv-store";
import { storagePaths } from "../storage/storage-root";

const log = createLogger("downloads");

const INDEX_PARTITION = "airhop-cli-downloads";
// Airhop's INCOMING_QUOTA_BYTES, so the folder holds no more than the cache it
// is copied from; a unit test keeps the two equal.
export const SAVED_QUOTA_BYTES = 100 * 1024 * 1024;

function indexKey(channel: string, id: string): string {
  return `${channel}\n${id}`;
}

function partition(): KeyValuePartition {
  return openPartition(INDEX_PARTITION);
}

interface SavedEntry {
  path: string;
  // Device, inode, change time and size when it was written; nothing but the
  // kernel sets the change time.
  identity: string;
}

function identityOf(stats: BigIntStats): string {
  return [stats.dev, stats.ino, stats.ctimeNs, stats.size].join(":");
}

// The file a key saved, while it is still that file; an entry whose file is
// gone or was replaced is dropped. One that cannot be checked just now (its
// folder made unreadable) is neither touched nor forgotten.
function ownedFile(
  index: KeyValuePartition,
  key: string,
): (SavedEntry & { stats: BigIntStats }) | null {
  const raw = index.getString(key);
  if (raw === undefined) return null;
  let entry: SavedEntry;
  let stats: BigIntStats | undefined;
  try {
    entry = JSON.parse(raw) as SavedEntry;
  } catch {
    index.remove(key);
    return null;
  }
  try {
    stats = statSync(entry.path, { bigint: true, throwIfNoEntry: false });
  } catch {
    return null;
  }
  if (stats === undefined || identityOf(stats) !== entry.identity) {
    index.remove(key);
    return null;
  }
  return { ...entry, stats };
}

export function savedPathFor(channel: string, id: string): string | null {
  return ownedFile(partition(), indexKey(channel, id))?.path ?? null;
}

// A leading dot would hide the file from `ls` and most file managers.
export function downloadName(name: string): string {
  return safeFileName(name).replace(/^\.+/, "") || "file";
}

// report.pdf, then report (1).pdf, report (2).pdf.
function freeName(dir: string, name: string): string {
  const extension = path.extname(name);
  const stem = name.slice(0, name.length - extension.length) || "file";
  let candidate = path.join(dir, `${stem}${extension}`);
  for (let n = 1; existsSync(candidate); n += 1) {
    candidate = path.join(dir, `${stem} (${String(n)})${extension}`);
  }
  return candidate;
}

// A file that cannot be checked just now stays indexed, for the retention
// sweep to take once it can.
function deleteSaved(key: string): void {
  const index = partition();
  const saved = ownedFile(index, key);
  if (saved === null) return;
  rmSync(saved.path, { force: true });
  index.remove(key);
}

// Deletes the oldest saved files until `reservingBytes` more fits the quota.
function makeRoom(reservingBytes: number): void {
  const index = partition();
  const saved: { key: string; size: number; writtenAt: number }[] = [];
  for (const key of index.getAllKeys()) {
    const owned = ownedFile(index, key);
    if (owned === null) continue;
    saved.push({
      key,
      size: Number(owned.stats.size),
      writtenAt: Number(owned.stats.mtimeMs),
    });
  }
  let used = saved.reduce((sum, entry) => sum + entry.size, 0);
  saved.sort((a, b) => a.writtenAt - b.writtenAt);
  for (const entry of saved) {
    if (used + reservingBytes <= SAVED_QUOTA_BYTES) return;
    deleteSaved(entry.key);
    used -= entry.size;
  }
}

function save(msg: ChatMessage): void {
  const attachment = msg.attachment;
  if (attachment === undefined || !attachment.uri.startsWith("file://")) return;
  const source = fileURLToPath(attachment.uri);
  // Only the error's code is logged: its text names both paths, and with them
  // the file.
  try {
    makeRoom(statSync(source).size);
    const destination = freeName(
      storagePaths().downloadsDir,
      downloadName(attachment.name ?? path.basename(source)),
    );
    // Never over a file of the same name that appeared since freeName looked.
    copyFileSync(source, destination, constants.COPYFILE_EXCL);
    const entry: SavedEntry = {
      path: destination,
      identity: identityOf(statSync(destination, { bigint: true })),
    };
    partition().set(indexKey(msg.channel, msg.id), JSON.stringify(entry));
  } catch (error) {
    log.warn(`could not save an attachment (${errorCode(error)})`);
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;

// Airhop deletes received media after the days its settings keep it (a week
// by default), and the saved copy goes with Airhop's own.
export function sweepSavedMedia(nowMs: number = Date.now()): void {
  const maxAgeMs = useSettingsStore.getState().mediaRetentionDays * DAY_MS;
  const index = partition();
  for (const key of index.getAllKeys()) {
    try {
      const owned = ownedFile(index, key);
      if (owned !== null && nowMs - Number(owned.stats.mtimeMs) > maxAgeMs)
        deleteSaved(key);
    } catch (error) {
      log.warn(
        `could not delete an expired saved attachment (${errorCode(error)})`,
      );
    }
  }
}

export function startDownloads(): () => void {
  return subscribeInboundMessages(save);
}

// Attached before the start's first sweep of disappearing messages, which
// removes the rows that expired while the node was down, and kept for the life
// of the process, so a saved copy always goes with its message.
let followingRemovals = false;
export function followRemovedMessages(): void {
  if (followingRemovals) return;
  followingRemovals = true;
  subscribeRemovedMessages((removed) => {
    for (const msg of removed) {
      if (msg.attachment === undefined) continue;
      try {
        deleteSaved(indexKey(msg.channel, msg.id));
      } catch (error) {
        log.warn(`could not delete a saved attachment (${errorCode(error)})`);
      }
    }
  });
}
