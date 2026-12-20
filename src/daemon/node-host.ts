// Brings a node up in this process: storage, the lock, the radio, the relay
// socket, then Airhop's mesh.
//
// Order is the point. Airhop's modules open their store partitions and look
// up their native modules as they load, so they load last, through a dynamic
// import, once everything they reach for exists.

import { existsSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import path from "node:path";
import { DeviceEventEmitter } from "react-native";
import { registerNativeModule } from "../../shims/native-registry";
import { createLogger, describeError, errorCode } from "../log";
import { BluezBleModule } from "../radio/bluez-ble-module";
import { DbusConnection } from "../radio/dbus-connection";
import { dataPathsFor, type DataPaths } from "../storage/data-paths";
import { forgetKeychainCache } from "../storage/keychain-file";
import { destroyAllPartitions, flushAllPartitions } from "../storage/kv-store";
import { configureStorage } from "../storage/storage-root";
import type * as MeshRuntimeModule from "./mesh-runtime";
import { acquireProcessLock } from "./process-lock";
import { installRelaySocket } from "./relay-socket";
import type { Socks5Endpoint } from "./socks5-address";

const log = createLogger("node");

export type MeshRuntime = typeof MeshRuntimeModule;

export interface NodeOptions {
  dataDir: string;
  adapter: string | null;
  socks5: Socks5Endpoint | null;
}

export interface RunningNode {
  paths: DataPaths;
  radio: BluezBleModule;
  runtime: MeshRuntime;
  peerID: string;
  nickname: string;
  // Says goodbye to the mesh and writes every store to disk.
  stop(): Promise<void>;
  // Airhop's panic wipe, then the whole data directory. The node is gone
  // afterwards; nothing is written back.
  wipe(): Promise<{ keysDestroyed: boolean }>;
}

// Airhop and its libraries write to the console in a few places. stdout
// carries a command's data and the chat screen owns the terminal, so console
// output becomes diagnostics instead.
function captureConsole(): void {
  const consoleLog = createLogger("console");
  const line = (args: unknown[]): string =>
    args
      .map((arg) => (arg instanceof Error ? arg.message : String(arg)))
      .join(" ");
  console.log = (...args: unknown[]) => consoleLog.debug(line(args));
  console.info = (...args: unknown[]) => consoleLog.debug(line(args));
  console.debug = (...args: unknown[]) => consoleLog.debug(line(args));
  console.warn = (...args: unknown[]) => consoleLog.debug(line(args));
  console.error = (...args: unknown[]) => consoleLog.warn(line(args));
}

// Everything Airhop's modules reach for as they load. The radio opens no bus
// until the mesh first asks it something.
function prepare(options: NodeOptions): {
  paths: DataPaths;
  lock: ReturnType<typeof acquireProcessLock>;
  radio: BluezBleModule;
} {
  const paths = dataPathsFor(options.dataDir);
  configureStorage(paths);
  const lock = acquireProcessLock(paths.lockFile);
  captureConsole();
  const radio = new BluezBleModule({
    adapterName: options.adapter,
    openBus: (onError) => DbusConnection.system(onError),
    emit: (event, body) => DeviceEventEmitter.emit(event, body),
    log: createLogger("radio"),
  });
  registerNativeModule("AirhopBLE", radio);
  installRelaySocket(options.socks5);
  return { paths, lock, radio };
}

// A bluetoothd that is alive but not answering holds each of the radio's
// goodbye calls to its 25 s deadline. A stop or a wipe waits this long for
// them, then goes on: a wipe is meant to be quick, and systemd kills a stop
// that runs past its own timeout before the stores are written.
const RADIO_DISPOSE_MS = 5_000;

function disposeRadio(radio: BluezBleModule): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, RADIO_DISPOSE_MS);
    timer.unref();
    void radio
      .dispose()
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        resolve();
      });
  });
}

// Errors from removing a directory this process may not remove, such as a
// systemd StateDirectory whose parent is read-only to the service; the
// emptied directory then stays.
const KEPT_DIR_CODES = new Set(["EACCES", "EPERM", "EROFS", "EBUSY"]);

// Airhop's panic wipe, then the directory. A panic wipe that fails partway
// (the app carries on past one too) still ends with the directory gone, and
// the key file going with it is what destroys the keys.
async function wipeAndErase(
  runtime: MeshRuntime,
  paths: DataPaths,
): Promise<{ keysDestroyed: boolean }> {
  try {
    await runtime.wipeMesh();
  } catch (error) {
    log.error(`Airhop's wipe failed partway: ${describeError(error)}`);
  }
  eraseDataDir(paths);
  return { keysDestroyed: !existsSync(paths.keychainFile) };
}

