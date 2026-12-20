// A file-backed key-value partition with the handle shape Airhop's stores
// expect from MMKV.
//
// MMKV is synchronous and memory-mapped, so a store reads and writes on the
// spot and never awaits. Here every partition lives in memory and is written
// out as one JSON file, atomically, a moment after its first unsaved change.
// The delay folds a burst of writes (a sync reply filling a channel) into one
// file write; flushAllPartitions() runs on every orderly exit so nothing is
// lost.

import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { createLogger, describeError } from "../log";
import { writeFileAtomicSync } from "./atomic-write";
import { storagePaths } from "./storage-root";

type Stored =
  | readonly ["s", string]
  | readonly ["b", boolean]
  | readonly ["n", number]
  | readonly ["x", string];

interface PartitionFile {
  version: 1;
  entries: Record<string, Stored>;
}

const log = createLogger("store");

// A partition such as the chat store is rewritten whole, so on an SD card the
// rate matters: at most one write a second each, and a crash loses at most
// that second.
const FLUSH_DELAY_MS = 1_000;

interface KeyValueListener {
  remove: () => void;
}

export class KeyValuePartition {
  readonly id: string;
  readonly isReadOnly = false;
  private readonly file: string;
  private entries = new Map<string, Stored>();
  private listeners = new Set<(key: string) => void>();
  private flushTimer: NodeJS.Timeout | null = null;
  private encrypted: boolean;

  constructor(id: string, dir: string, encrypted: boolean) {
    this.id = id;
    this.file = path.join(dir, `${fileNameFor(id)}.json`);
    this.encrypted = encrypted;
    this.load();
  }

  get length(): number {
    return this.entries.size;
  }

  get byteSize(): number {
    return Buffer.byteLength(this.serialize(), "utf8");
  }

  get size(): number {
    return this.byteSize;
  }

  // Keys sit in a file of their own (keychain.json), so the partition itself is
  // never encrypted; this reports what the caller asked for, which is all the
  // stores read it for.
  get isEncrypted(): boolean {
    return this.encrypted;
  }

  set(key: string, value: boolean | string | number | ArrayBuffer): void {
    let stored: Stored;
    if (typeof value === "string") stored = ["s", value];
    else if (typeof value === "boolean") stored = ["b", value];
    else if (typeof value === "number") stored = ["n", value];
    else stored = ["x", Buffer.from(value).toString("base64")];
    this.entries.set(key, stored);
    this.changed(key);
  }

  getString(key: string): string | undefined {
    const v = this.entries.get(key);
    return v?.[0] === "s" ? v[1] : undefined;
  }

  getBoolean(key: string): boolean | undefined {
    const v = this.entries.get(key);
    return v?.[0] === "b" ? v[1] : undefined;
  }

  getNumber(key: string): number | undefined {
    const v = this.entries.get(key);
    return v?.[0] === "n" ? v[1] : undefined;
  }

