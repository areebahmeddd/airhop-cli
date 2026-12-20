// Whole-file replacement that a crash cannot leave half written.
//
// The bytes go to a temporary file beside the target, are flushed to disk, and
// then renamed over it, which POSIX makes atomic within one file system. The
// directory is flushed too, or a power cut after the rename can still bring
// back the old name on ext4 and on the SD cards a Raspberry Pi boots from.

import {
  closeSync,
  fsyncSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import path from "node:path";

export function writeFileAtomicSync(
  file: string,
  data: string | Uint8Array,
  mode: number,
): void {
  const dir = path.dirname(file);
  const suffix = Buffer.from(
    crypto.getRandomValues(new Uint8Array(6)),
  ).toString("hex");
  const temp = path.join(dir, `.${path.basename(file)}.${suffix}.tmp`);
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  let fd: number | null = openSync(temp, "wx", mode);
  try {
    let offset = 0;
    while (offset < bytes.length) {
      offset += writeSync(fd, bytes, offset, bytes.length - offset);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(temp, file);
  } catch (error) {
    if (fd !== null) closeSync(fd);
    rmSync(temp, { force: true });
    throw error;
  }
  syncDirectory(dir);
}

function syncDirectory(dir: string): void {
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
