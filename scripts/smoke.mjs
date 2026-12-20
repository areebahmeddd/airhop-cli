// Runs a built airhop end to end with no Bluetooth and no internet: help and
// version, a daemon start, status, a message into the public room and back,
// a restart that must keep the same identity, then a wipe that must stop the
// daemon and remove the data directory.
//
// node scripts/smoke.mjs                        the bundle, dist/airhop.mjs
// node scripts/smoke.mjs dist/airhop-linux-x64  a single executable

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cliRoot } from "./aliases.mjs";

const target = path.resolve(
  process.argv[2] ?? path.join(cliRoot, "dist", "airhop.mjs"),
);
if (!existsSync(target)) {
  console.error(`smoke: ${target} does not exist; build it first`);
  process.exit(1);
}
const [command, prefix] = target.endsWith(".mjs")
  ? [process.execPath, [target]]
  : [target, []];

const root = mkdtempSync(path.join(tmpdir(), "airhop-smoke-"));
const dataDir = path.join(root, "data");
const socket = path.join(root, "run", "airhop.sock");
// Nothing reaches a relay: the proxy port refuses every connection. The
// system bus is pointed at a socket that does not exist, so no host's BlueZ
// takes part either.
const env = {
  ...process.env,
  AIRHOP_DATA_DIR: dataDir,
  AIRHOP_SOCKET: socket,
  AIRHOP_SOCKS5: "127.0.0.1:1",
  DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${path.join(root, "no-bus")}`,
  NO_COLOR: "1",
};

function fail(message) {
  throw new Error(message);
}

function run(args, { input, expectCode = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...prefix, ...args], { env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`airhop ${args.join(" ")} did not finish in 30 s`));
    }, 30_000);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== expectCode) {
        reject(
          new Error(
            `airhop ${args.join(" ")} exited ${code}, expected ${expectCode}\n${stderr}`,
          ),
        );
      } else {
        resolve({ stdout, stderr });
      }
    });
    child.stdin.end(input ?? "");
  });
}

async function json(args) {
  const { stdout } = await run([...args, "--json"]);
  return JSON.parse(stdout);
}

function startDaemon() {
  const child = spawn(command, [...prefix, "daemon"], { env });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const exited = new Promise((resolve) =>
    child.on("close", (code) => resolve(code)),
  );
  return { child, exited, log: () => stderr };
}

async function waitForDaemon(daemon) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (daemon.child.exitCode !== null)
      fail(`the daemon exited early\n${daemon.log()}`);
    try {
      return await json(["status"]);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  fail(`the daemon did not answer in 30 s\n${daemon.log()}`);
}

async function waitForExit(daemon, expected) {
  const code = await Promise.race([
    daemon.exited,
    new Promise((resolve) => setTimeout(() => resolve("timeout"), 30_000)),
  ]);
  if (code === "timeout") {
    daemon.child.kill("SIGKILL");
    fail(`the daemon did not stop in 30 s\n${daemon.log()}`);
  }
  if (code !== expected)
    fail(`the daemon exited ${code}, expected ${expected}\n${daemon.log()}`);
}

function step(name) {
  console.error(`smoke: ${name}`);
}

let daemon = null;
try {
  step("version and help");
  const { stdout: version } = await run(["--version"]);
  if (!/^airhop-cli \S+ \(Airhop \S+\)/.test(version))
    fail(`odd version line: ${version}`);
  const { stdout: help } = await run(["--help"]);
  if (!help.includes("Examples:")) fail("--help has no examples");
  await run(["status"], { expectCode: 3 });
  await run(["no-such-command"], { expectCode: 2 });

  step("first start");
  daemon = startDaemon();
  const status = await waitForDaemon(daemon);
  if (!/^[0-9a-f]{16}$/.test(status.peerID))
    fail(`odd peer ID: ${status.peerID}`);

  step("send and read");
  await run(["chat", "send", "bluetooth", "smoke", "test"]);
  await run(["chat", "send", "bluetooth"], { input: "from stdin\n" });
  const read = await json(["chat", "read", "bluetooth"]);
  const texts = read.messages.map((message) => message.text);
  for (const text of ["smoke test", "from stdin"]) {
    if (!texts.includes(text))
      fail(`"${text}" is not in the public room: ${texts.join(" | ")}`);
  }
  await run(["chat", "read", "nowhere"], { expectCode: 4 });

  step("restart keeps the identity");
  await run(["daemon", "stop"]);
  await waitForExit(daemon, 0);
  daemon = startDaemon();
  const again = await waitForDaemon(daemon);
  if (again.peerID !== status.peerID)
    fail(`peer ID changed: ${status.peerID} to ${again.peerID}`);
  const kept = await json(["chat", "read", "bluetooth"]);
  if (!kept.messages.some((message) => message.text === "smoke test")) {
    fail("the public room lost its messages across a restart");
  }

  step("wipe");
  const wiped = await json(["wipe", "--yes"]);
  if (wiped.keysDestroyed !== true) fail("the wipe left keys behind");
  await waitForExit(daemon, 0);
  daemon = null;
  if (existsSync(dataDir)) fail(`${dataDir} survived the wipe`);

  step("passed");
} catch (error) {
  console.error(
    `smoke: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
} finally {
  if (daemon !== null && daemon.child.exitCode === null)
    daemon.child.kill("SIGKILL");
  rmSync(root, { recursive: true, force: true });
}
