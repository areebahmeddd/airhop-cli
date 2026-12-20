// expo-clipboard for Node. The daemon has no clipboard of its own, so a write
// is accepted and does nothing, which leaves the panic wipe's clear a no-op.

export interface SetStringOptions {
  android?: { isSensitive?: boolean };
}

export async function setStringAsync(
  _text: string,
  _options?: SetStringOptions,
): Promise<boolean> {
  return true;
}
