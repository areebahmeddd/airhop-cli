// The parts of react-native Airhop's services touch, for Node.
//
// Platform reports "android". Airhop gates the Android-only BLE events on it
// (scanFailed, powerStateChanged) and the BlueZ adapter keeps the Android
// module's contract: it emits with no listener gate, and UNSUPPORTED from
// startAdvertising means "no peripheral role" while scanning still works. No
// iOS-only path (the capped relay socket, AVAudioSession) applies to Linux.
//
// The process has no screen to leave, so AppState is always "active".

import { EventEmitter } from "node:events";
import { lookupNativeModule } from "./native-registry";

export interface EventSubscription {
  remove(): void;
}
export type EmitterSubscription = EventSubscription;
export type NativeEventSubscription = EventSubscription;

// The marker interface bridge specs extend.
export type TurboModule = object;

type Listener = (...args: never[]) => unknown;

class DeviceEvents {
  private readonly emitter = new EventEmitter();

  constructor() {
    // One listener per subscriber per event is normal here (every store and
    // service that watches the radio), not a leak.
    this.emitter.setMaxListeners(0);
  }

  addListener(eventType: string, listener: Listener): EventSubscription {
    const fn = listener as (...args: unknown[]) => unknown;
    this.emitter.on(eventType, fn);
    return { remove: () => this.emitter.off(eventType, fn) };
  }

  emit(eventType: string, ...args: unknown[]): void {
    this.emitter.emit(eventType, ...args);
  }

  removeAllListeners(eventType?: string): void {
    if (eventType === undefined) this.emitter.removeAllListeners();
    else this.emitter.removeAllListeners(eventType);
  }

  listenerCount(eventType: string): number {
    return this.emitter.listenerCount(eventType);
  }
}

export const DeviceEventEmitter = new DeviceEvents();

interface EmitterModule {
  addListener?: (eventType: string) => void;
  removeListeners?: (count: number) => void;
}

// React Native's NativeEventEmitter tells the module how many listeners it has
// and delivers through the one device emitter; this does the same. The type
// parameter is React Native's event map, which only callers' types read.
export class NativeEventEmitter<_EventMap = Record<string, unknown[]>> {
  private readonly module: EmitterModule | null;

  constructor(nativeModule?: EmitterModule | null) {
    this.module = nativeModule ?? null;
  }

  addListener(eventType: string, listener: Listener): EventSubscription {
    this.module?.addListener?.(eventType);
    const sub = DeviceEventEmitter.addListener(eventType, listener);
    let removed = false;
    return {
      remove: () => {
        if (removed) return;
        removed = true;
        sub.remove();
        this.module?.removeListeners?.(1);
      },
    };
  }

  removeAllListeners(eventType: string): void {
    DeviceEventEmitter.removeAllListeners(eventType);
  }

  listenerCount(eventType: string): number {
    return DeviceEventEmitter.listenerCount(eventType);
  }
}

type PlatformOS = "ios" | "android" | "macos" | "windows" | "web";

export const Platform = {
  OS: "android" as PlatformOS,
  Version: 0,
  isTV: false,
  isTesting: false,
  constants: {
    Brand: "linux",
    Manufacturer: "",
    Model: "",
    Release: "",
    isTesting: false,
  } as Record<string, unknown>,
  select<T>(spec: {
    android?: T;
    native?: T;
    default?: T;
    ios?: T;
  }): T | undefined {
    return spec.android ?? spec.native ?? spec.default;
  },
};

export type AppStateStatus =
  "active" | "background" | "inactive" | "unknown" | "extension";

export const AppState = {
  currentState: "active" as AppStateStatus,
  isAvailable: true,
  addEventListener(
    _type: "change" | "memoryWarning" | "blur" | "focus",
    _listener: (state: AppStateStatus) => void,
  ): EventSubscription {
    return { remove: () => {} };
  },
};

export const TurboModuleRegistry = {
  get<T extends TurboModule>(name: string): T | null {
    return lookupNativeModule(name) as T | null;
  },
  getEnforcing<T extends TurboModule>(name: string): T {
    const module = lookupNativeModule(name);
    if (module === null) {
      throw new Error(`Native module ${name} was not registered before use`);
    }
    return module as T;
  },
};

// Classic modules, read by property. Only the ones a caller registered exist.
export const NativeModules: Record<string, unknown> = new Proxy(
  {},
  {
    get: (_target, name) =>
      typeof name === "string"
        ? (lookupNativeModule(name) ?? undefined)
        : undefined,
  },
);

// A terminal draws left to right whatever it is told, so isRTL stays false and
// the setters do nothing.
export const I18nManager = {
  isRTL: false,
  doLeftAndRightSwapInRTL: true,
  allowRTL(_allow: boolean): void {},
  forceRTL(_force: boolean): void {},
  swapLeftAndRightInRTL(_swap: boolean): void {},
};

// A node has no other app to hand a link to and no share sheet: both refuse,
// which is what Airhop's callers already handle (a wallet hand-off falls back
// to Share, and Share's failure is silent).
export const Linking = {
  async openURL(url: string): Promise<void> {
    throw new Error(`Nothing on this node opens ${url}`);
  },
  async canOpenURL(_url: string): Promise<boolean> {
    return false;
  },
};

export const Share = {
  async share(_content: {
    message?: string;
    url?: string;
    title?: string;
  }): Promise<never> {
    throw new Error("No share sheet on this node");
  },
};
