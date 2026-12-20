// Builds the single executable for the machine it runs on, from the bundle:
// dist/airhop-linux-x64 or dist/airhop-linux-arm64.
//
// It needs Node 26 or newer, for a single executable whose main is an ES
// module, which the bundle has to be (Ink's renderer awaits at the top level).
// The executable carries the Node that built it, so the release builds each
// architecture on a runner of that architecture, which also lets the V8 code
// cache in, since a cache only loads where it was compiled.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cliRoot } from "./aliases.mjs";

const major = Number(process.versions.node.split(".")[0]);
if (major < 26) {
  console.error(
    `sea: Node ${process.versions.node} cannot build an ES module executable; use 26 or newer`,
  );
  process.exit(1);
}
if (process.platform !== "linux" || !["x64", "arm64"].includes(process.arch)) {
  console.error(
    `sea: airhop ships for Linux on x64 and arm64, not ${process.platform}-${process.arch}`,
  );
  process.exit(1);
}

const main = path.join(cliRoot, "dist", "airhop.mjs");
if (!existsSync(main)) {
  console.error("sea: dist/airhop.mjs does not exist; run npm run build first");
  process.exit(1);
}
const output = path.join(cliRoot, "dist", `airhop-linux-${process.arch}`);

const work = mkdtempSync(path.join(tmpdir(), "airhop-sea-"));
// Exits only after the work directory goes, which an exit inside the try
// would skip.
let built;
try {
  const config = path.join(work, "sea-config.json");
  writeFileSync(
    config,
    JSON.stringify({
      main,
      mainFormat: "module",
      output,
      executable: process.execPath,
      disableExperimentalSEAWarning: true,
      useCodeCache: true,
      // NODE_OPTIONS stays the documented way to pass Node a flag, such as a
      // heap cap on a small board.
      execArgvExtension: "env",
    }),
  );
  built = spawnSync(process.execPath, ["--build-sea", config], {
    stdio: "inherit",
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}
if (built?.status !== 0) process.exit(built?.status ?? 1);

const check = spawnSync(output, ["--version"], { encoding: "utf8" });
if (check.status !== 0) {
  console.error(`sea: ${output} does not start\n${check.stderr}`);
  process.exit(1);
}
console.error(`${path.relative(cliRoot, output)}  ${check.stdout.trim()}`);
