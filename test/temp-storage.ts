// Points the stores and the keychain at a fresh data directory, with nothing
// left in memory from an earlier test. Call it from a beforeEach.

import { dataPathsFor } from "../src/storage/data-paths";
import { forgetKeychainCache } from "../src/storage/keychain-file";
import { destroyAllPartitions } from "../src/storage/kv-store";
import { configureStorage } from "../src/storage/storage-root";
import { tempDir } from "./temp-dir";

export function useTempStorage(): string {
  const dir = tempDir();
  destroyAllPartitions();
  forgetKeychainCache();
  configureStorage(dataPathsFor(dir));
  return dir;
}
