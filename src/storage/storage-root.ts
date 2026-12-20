// The data directory the shims write under, set once per process before any
// Airhop module loads.
//
// Airhop's stores open their partitions at import, so the directory has to be
// known by then; node-host.ts configures it before it imports the mesh.

import { chmodSync, mkdirSync, statSync } from "node:fs";
import type { DataPaths } from "./data-paths";

let current: DataPaths | null = null;

export function configureStorage(paths: DataPaths): void {
  for (const dir of [
    paths.dataDir,
    paths.kvDir,
    paths.cacheDir,
    paths.documentsDir,
    paths.downloadsDir,
  ]) {
    ensurePrivateDir(dir);
  }
  current = paths;
}

export function storagePaths(): DataPaths {
  if (current === null) {
    throw new Error("Storage used before the data directory was configured");
  }
  return current;
}

// Messages, contacts and keys live here, so nobody but the owner may list or
// read it. An existing directory is tightened, never loosened.
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const mode = statSync(dir).mode & 0o777;
  if ((mode & 0o077) !== 0) chmodSync(dir, mode & 0o700);
}
