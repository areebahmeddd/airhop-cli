// A local copy of BlueZ's object tree, kept current from its signals.
//
// Seeded once from GetManagedObjects, then patched by InterfacesAdded,
// InterfacesRemoved and PropertiesChanged, so every question the radio asks
// (which adapter, which devices advertise the service, which characteristic
// belongs to a device) is a lookup rather than a bus round trip.

import {
  variantBoolean,
  variantString,
  type InterfaceMap,
  type ManagedObjects,
  type Properties,
  type SignalMessage,
} from "./dbus-connection";

export const ADAPTER_IFACE = "org.bluez.Adapter1";
export const DEVICE_IFACE = "org.bluez.Device1";
export const CHARACTERISTIC_IFACE = "org.bluez.GattCharacteristic1";
export const GATT_MANAGER_IFACE = "org.bluez.GattManager1";
export const ADVERTISING_MANAGER_IFACE = "org.bluez.LEAdvertisingManager1";

export type ObjectChange =
  | { kind: "added"; path: string; interfaces: string[] }
  | { kind: "removed"; path: string; interfaces: string[] }
  | { kind: "changed"; path: string; iface: string; changed: Properties };

export class BluezObjects {
  private readonly objects = new Map<string, InterfaceMap>();

  reset(objects: ManagedObjects): void {
    this.objects.clear();
    for (const [path, interfaces] of Object.entries(objects)) {
      this.objects.set(path, { ...interfaces });
    }
  }

  clear(): void {
    this.objects.clear();
  }

  // Applies one org.bluez signal; null for a signal that changes nothing here.
  apply(signal: SignalMessage): ObjectChange | null {
    if (
      signal.interface === "org.freedesktop.DBus.ObjectManager" &&
      signal.member === "InterfacesAdded"
    ) {
      const [path, interfaces] = signal.body as [string, InterfaceMap];
      const current = this.objects.get(path) ?? {};
      for (const [iface, props] of Object.entries(interfaces))
        current[iface] = { ...props };
      this.objects.set(path, current);
      return { kind: "added", path, interfaces: Object.keys(interfaces) };
    }
    if (
      signal.interface === "org.freedesktop.DBus.ObjectManager" &&
      signal.member === "InterfacesRemoved"
    ) {
      const [path, interfaces] = signal.body as [string, string[]];
      const current = this.objects.get(path);
      if (current === undefined) return { kind: "removed", path, interfaces };
      for (const iface of interfaces) delete current[iface];
      if (Object.keys(current).length === 0) this.objects.delete(path);
      return { kind: "removed", path, interfaces };
    }
    if (
      signal.interface === "org.freedesktop.DBus.Properties" &&
      signal.member === "PropertiesChanged"
    ) {
      const [iface, changed, invalidated] = signal.body as [
        string,
        Properties,
        string[],
      ];
      const current = this.objects.get(signal.path);
      const props = current?.[iface];
      if (current === undefined || props === undefined) return null;
      Object.assign(props, changed);
      for (const name of invalidated) delete props[name];
      return { kind: "changed", path: signal.path, iface, changed };
    }
    return null;
  }

  get(path: string, iface: string): Properties | undefined {
    return this.objects.get(path)?.[iface];
  }

  has(path: string, iface: string): boolean {
    return this.get(path, iface) !== undefined;
  }

  // The adapter to use: the named one (hci1) when asked for, else the first by
  // path, which is hci0 on every board with one radio.
  findAdapter(name: string | null): string | null {
    const adapters = [...this.objects.entries()]
      .filter(([, interfaces]) => interfaces[ADAPTER_IFACE] !== undefined)
      .map(([path]) => path)
      .sort();
    if (name === null) return adapters[0] ?? null;
    return adapters.find((path) => path.endsWith(`/${name}`)) ?? null;
  }

  devicesOf(adapterPath: string): string[] {
    const prefix = `${adapterPath}/`;
    return [...this.objects.entries()]
      .filter(
        ([path, interfaces]) =>
          path.startsWith(prefix) && DEVICE_IFACE in interfaces,
      )
      .map(([path]) => path);
  }

  // The device's characteristic with this UUID, if service discovery found one.
  characteristicOf(devicePath: string, uuid: string): string | null {
    const prefix = `${devicePath}/`;
    const wanted = uuid.toLowerCase();
    for (const [path, interfaces] of this.objects) {
      if (!path.startsWith(prefix)) continue;
      const props = interfaces[CHARACTERISTIC_IFACE];
      if (variantString(props, "UUID")?.toLowerCase() === wanted) return path;
    }
    return null;
  }

  isConnected(devicePath: string): boolean {
    return (
      variantBoolean(this.get(devicePath, DEVICE_IFACE), "Connected") === true
    );
  }
}

// The device object a characteristic, service or descriptor path sits under:
// /org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF/service000c/char000d is the device
// /org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF.
export function devicePathOf(path: string): string | null {
  const match = /^(\/org\/bluez\/[^/]+\/dev_[0-9A-Fa-f_]+)(?:\/|$)/.exec(path);
  return match?.[1] ?? null;
}

// The address BlueZ encodes in a device path, for a device whose object has
// already gone: dev_AA_BB_CC_DD_EE_FF is AA:BB:CC:DD:EE:FF.
export function addressFromDevicePath(devicePath: string): string | null {
  const match = /\/dev_([0-9A-Fa-f]{2}(?:_[0-9A-Fa-f]{2}){5})$/.exec(
    devicePath,
  );
  return match?.[1]?.replaceAll("_", ":").toUpperCase() ?? null;
}