function eraseDataDir(paths: DataPaths): void {
  forgetKeychainCache();
  const { dataDir, kvDir } = paths;
  // Everything inside goes first, so a directory that has to stay stays empty,
  // and the stores last of all: the wipe marker is among them, so a crash
  // partway leaves it for the next start to finish the job. An entry that will
  // not go is logged and passed, so one stuck folder does not keep the rest,
  // the key file included.
  const entries = existsSync(dataDir)
    ? readdirSync(dataDir).map((e) => path.join(dataDir, e))
    : [];
  for (const entry of [...entries.filter((e) => e !== kvDir), kvDir]) {
    if (entry === kvDir) destroyAllPartitions();
    try {
      rmSync(entry, { recursive: true, force: true });
    } catch (error) {
      log.error(
        `the wipe could not erase part of the data directory (${errorCode(error)})`,
      );
    }
  }
  if (!existsSync(dataDir)) return;
  try {
    rmdirSync(dataDir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (code !== "ENOTEMPTY" && !KEPT_DIR_CODES.has(code)) throw error;
  }
}

// A start that found a wipe the last run began and did not end. The wipe is
// finished as `airhop wipe` would have, data directory and all, and the node
// goes no further: a wiped node must not come straight back as a new identity,
// as it would under systemd's restart after a crash mid-wipe.
export class WipeFinishedError extends Error {
  constructor(readonly keysDestroyed: boolean) {
    super(
      keysDestroyed
        ? "Finished a wipe the last run did not complete; start again for a new node"
        : "Finished a wipe the last run did not complete, but the key file would not delete",
    );
    this.name = "WipeFinishedError";
  }
}

export async function startNode(options: NodeOptions): Promise<RunningNode> {
  const { paths, lock, radio } = prepare(options);

  let runtime: MeshRuntime;
  let started: Awaited<ReturnType<MeshRuntime["startMesh"]>>;
  try {
    runtime = await import("./mesh-runtime");
    if (runtime.isPanicWipePending()) {
      log.warn("finishing a wipe the last run did not complete");
      await disposeRadio(radio);
      throw new WipeFinishedError(
        (await wipeAndErase(runtime, paths)).keysDestroyed,
      );
    }
    started = await runtime.startMesh();
  } catch (error) {
    await disposeRadio(radio);
    flushAllPartitions();
    lock.release();
    throw error;
  }
  log.info(`running as ${started.nickname} (${started.peerID})`);

  let ending: Promise<void> | null = null;
  let wiped: Promise<{ keysDestroyed: boolean }> | null = null;
  return {
    paths,
    radio,
    runtime,
    peerID: started.peerID,
    nickname: started.nickname,
    stop: () => {
      ending ??= (async () => {
        try {
          await runtime.stopMesh();
        } catch (error) {
          log.warn(`stopping the mesh: ${describeError(error)}`);
        }
        // Before the radio's slow goodbyes, which a second Ctrl+C may cut short.
        flushAllPartitions();
        await disposeRadio(radio);
        flushAllPartitions();
        lock.release();
      })();
      return ending;
    },
    wipe: () => {
      wiped ??= (async () => {
        ending = Promise.resolve();
        try {
          // Side by side: the radio's goodbyes can take seconds, and the wipe
          // waits for nothing slow.
          const disposing = disposeRadio(radio);
          const result = await wipeAndErase(runtime, paths);
          await disposing;
          log.info(
            result.keysDestroyed
              ? "wiped"
              : "wiped, but the key file would not delete",
          );
          return result;
        } finally {
          lock.release();
        }
      })();
      return wiped;
    },
  };
}

// The wipe with no node running: Airhop's panic wipe over the stores and
// keychain as they lie on disk, without starting the mesh or the radio, then
// the data directory.
export async function wipeOffline(
  options: NodeOptions,
): Promise<{ keysDestroyed: boolean }> {
  const { paths, lock, radio } = prepare(options);
  try {
    await disposeRadio(radio);
    let runtime: MeshRuntime;
    try {
      runtime = await import("./mesh-runtime");
    } catch (error) {
      // A store file that will not load (a card corrupted by a power cut)
      // keeps the node from starting; it must not keep the wipe from running.
      log.error(
        `Airhop's stores would not load (${describeError(error)}); erasing without them`,
      );
      eraseDataDir(paths);
      return { keysDestroyed: !existsSync(paths.keychainFile) };
    }
    return await wipeAndErase(runtime, paths);
  } finally {
    lock.release();
  }
}
