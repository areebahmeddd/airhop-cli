// The D-Bus objects BlueZ reads to serve Airhop's GATT service and to
// advertise it: the peripheral half of the radio.
//
// One primary service with one characteristic, flagged the way Airhop's
// Android and iOS servers flag theirs (read, write, write without response,
// notify). BlueZ builds the CCCD itself for a notify characteristic, and
// reassembles a long write before calling WriteValue, so every WriteValue at
// offset 0 is one whole frame.
//
// Notifications go out by changing the characteristic's Value, which reaches
// every subscribed central at once (see NotifyFanout).

import {
  DBusError,
  Variant,
  interface as dbusInterface,
} from "@particle/dbus-next";
import type { ManagedObjects, RadioBus } from "./dbus-connection";

const { Interface } = dbusInterface;

export const APP_PATH = "/org/airhop/cli/gatt";
const SERVICE_PATH = `${APP_PATH}/service0`;
export const CHARACTERISTIC_PATH = `${SERVICE_PATH}/char0`;
export const ADVERTISEMENT_PATH = "/org/airhop/cli/advertisement0";

const CHARACTERISTIC_FLAGS = [
  "read",
  "write",
  "write-without-response",
  "notify",
];

export interface WriteRequest {
  devicePath: string;
  value: Uint8Array;
  // The ATT MTU of the writing central's connection, which BlueZ passes with
  // every write.
  mtu: number | null;
}

export interface GattCallbacks {
  onWrite(request: WriteRequest): void;
  onNotifyingChanged(notifying: boolean): void;
}

function optionNumber(
  options: Record<string, Variant>,
  key: string,
): number | null {
  const v = options[key]?.value as unknown;
  return typeof v === "number" ? v : null;
}

function optionString(
  options: Record<string, Variant>,
  key: string,
): string | null {
  const v = options[key]?.value as unknown;
  return typeof v === "string" ? v : null;
}

class ObjectManagerInterface extends Interface {
  constructor(private readonly objects: () => ManagedObjects) {
    super("org.freedesktop.DBus.ObjectManager");
  }

  GetManagedObjects(): ManagedObjects {
    return this.objects();
  }
}
ObjectManagerInterface.configureMembers({
  methods: {
    GetManagedObjects: { inSignature: "", outSignature: "a{oa{sa{sv}}}" },
  },
});

class ServiceInterface extends Interface {
  constructor(private readonly uuid: string) {
    super("org.bluez.GattService1");
  }

  get UUID(): string {
    return this.uuid;
  }

  get Primary(): boolean {
    return true;
  }
}
ServiceInterface.configureMembers({
  properties: {
    UUID: { signature: "s", access: "read" },
    Primary: { signature: "b", access: "read" },
  },
});

export class CharacteristicInterface extends Interface {
  private value: Buffer = Buffer.alloc(0);
  private notifying = false;

  constructor(
    private readonly uuid: string,
    private readonly callbacks: GattCallbacks,
  ) {
    super("org.bluez.GattCharacteristic1");
  }

  get UUID(): string {
    return this.uuid;
  }

  get Service(): string {
    return SERVICE_PATH;
  }

  get Flags(): string[] {
    return CHARACTERISTIC_FLAGS;
  }

  get Value(): Buffer {
    return this.value;
  }

  get Notifying(): boolean {
    return this.notifying;
  }

  // Airhop's servers answer a read with nothing; the characteristic carries
  // frames, not state.
  ReadValue(_options: Record<string, Variant>): Buffer {
    return Buffer.alloc(0);
  }

  WriteValue(value: Buffer, options: Record<string, Variant>): void {
    const devicePath = optionString(options, "device");
    if (devicePath === null) {
      throw new DBusError("org.bluez.Error.Failed", "Write without a device");
    }
    const offset = optionNumber(options, "offset") ?? 0;
    if (offset !== 0) {
      throw new DBusError(
        "org.bluez.Error.InvalidOffset",
        "Partial writes are not reassembled",
      );
    }
    this.callbacks.onWrite({
      devicePath,
      value: new Uint8Array(value),
      mtu: optionNumber(options, "mtu"),
    });
  }

  StartNotify(): void {
    if (this.notifying) return;
    this.notifying = true;
    Interface.emitPropertiesChanged(this, { Notifying: true }, []);
    this.callbacks.onNotifyingChanged(true);
  }

  StopNotify(): void {
    if (!this.notifying) return;
    this.notifying = false;
    Interface.emitPropertiesChanged(this, { Notifying: false }, []);
    this.callbacks.onNotifyingChanged(false);
  }

  get isNotifying(): boolean {
    return this.notifying;
  }

  // One notification to every subscribed central.
  notify(data: Uint8Array): void {
    this.value = Buffer.from(data);
    Interface.emitPropertiesChanged(this, { Value: this.value }, []);
  }

