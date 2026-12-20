import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  acquireProcessLock,
  LockHeldError,
} from "../../src/daemon/process-lock";
import { tempDir } from "../temp-dir";

const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();

function startTime(pid: number): string {
  const stat = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
  return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? "";
}

describe("the data directory lock", () => {
  it("names its owner, and goes on release", () => {
    const file = path.join(tempDir(), "airhop.lock");
    const lock = acquireProcessLock(file);
    expect(readFileSync(file, "utf8").trim()).toBe(
      `${String(process.pid)} ${boot} ${startTime(process.pid)}`,
    );
    lock.release();
    expect(() => readFileSync(file)).toThrow();
  });

  it("refuses while the process that took it still runs", () => {
    const file = path.join(tempDir(), "airhop.lock");
    const parent = process.ppid;
    writeFileSync(file, `${String(parent)} ${boot} ${startTime(parent)}\n`);
    expect(() => acquireProcessLock(file)).toThrow(LockHeldError);
  });

  it("takes over a lock from an earlier boot, or from a process that reused the PID", () => {
    const parent = process.ppid;
    for (const stale of [
      `${String(parent)} another-boot ${startTime(parent)}`,
      `${String(parent)} ${boot} 1`,
      "garbage",
      "",
    ]) {
      const file = path.join(tempDir(), "airhop.lock");
      writeFileSync(file, stale);
      expect(() => {
        acquireProcessLock(file).release();
      }).not.toThrow();
    }
  });

  it("leaves a lock another process has since taken", () => {
    const file = path.join(tempDir(), "airhop.lock");
    const lock = acquireProcessLock(file);
    const other = `${String(process.ppid)} ${boot} ${startTime(process.ppid)}`;
    writeFileSync(file, other);
    lock.release();
    expect(readFileSync(file, "utf8")).toBe(other);
  });
});
