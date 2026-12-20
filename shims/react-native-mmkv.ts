// react-native-mmkv for Node: each partition id is one JSON file under the
// data directory's kv/ folder (src/storage/kv-store.ts).

import {
  deletePartition,
  openPartition,
  partitionExists,
  type KeyValuePartition,
} from "../src/storage/kv-store";

export type MMKV = KeyValuePartition;

export interface Configuration {
  id: string;
  path?: string;
  encryptionKey?: string;
  encryptionType?: "AES-128" | "AES-256";
  mode?: "single-process" | "multi-process";
  readOnly?: boolean;
  compareBeforeSet?: boolean;
}

export function createMMKV(
  configuration: Configuration = { id: "mmkv.default" },
): MMKV {
  return openPartition(
    configuration.id,
    configuration.encryptionKey !== undefined,
  );
}

export function deleteMMKV(id: string): boolean {
  return deletePartition(id);
}

export function existsMMKV(id: string): boolean {
  return partitionExists(id);
}