  reset(): void {
    this.notifying = false;
    this.value = Buffer.alloc(0);
  }
}
CharacteristicInterface.configureMembers({
  properties: {
    UUID: { signature: "s", access: "read" },
    Service: { signature: "o", access: "read" },
    Flags: { signature: "as", access: "read" },
    Value: { signature: "ay", access: "read" },
    Notifying: { signature: "b", access: "read" },
  },
  methods: {
    ReadValue: { inSignature: "a{sv}", outSignature: "ay" },
    WriteValue: { inSignature: "aya{sv}", outSignature: "" },
    StartNotify: { inSignature: "", outSignature: "" },
    StopNotify: { inSignature: "", outSignature: "" },
  },
});

class AdvertisementInterface extends Interface {
  constructor(
    private readonly serviceUUID: string,
    private readonly peerID: Uint8Array | null,
    private readonly onRelease: () => void,
  ) {
    super("org.bluez.LEAdvertisement1");
  }

  get Type(): string {
    return "peripheral";
  }

  // Flags plus one 128-bit UUID is 21 bytes, inside a legacy advertisement,
  // so every phone's scanner sees it.
  get ServiceUUIDs(): string[] {
    return [this.serviceUUID];
  }

  get Discoverable(): boolean {
    return true;
  }

  // The 8-byte peer ID in the scan response, as Airhop's Android server sends
  // it, so a scanner can tell it already has a link to this node before
  // dialing. BlueZ marks the property experimental and ignores it unless
  // bluetoothd runs with --experimental; scanners cope without it.
  get ScanResponseServiceData(): Record<string, Variant> {
    if (this.peerID === null) return {};
    return { [this.serviceUUID]: new Variant("ay", Buffer.from(this.peerID)) };
  }

  Release(): void {
    this.onRelease();
  }
}
AdvertisementInterface.configureMembers({
  properties: {
    Type: { signature: "s", access: "read" },
    ServiceUUIDs: { signature: "as", access: "read" },
    Discoverable: { signature: "b", access: "read" },
    ScanResponseServiceData: { signature: "a{sv}", access: "read" },
  },
  methods: { Release: { inSignature: "", outSignature: "", noReply: true } },
});

// Exports the service tree once per bus connection; BlueZ reads it through
// GetManagedObjects at RegisterApplication.
export class GattApplication {
  readonly characteristic: CharacteristicInterface;
  private readonly service: ServiceInterface;
  private readonly objectManager: ObjectManagerInterface;
  private exported = false;

  constructor(
    private readonly connection: RadioBus,
    private readonly serviceUUID: string,
    characteristicUUID: string,
    callbacks: GattCallbacks,
  ) {
    this.service = new ServiceInterface(serviceUUID);
    this.characteristic = new CharacteristicInterface(
      characteristicUUID,
      callbacks,
    );
    this.objectManager = new ObjectManagerInterface(() =>
      this.managedObjects(),
    );
  }

  export(): void {
    if (this.exported) return;
    this.connection.export(APP_PATH, this.objectManager);
    this.connection.export(SERVICE_PATH, this.service);
    this.connection.export(CHARACTERISTIC_PATH, this.characteristic);
    this.exported = true;
  }

  unexport(): void {
    if (!this.exported) return;
    this.connection.unexport(CHARACTERISTIC_PATH, this.characteristic);
    this.connection.unexport(SERVICE_PATH, this.service);
    this.connection.unexport(APP_PATH, this.objectManager);
    this.characteristic.reset();
    this.exported = false;
  }

  private managedObjects(): ManagedObjects {
    return {
      [SERVICE_PATH]: {
        "org.bluez.GattService1": {
          UUID: new Variant("s", this.serviceUUID),
          Primary: new Variant("b", true),
        },
      },
      [CHARACTERISTIC_PATH]: {
        "org.bluez.GattCharacteristic1": {
          UUID: new Variant("s", this.characteristic.UUID),
          Service: new Variant("o", SERVICE_PATH),
          Flags: new Variant("as", CHARACTERISTIC_FLAGS),
          Value: new Variant("ay", this.characteristic.Value),
          Notifying: new Variant("b", this.characteristic.Notifying),
        },
      },
    };
  }
}

export class Advertisement {
  private readonly iface: AdvertisementInterface;
  private exported = false;

  constructor(
    private readonly connection: RadioBus,
    serviceUUID: string,
    peerID: Uint8Array | null,
    onRelease: () => void,
  ) {
    this.iface = new AdvertisementInterface(serviceUUID, peerID, onRelease);
  }

  export(): void {
    if (this.exported) return;
    this.connection.export(ADVERTISEMENT_PATH, this.iface);
    this.exported = true;
  }

  unexport(): void {
    if (!this.exported) return;
    this.connection.unexport(ADVERTISEMENT_PATH, this.iface);
    this.exported = false;
  }
}
