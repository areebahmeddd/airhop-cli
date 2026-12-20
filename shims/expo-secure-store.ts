// expo-secure-store for Node, over the keychain file
// (src/storage/keychain-file.ts).
//
// The iOS accessibility classes have no meaning here, but Airhop's keychain.ts
// reads one at module load, so they exist with the real module's values.

import {
  deleteKeychainItem,
  readKeychainItem,
  writeKeychainItem,
} from "../src/storage/keychain-file";

export type KeychainAccessibilityConstant = number;

export const AFTER_FIRST_UNLOCK: KeychainAccessibilityConstant = 0;
export const AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: KeychainAccessibilityConstant = 1;
export const ALWAYS: KeychainAccessibilityConstant = 2;
export const WHEN_PASSCODE_SET_THIS_DEVICE_ONLY: KeychainAccessibilityConstant = 3;
export const ALWAYS_THIS_DEVICE_ONLY: KeychainAccessibilityConstant = 4;
export const WHEN_UNLOCKED: KeychainAccessibilityConstant = 5;
export const WHEN_UNLOCKED_THIS_DEVICE_ONLY: KeychainAccessibilityConstant = 6;

export interface SecureStoreOptions {
  keychainService?: string;
  requireAuthentication?: boolean;
  authenticationPrompt?: string;
  keychainAccessible?: KeychainAccessibilityConstant;
  accessGroup?: string;
}

export async function getItemAsync(
  key: string,
  _options?: SecureStoreOptions,
): Promise<string | null> {
  return readKeychainItem(key);
}

export async function setItemAsync(
  key: string,
  value: string,
  _options?: SecureStoreOptions,
): Promise<void> {
  writeKeychainItem(key, value);
}

export async function deleteItemAsync(
  key: string,
  _options?: SecureStoreOptions,
): Promise<void> {
  deleteKeychainItem(key);
}

export function getItem(
  key: string,
  _options?: SecureStoreOptions,
): string | null {
  return readKeychainItem(key);
}

export function setItem(
  key: string,
  value: string,
  _options?: SecureStoreOptions,
): void {
  writeKeychainItem(key, value);
}

export async function isAvailableAsync(): Promise<boolean> {
  return true;
}