  getBuffer(key: string): ArrayBuffer | undefined {
    const v = this.entries.get(key);
    if (v?.[0] !== "x") return undefined;
    const bytes = Buffer.from(v[1], "base64");
    return bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    );
  }

  contains(key: string): boolean {
    return this.entries.has(key);
  }

  remove(key: string): boolean {
    const had = this.entries.delete(key);
    if (had) this.changed(key);
    return had;
  }

  getAllKeys(): string[] {
    return [...this.entries.keys()];
  }

  clearAll(): void {
    const keys = [...this.entries.keys()];
    this.entries.clear();
    for (const key of keys) this.notify(key);
    this.flush();
  }

  recrypt(key: string | undefined): void {
    this.encrypted = key !== undefined;
  }

  encrypt(_key: string, _type?: "AES-128" | "AES-256"): void {
    this.encrypted = true;
  }

  decrypt(): void {
    this.encrypted = false;
  }

  trim(): void {
    this.flush();
  }

  // One process owns the files, so nothing else can change them underneath.
  checkContentChanged(): void {}

  addOnValueChangedListener(fn: (key: string) => void): KeyValueListener {
    this.listeners.add(fn);
    return { remove: () => this.listeners.delete(fn) };
  }

  importAllFrom(other: KeyValuePartition): number {
    let count = 0;
    for (const key of other.getAllKeys()) {
      const v = other.entries.get(key);
      if (v === undefined) continue;
      this.entries.set(key, v);
      this.notify(key);
      count += 1;
    }
    this.scheduleFlush();
    return count;
  }

  flush(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.entries.size === 0) {
      rmSync(this.file, { force: true });
      return;
    }
    writeFileAtomicSync(this.file, this.serialize(), 0o600);
  }

  // Drops the partition from disk and memory without writing it back.
  destroy(): void {
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.entries.clear();
    rmSync(this.file, { force: true });
  }

  private changed(key: string): void {
    this.notify(key);
    this.scheduleFlush();
  }

  private notify(key: string): void {
    for (const fn of this.listeners) fn(key);
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      try {
        this.flush();
      } catch (error) {
        // A full disk or a data directory removed underneath the node. The
        // change stays in memory and the next one tries again; a timer that
        // threw would take the whole node down instead.
        log.error(`saving ${this.id}: ${describeError(error)}`);
      }
    }, FLUSH_DELAY_MS);
    this.flushTimer.unref();
  }

  private serialize(): string {
    const file: PartitionFile = {
      version: 1,
      entries: Object.fromEntries(this.entries),
    };
    return JSON.stringify(file);
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
    if (!isPartitionFile(parsed)) {
      throw new Error(`Store file ${this.file} is not a store partition`);
    }
    this.entries = new Map(Object.entries(parsed.entries));
  }
}

function isPartitionFile(value: unknown): value is PartitionFile {
  if (typeof value !== "object" || value === null) return false;
  const record = value as { version?: unknown; entries?: unknown };
  if (record.version !== 1) return false;
  if (typeof record.entries !== "object" || record.entries === null) {
    return false;
  }
  return Object.values(record.entries).every(
    (entry) =>
      Array.isArray(entry) &&
      entry.length === 2 &&
      ((entry[0] === "s" && typeof entry[1] === "string") ||
        (entry[0] === "b" && typeof entry[1] === "boolean") ||
        (entry[0] === "n" && typeof entry[1] === "number") ||
        (entry[0] === "x" && typeof entry[1] === "string")),
  );
}

// Partition ids are Airhop's own constants, but one written into a path is
// held to a safe alphabet all the same.
function fileNameFor(id: string): string {
  return id.replace(
    /[^A-Za-z0-9._-]/g,
    (c) => `%${c.charCodeAt(0).toString(16)}`,
  );
}

const partitions = new Map<string, KeyValuePartition>();

export function openPartition(
  id: string,
  encrypted = false,
): KeyValuePartition {
  let partition = partitions.get(id);
  if (partition === undefined) {
    partition = new KeyValuePartition(id, storagePaths().kvDir, encrypted);
    partitions.set(id, partition);
  }
  return partition;
}

export function deletePartition(id: string): boolean {
  const partition = partitions.get(id);
  partitions.delete(id);
  if (partition !== undefined) {
    partition.destroy();
    return true;
  }
  const file = path.join(storagePaths().kvDir, `${fileNameFor(id)}.json`);
  const existed = existsSync(file);
  rmSync(file, { force: true });
  return existed;
}

export function partitionExists(id: string): boolean {
  return (
    partitions.has(id) ||
    existsSync(path.join(storagePaths().kvDir, `${fileNameFor(id)}.json`))
  );
}

// One partition that cannot be written (a full disk) must not keep the rest
// from reaching it.
export function flushAllPartitions(): void {
  for (const partition of partitions.values()) {
    try {
      partition.flush();
    } catch (error) {
      log.error(`saving ${partition.id}: ${describeError(error)}`);
    }
  }
}

// For `airhop wipe`: every partition leaves memory and disk, and no pending
// write can bring one back.
export function destroyAllPartitions(): void {
  for (const partition of partitions.values()) partition.destroy();
  partitions.clear();
}
