// Where the node keeps its state and where its control socket lives.
//
// Precedence, highest first: a flag, AIRHOP_DATA_DIR / AIRHOP_SOCKET, the
// directories systemd hands a service (STATE_DIRECTORY, RUNTIME_DIRECTORY),
// then the XDG base directories a login session has. A service therefore needs
// no flag: the unit's StateDirectory= and RuntimeDirectory= are enough.

import { homedir } from "node:os";
import path from "node:path";

export interface DataPaths {
  dataDir: string;
  // One JSON file per store partition, as MMKV keeps one file per id.
  kvDir: string;
  // The keychain (keychain-file.ts).
  keychainFile: string;
  // What Expo calls the cache and document directories. Airhop writes received
  // attachments and its own temporary files into the cache.
  cacheDir: string;
  documentsDir: string;
  // Received files, photos and voice notes, copied out under readable names.
  downloadsDir: string;
  // Held by the process that owns the radio and the stores.
  lockFile: string;
}

interface PathOverrides {
  dataDir?: string;
  socketPath?: string;
}

type Env = Readonly<Record<string, string | undefined>>;

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.length > 0 ? value : undefined;
}

// systemd may list several directories separated by colons; the first is the
// one the unit named first.
function firstOf(value: string | undefined): string | undefined {
  return nonEmpty(value?.split(":")[0]);
}

export function resolveDataDir(
  overrides: PathOverrides = {},
  env: Env = process.env,
): string {
  const explicit =
    nonEmpty(overrides.dataDir) ??
    nonEmpty(env.AIRHOP_DATA_DIR) ??
    firstOf(env.STATE_DIRECTORY);
  if (explicit !== undefined) return path.resolve(explicit);
  const xdg = nonEmpty(env.XDG_DATA_HOME);
  const base =
    xdg !== undefined && path.isAbsolute(xdg)
      ? xdg
      : path.join(homedir(), ".local", "share");
  return path.join(base, "airhop");
}

export function dataPathsFor(dataDir: string): DataPaths {
  return {
    dataDir,
    kvDir: path.join(dataDir, "kv"),
    keychainFile: path.join(dataDir, "keychain.json"),
    cacheDir: path.join(dataDir, "cache"),
    documentsDir: path.join(dataDir, "documents"),
    downloadsDir: path.join(dataDir, "downloads"),
    lockFile: path.join(dataDir, "daemon.lock"),
  };
}

// The system service's socket, which a client also tries when no user daemon
// is listening.
export const SYSTEM_SOCKET = "/run/airhop/airhop.sock";

// Where a daemon started with these settings listens. A user without
// XDG_RUNTIME_DIR (a plain `su`, some SSH setups) gets a socket in the data
// directory, which is private to them as well.
export function resolveSocketPath(
  overrides: PathOverrides = {},
  env: Env = process.env,
): string {
  const explicit =
    nonEmpty(overrides.socketPath) ?? nonEmpty(env.AIRHOP_SOCKET);
  if (explicit !== undefined) return path.resolve(explicit);
  const runtime = firstOf(env.RUNTIME_DIRECTORY);
  if (runtime !== undefined) return path.join(runtime, "airhop.sock");
  const xdg = nonEmpty(env.XDG_RUNTIME_DIR);
  if (xdg !== undefined) return path.join(xdg, "airhop", "airhop.sock");
  return path.join(resolveDataDir(overrides, env), "airhop.sock");
}

// The system service's socket, or one under the runtime directory systemd made
// for a unit: shared with the unit's group rather than private to its user.
export function isSharedSocket(
  socketPath: string,
  env: Env = process.env,
): boolean {
  const runtime = firstOf(env.RUNTIME_DIRECTORY);
  return (
    socketPath === SYSTEM_SOCKET ||
    (runtime !== undefined &&
      socketPath.startsWith(`${path.resolve(runtime)}/`))
  );
}

// Where a client looks, in order: the socket its own settings name, then the
// system service's, unless a socket was named explicitly.
export function clientSocketCandidates(
  overrides: PathOverrides = {},
  env: Env = process.env,
): string[] {
  const own = resolveSocketPath(overrides, env);
  const explicit =
    nonEmpty(overrides.socketPath) ?? nonEmpty(env.AIRHOP_SOCKET);
  if (explicit !== undefined || own === SYSTEM_SOCKET) return [own];
  return [own, SYSTEM_SOCKET];
}
