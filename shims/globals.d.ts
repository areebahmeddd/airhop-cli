// React Native's build-time flag. The bundle defines it as false (a release
// build), and the test setup sets the same on globalThis.
declare const __DEV__: boolean;

// Stamped in by the bundler from package.json and the Airhop checkout.
declare const AIRHOP_CLI_VERSION: string;
declare const AIRHOP_VERSION: string;

// Airhop's font table names its icons with a type from the icon package, which
// the CLI never installs: nothing draws an icon here, and the import is
// type-only, so the bundle never asks for it.
declare module "@react-native-vector-icons/feather/static" {
  export type FeatherIconName = string;
}

// Airhop's Blossom download uses React Native's XMLHttpRequest, which Node
// lacks. Only the app's chat screen starts one and the panic wipe only aborts
// those running, so the CLI needs the type alone.
declare class XMLHttpRequest {
  responseType: "arraybuffer";
  timeout: number;
  readonly status: number;
  readonly response: unknown;
  onprogress: ((event: { loaded: number; total: number }) => void) | null;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  ontimeout: (() => void) | null;
  onabort: (() => void) | null;
  open(method: string, url: string): void;
  send(): void;
  abort(): void;
}
