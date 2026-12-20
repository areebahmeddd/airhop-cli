import { describe, expect, it } from "vitest";
import {
  lookupNativeModule,
  registerNativeModule,
} from "../../shims/native-registry";
import {
  DeviceEventEmitter,
  NativeEventEmitter,
  NativeModules,
  Platform,
  TurboModuleRegistry,
} from "../../shims/react-native";

describe("react-native", () => {
  it("is Android to Airhop, so its Android-only radio events are listened for", () => {
    expect(Platform.OS).toBe("android");
    expect(Platform.select({ android: 1, ios: 2 })).toBe(1);
  });

  it("delivers device events and removes a subscription", () => {
    const got: unknown[] = [];
    const sub = DeviceEventEmitter.addListener("e", (body: never) =>
      got.push(body),
    );
    DeviceEventEmitter.emit("e", 1);
    sub.remove();
    DeviceEventEmitter.emit("e", 2);
    expect(got).toEqual([1]);
  });

  it("counts a native emitter's listeners on its module, as React Native does", () => {
    let count = 0;
    const emitter = new NativeEventEmitter({
      addListener: () => (count += 1),
      removeListeners: (n: number) => (count -= n),
    });
    const sub = emitter.addListener("x", () => {});
    expect(count).toBe(1);
    sub.remove();
    sub.remove();
    expect(count).toBe(0);
  });

  it("resolves a native module only once it is registered", () => {
    expect(TurboModuleRegistry.get("AirhopTest")).toBeNull();
    expect(() => TurboModuleRegistry.getEnforcing("AirhopTest")).toThrow(
      /not registered/,
    );
    const module = { ping: () => "pong" };
    registerNativeModule("AirhopTest", module);
    expect(lookupNativeModule("AirhopTest")).toBe(module);
    expect(TurboModuleRegistry.getEnforcing("AirhopTest")).toBe(module);
    expect(NativeModules.AirhopTest).toBe(module);
    expect(NativeModules.Missing).toBeUndefined();
  });
});
