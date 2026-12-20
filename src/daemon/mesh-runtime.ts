// Starts and stops Airhop's mesh the way the app does at launch, step for
// step: the app's launch path (app.tsx's identity check, then
// services/mesh-launch.ts) is the model, minus the parts that belong to a
// phone (permission prompts, notifications, the wallet, the widget).
//
// Loaded only by node-host.ts's dynamic import, once storage is configured
// and the radio registered.

import { loadIdentity, type Identity } from "@core/crypto/identity";
import { sweepOrphanedSecrets } from "@core/crypto/keychain";
import { startAttachmentCleanup } from "@services/attachment-cache";
import {
  readLaunchIdentity,
  writeNewIdentity,
} from "@services/launch-identity";
import {
  SWEEP_INTERVAL_MS,
  sweepMediaIfDue,
  sweepMediaNow,
} from "@services/media-retention";
import {
  destroyMeshService,
  getMeshService,
  initMeshService,
} from "@services/mesh-service";
import { startMessageRetention } from "@services/message-retention";
import { panicWipe } from "@services/panic-wipe";
import { applyStartupPresence } from "@services/presence-service";
import { startReachabilityWatch } from "@services/reachability";
import { primeTorRoutingOnStartup } from "@services/tor-routing";
import { beginPanicWipe } from "@services/wipe-marker";
import { flushChatPersistence, settleStaleSendsOnce } from "@store/chat-store";
import { useMeshStateStore } from "@store/mesh-state-store";
import { peerIDToUsername } from "@utils/username";
import { createLogger, describeError } from "../log";
import { checkKeychainFile } from "../storage/keychain-file";
import { flushAllPartitions } from "../storage/kv-store";
import { readNodeLocation } from "../storage/node-location";
import { followRemovedMessages, sweepSavedMedia } from "./downloads";

const log = createLogger("mesh");

// Long enough for the LEAVE to clear the radio before it stops: Airhop's own
// grace between the two is 150 ms.
const LEAVE_SETTLE_MS = 400;

class KeychainUnreadableError extends Error {
  constructor() {
    super("The keychain file did not answer");
    this.name = "KeychainUnreadableError";
  }
}

export interface StartedMesh {
  peerID: string;
  nickname: string;
}

// `keysRemain`: the keychain kept keys of an identity that should be gone.
async function launchIdentity(): Promise<{
  identity: Identity;
  created: boolean;
  keysRemain: boolean;
}> {
  const found = await readLaunchIdentity();
  if (found.kind === "present") {
    return { identity: found.identity, created: false, keysRemain: false };
  }
  if (found.kind === "unreadable") {
    // Airhop reads any failure as "unreadable"; the file's own reason, such as
    // a mode other users can read, says what to do about it.
    checkKeychainFile();
    throw new KeychainUnreadableError();
  }
  if (found.keysRemain)
    log.error("keys from a wiped identity are still in the keychain file");
  // No identity means nothing here owns a secret, so whatever is left is a
  // leftover, as the app's welcome path treats it.
  const leftovers = await sweepOrphanedSecrets();
  if (leftovers) log.warn("the keychain kept secrets a wipe should have taken");
  await writeNewIdentity();
  const identity = await loadIdentity();
  if (identity === null) throw new KeychainUnreadableError();
  return { identity, created: true, keysRemain: found.keysRemain || leftovers };
}

export async function startMesh(): Promise<StartedMesh> {
  // Media past its retention, files of rows that left the chat store, and
  // disappearing messages: each runs before an identity exists, as in the app,
  // since expired data belongs to nobody.
  sweepMediaIfDue();
  sweepSavedMedia();
  // The app sweeps again each time it returns to the foreground, which a node
  // never leaves. Unthrottled, since a timer a little early or a clock nudged
  // back would otherwise skip every other sweep.
  setInterval(() => {
    sweepMediaNow();
    sweepSavedMedia();
  }, SWEEP_INTERVAL_MS).unref();
  startAttachmentCleanup();
  followRemovedMessages();
  startMessageRetention((ids) => getMeshService()?.forgetReadAcks(ids));
  settleStaleSendsOnce();

  const { identity, created, keysRemain } = await launchIdentity();
  if (created) log.info("created a new identity");
  // Status says so until a start finds the keys gone, as the app's banner
  // does.
  if (keysRemain) useMeshStateStore.getState().setWipeIncomplete(true);

  try {
    primeTorRoutingOnStartup();
  } catch (error) {
    // Tor is a preference, never a prerequisite.
    log.debug(`Tor routing not primed: ${describeError(error)}`);
  }

  // The app reads its location permission at launch; a node's is having a
  // position set (storage/node-location.ts).
  useMeshStateStore.getState().setLocationGranted(readNodeLocation() !== null);

  const nickname = peerIDToUsername(identity.peerID);
  const mesh = initMeshService(identity, nickname);
  // A node is always "on screen": it has no battery to save by backing off,
  // and nobody to wake it.
  mesh.setAppForeground(true);
  applyStartupPresence();
  mesh.retryRadios();
  startReachabilityWatch();
  return { peerID: identity.peerID, nickname };
}

// The chat store holds its last writes back for a moment; a crash hands them
// to storage ahead of the handler in main that flushes storage and exits.
process.prependListener("uncaughtException", () => {
  try {
    flushChatPersistence();
  } catch {
    // The flush that follows still saves every other store.
  }
});

// The mesh says goodbye and stops, and every store reaches disk.
export async function stopMesh(): Promise<void> {
  const mesh = getMeshService();
  if (mesh !== null) {
    mesh.stop();
    await new Promise<void>((resolve) => setTimeout(resolve, LEAVE_SETTLE_MS));
  }
  destroyMeshService();
  flushChatPersistence();
}

// Everything a wipe takes that lives in Airhop's stores and keychain. The
// data directory itself goes after, with the process's own state.
export async function wipeMesh(): Promise<{ keysDestroyed: boolean }> {
  // Airhop counts on its wipe marker landing at once, as an MMKV write does;
  // the store holds writes back a moment, so this one goes before the first
  // destructive step.
  beginPanicWipe();
  flushAllPartitions();
  destroyMeshService();
  const result = await panicWipe();
  // Airhop's wipe clears the marker as it ends, but the data directory still
  // holds received files Airhop never knew; the marker stays until the erase
  // that follows has taken them.
  beginPanicWipe();
  flushAllPartitions();
  return result;
}

// A wipe a previous run began and did not end (services/wipe-marker.ts).
export { isPanicWipePending } from "@services/wipe-marker";

// Loaded with this module, so these also wait for storage and the radio.
export { startDownloads } from "./downloads";
export { startEventFeed } from "./event-feed";
export { createHandlers, type HandlerContext } from "./handlers";
