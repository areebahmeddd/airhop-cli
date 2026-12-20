// One process per data directory owns the radio and the stores.
//
// Two would each hold the whole store in memory and write it back over the
// other's, and both would answer as the same peer. The lock is a file created
// exclusively, naming its owner by PID, boot and the process's start time. A
// PID alone is not enough: a Pi is usually stopped by pulling the plug, and on
// the next boot the PID in a leftover lock often belongs to some other early
// process. A lock whose owner is not that same process is taken over. The
// service's ProcSubset=pid hides the boot ID, which then reads as empty on
// both sides; a PID with the same start time in ticks still has to match.
//
// The lock is written whole under a name of its own and linked into place, so
// nobody reads a half-written one. A stale lock is taken over by moving it
// aside, which only one process can do to a given file, and judged again once
// moved: one that another process starting at the same moment had just taken
// goes back.

import {
  linkSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { errorCode } from "../log";

export class LockHeldError extends Error {
  constructor(pid: number) {
    super(
      `Another airhop process (PID ${String(pid)}) is using this data directory`,
    );
    this.name = "LockHeldError";
  }
}

interface Owner {
  pid: number;
  boot: string;
  started: string;
}

function readOrNull(file: string): string | null {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
}

// When the process started, in clock ticks since boot: field 22 of its stat
// line, counted after the command name, which may itself hold spaces.
function startTimeOf(pid: number): string | null {
  const stat = readOrNull(`/proc/${String(pid)}/stat`);
  if (stat === null) return null;
  return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
}

function bootID(): string {
  return readOrNull("/proc/sys/kernel/random/boot_id") ?? "";
}

function parseOwner(text: string | null): Owner | null {
  const [pid, boot, started] = (text ?? "").split(" ");
  const parsed = Number(pid);
  if (
    !Number.isInteger(parsed) ||
    parsed <= 0 ||
    boot === undefined ||
    started === undefined
  ) {
    return null;
  }
  return { pid: parsed, boot, started };
}

function isRunning(owner: Owner): boolean {
  return owner.boot === bootID() && startTimeOf(owner.pid) === owner.started;
}

export interface ProcessLock {
  release(): void;
}

export function acquireProcessLock(file: string): ProcessLock {
  const self: Owner = {
    pid: process.pid,
    boot: bootID(),
    started: startTimeOf(process.pid) ?? "",
  };
  const staged = `${file}.${String(self.pid)}`;
  const aside = `${file}.stale.${String(self.pid)}`;
  writeFileSync(staged, `${String(self.pid)} ${self.boot} ${self.started}\n`, {
    mode: 0o600,
  });
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        linkSync(staged, file);
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
        const owner = heldBy(file);
        if (owner !== null) throw new LockHeldError(owner);
        try {
          renameSync(file, aside);
        } catch (moveError) {
          // Another process moved it first.
          if (errorCode(moveError) === "ENOENT") continue;
          throw moveError;
        }
        const moved = heldBy(aside);
        if (moved !== null) {
          try {
            linkSync(aside, file);
          } catch {
            // A third process holds it now, which is just as taken.
          }
          unlinkQuietly(aside);
          throw new LockHeldError(moved);
        }
        unlinkQuietly(aside);
        continue;
      }
      let held = true;
      return {
        release: () => {
          if (!held) return;
          held = false;
          // Gone already when a wipe took the directory.
          if (parseOwner(readOrNull(file))?.pid === process.pid)
            unlinkQuietly(file);
        },
      };
    }
  } finally {
    unlinkQuietly(staged);
  }
  throw new Error("Could not take the data directory lock");
}

// The PID of the running process a lock file names, other than this one.
function heldBy(file: string): number | null {
  const owner = parseOwner(readOrNull(file));
  return owner !== null && owner.pid !== process.pid && isRunning(owner)
    ? owner.pid
    : null;
}

function unlinkQuietly(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    // Already gone.
  }
}
