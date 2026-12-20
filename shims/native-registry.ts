// The native modules this process provides, by the name Airhop's bridge specs
// look them up under.
//
// Airhop resolves its modules at import (`TurboModuleRegistry.getEnforcing
// ("AirhopBLE")` in a spec's default export), so the node registers its radio
// before the first Airhop import. A name nobody registered resolves to null,
// which Airhop reads as "this platform has no such module": Wi-Fi Aware, LAN,
// voice, video, Tor and the app module are all optional there.

const modules = new Map<string, object>();

export function registerNativeModule(name: string, module: object): void {
  modules.set(name, module);
}

export function lookupNativeModule(name: string): object | null {
  return modules.get(name) ?? null;
}
