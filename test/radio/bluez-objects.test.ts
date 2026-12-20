import { describe, expect, it } from "vitest";
import {
  addressFromDevicePath,
  BluezObjects,
  CHARACTERISTIC_IFACE,
  devicePathOf,
} from "../../src/radio/bluez-objects";
import { Variant } from "../../src/radio/dbus-connection";

describe("BluezObjects", () => {
  const dev = "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF";
  const char = `${dev}/service000c/char000d`;

  it("tracks adapters, devices and characteristics from signals", () => {
    const objects = new BluezObjects();
    objects.reset({
      "/org/bluez/hci1": { "org.bluez.Adapter1": {} },
      "/org/bluez/hci0": { "org.bluez.Adapter1": {} },
    });
    expect(objects.findAdapter(null)).toBe("/org/bluez/hci0");
    expect(objects.findAdapter("hci1")).toBe("/org/bluez/hci1");
    expect(objects.findAdapter("hci7")).toBeNull();

    objects.apply({
      sender: ":1.1",
      path: "/",
      interface: "org.freedesktop.DBus.ObjectManager",
      member: "InterfacesAdded",
      body: [
        dev,
        { "org.bluez.Device1": { Connected: new Variant("b", false) } },
      ],
    });
    objects.apply({
      sender: ":1.1",
      path: "/",
      interface: "org.freedesktop.DBus.ObjectManager",
      member: "InterfacesAdded",
      body: [
        char,
        {
          [CHARACTERISTIC_IFACE]: {
            UUID: new Variant("s", "A1B2C3D4-E5F6-4A5B-8C9D-0E1F2A3B4C5D"),
          },
        },
      ],
    });
    expect(objects.devicesOf("/org/bluez/hci0")).toEqual([dev]);
    expect(
      objects.characteristicOf(dev, "a1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d"),
    ).toBe(char);
    expect(objects.isConnected(dev)).toBe(false);

    const change = objects.apply({
      sender: ":1.1",
      path: dev,
      interface: "org.freedesktop.DBus.Properties",
      member: "PropertiesChanged",
      body: ["org.bluez.Device1", { Connected: new Variant("b", true) }, []],
    });
    expect(change?.kind).toBe("changed");
    expect(objects.isConnected(dev)).toBe(true);

    objects.apply({
      sender: ":1.1",
      path: "/",
      interface: "org.freedesktop.DBus.ObjectManager",
      member: "InterfacesRemoved",
      body: [dev, ["org.bluez.Device1"]],
    });
    expect(objects.devicesOf("/org/bluez/hci0")).toEqual([]);
  });

  it("reads a device out of any path beneath it, and its address out of its own", () => {
    expect(devicePathOf(char)).toBe(dev);
    expect(devicePathOf("/org/bluez/hci0")).toBeNull();
    expect(addressFromDevicePath(dev)).toBe("AA:BB:CC:DD:EE:FF");
  });
});
