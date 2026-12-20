// The radio against a stand-in BlueZ: the calls it makes, and the events
// Airhop gets back, for each path a real adapter would take it down.

import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../../src/log";
import {
  BluezBleModule,
  CHARACTERISTIC_UUID,
} from "../../src/radio/bluez-ble-module";
import {
  DBusError,
  Variant,
  type CallOptions,
  type ExportedInterface,
  type ManagedObjects,
  type RadioBus,
  type SignalMessage,
} from "../../src/radio/dbus-connection";
import {
  ADVERTISEMENT_PATH,
  CHARACTERISTIC_PATH,
} from "../../src/radio/gatt-application";

const SERVICE_UUID = "f47b5e2d-4a9e-4c5a-9b3f-8e1d2c3a4b5c";
const ADAPTER = "/org/bluez/hci0";
const PHONE = `${ADAPTER}/dev_11_22_33_44_55_66`;
const PHONE_CHAR = `${PHONE}/service0010/char0011`;

// bluetoothd's unique name on the fake bus.
const BLUEZ_OWNER = ":1.5";

const quiet: Logger = {
  error: () => {},
  warn: () => {},
  info: () => {},
  debug: () => {},
};

class FakeBluez implements RadioBus {
  calls: CallOptions[] = [];
  exported = new Map<string, ExportedInterface>();
  present = true;
  objects: ManagedObjects;
  failures = new Map<string, Error>();
  private handlers = new Set<(signal: SignalMessage) => void>();

  constructor(
    adapterInterfaces: string[] = [
      "org.bluez.GattManager1",
      "org.bluez.LEAdvertisingManager1",
    ],
  ) {
    const adapter: Record<string, Record<string, Variant>> = {
      "org.bluez.Adapter1": {
        Powered: new Variant("b", true),
        Address: new Variant("s", "AA:BB:CC:DD:EE:FF"),
      },
    };
    for (const iface of adapterInterfaces) adapter[iface] = {};
    this.objects = { [ADAPTER]: adapter };
  }

  async call(options: CallOptions): Promise<unknown[]> {
    this.calls.push(options);
    const failure = this.failures.get(options.member);
    if (failure !== undefined) throw failure;
    return [];
  }
  async getManagedObjects(): Promise<ManagedObjects> {
    return this.objects;
  }
  async setProperty(): Promise<void> {}
  async addMatch(): Promise<void> {}
  async nameOwner(): Promise<string | null> {
    return this.present ? BLUEZ_OWNER : null;
  }
  onSignal(handler: (signal: SignalMessage) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }
  export(path: string, iface: ExportedInterface): void {
    this.exported.set(path, iface);
  }
  unexport(path: string): void {
    this.exported.delete(path);
  }
  close(): void {}

  signal(signal: Omit<SignalMessage, "sender">, sender = BLUEZ_OWNER): void {
    for (const handler of this.handlers) handler({ sender, ...signal });
  }
  members(): string[] {
    return this.calls.map((c) => c.member);
  }
}

function phoneInRange(bus: FakeBluez): void {
  bus.objects[PHONE] = {
    "org.bluez.Device1": {
      Address: new Variant("s", "11:22:33:44:55:66"),
      RSSI: new Variant("n", -60),
      UUIDs: new Variant("as", [SERVICE_UUID]),
      Connected: new Variant("b", true),
      ServicesResolved: new Variant("b", true),
    },
  };
  bus.objects[PHONE_CHAR] = {
    "org.bluez.GattCharacteristic1": {
      UUID: new Variant("s", CHARACTERISTIC_UUID),
      MTU: new Variant("q", 185),
    },
  };
}

// `bus` is read on every open, so a test can bring a bus in late.
function radio(initial: FakeBluez | null): {
  module: BluezBleModule;
  events: { event: string; body: Record<string, unknown> }[];
  setBus: (next: FakeBluez | null) => void;
  loseBus: () => void;
} {
  const events: { event: string; body: Record<string, unknown> }[] = [];
  let bus = initial;
  let onError: (error: Error) => void = () => {};
  const module = new BluezBleModule({
    adapterName: null,
    openBus: async (handler) => {
      if (bus === null) throw new Error("no bus");
      onError = handler;
      return bus;
    },
    emit: (event, body) =>
      events.push({ event, body: body as Record<string, unknown> }),
    log: quiet,
    readPower: () => ({ batteryPercent: -1, charging: true }),
  });
  return {
    module,
    events,
    setBus: (next) => {
      bus = next;
    },
    loseBus: () => onError(new Error("the system bus closed the connection")),
  };
}

function adapterPowered(
  bus: FakeBluez,
  powered: boolean,
  sender = BLUEZ_OWNER,
): void {
  bus.signal(
    {
      path: ADAPTER,
      interface: "org.freedesktop.DBus.Properties",
      member: "PropertiesChanged",
      body: ["org.bluez.Adapter1", { Powered: new Variant("b", powered) }, []],
    },
    sender,
  );
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 10));

describe("BluezBleModule", () => {
  it("reads as switched off without a system bus, and picks up one that arrives later", async () => {
    const { module, setBus } = radio(null);
    const state = await module.getRadioState();
    expect(state).toMatchObject({
      supported: true,
      poweredOn: false,
      charging: true,
    });
    await expect(module.startScanning([SERVICE_UUID])).rejects.toMatchObject({
      code: "RADIO_OFF",
    });
    expect(module.describe().problem).toBe("no-bus");

    setBus(new FakeBluez());
    expect(await module.getRadioState()).toMatchObject({
      supported: true,
      poweredOn: true,
    });
    expect(module.describe().problem).toBeNull();
    await module.dispose();
  });

  it("reads as starting until BlueZ is read, then tells listeners each new reason once", async () => {
    const bus = new FakeBluez();
    bus.present = false;
    const { module } = radio(bus);
    expect(module.describe().problem).toBeNull();
    let changes = 0;
    module.onStateChange(() => {
      changes += 1;
    });
    await module.getRadioState();
    expect(module.describe().problem).toBe("no-bluez");
    await module.getRadioState();
    expect(changes).toBe(1);
    await module.dispose();
  });

  it("says BlueZ is not running, and refuses to start with RADIO_OFF", async () => {
    const bus = new FakeBluez();
    bus.present = false;
    const { module } = radio(bus);
    await module.getRadioState();
    expect(module.describe().problem).toBe("no-bluez");
    await expect(
      module.startAdvertising(SERVICE_UUID, "0011223344556677"),
    ).rejects.toMatchObject({
      code: "RADIO_OFF",
    });
    await module.dispose();
  });

  it("refuses to advertise as UNSUPPORTED on an adapter with no peripheral role", async () => {
    const bus = new FakeBluez(["org.bluez.GattManager1"]);
    const { module } = radio(bus);
    expect(await module.getRadioState()).toMatchObject({
      supported: true,
      poweredOn: true,
    });
    await expect(
      module.startAdvertising(SERVICE_UUID, "0011223344556677"),
    ).rejects.toMatchObject({
      code: "UNSUPPORTED",
    });
    await module.dispose();
  });

  it("maps a BlueZ AccessDenied to a denied authorization", async () => {
    const bus = new FakeBluez();
    bus.getManagedObjects = () =>
      Promise.reject(
        new DBusError("org.freedesktop.DBus.Error.AccessDenied", "denied"),
      );
    const { module } = radio(bus);
    expect(await module.getRadioState()).toMatchObject({
      authorization: "denied",
    });
    expect(module.describe().problem).toBe("access-denied");
    await module.dispose();
  });

  it("dials a phone advertising the service, subscribes, and writes by frame size", async () => {
    const bus = new FakeBluez();
    phoneInRange(bus);
    const { module, events } = radio(bus);
    await module.getRadioState();
    await module.startScanning([SERVICE_UUID]);
    await settle();
    expect(bus.members()).toEqual(
      expect.arrayContaining([
        "SetDiscoveryFilter",
        "StartDiscovery",
        "Connect",
        "StartNotify",
      ]),
    );
    const filter = bus.calls.find((c) => c.member === "SetDiscoveryFilter");
    expect(Object.keys(filter?.body?.[0] ?? {})).not.toContain("UUIDs");
    expect(events).toContainEqual({
      event: "AirhopBLE.linkConnected",
      body: { linkID: "c:11:22:33:44:55:66", role: "central", rssi: -60 },
    });

    await module.writeToLink(
      "c:11:22:33:44:55:66",
      Buffer.alloc(100).toString("base64"),
      0,
    );
    await module.writeToLink(
      "c:11:22:33:44:55:66",
      Buffer.alloc(400).toString("base64"),
      0,
    );
    await settle();
    const writes = bus.calls.filter((c) => c.member === "WriteValue");
    const typeOf = (c: CallOptions): unknown =>
      ((c.body?.[1] ?? {}) as Record<string, Variant>).type?.value;
    expect(writes.map(typeOf)).toEqual(["command", "request"]);

    bus.signal({
      path: PHONE_CHAR,
      interface: "org.freedesktop.DBus.Properties",
      member: "PropertiesChanged",
      body: [
        "org.bluez.GattCharacteristic1",
        { Value: new Variant("ay", Buffer.from([1, 2, 3])) },
        [],
      ],
    });
    expect(events).toContainEqual({
      event: "AirhopBLE.packetReceived",
      body: { linkID: "c:11:22:33:44:55:66", dataBase64: "AQID" },
    });

    bus.signal({
      path: PHONE,
      interface: "org.freedesktop.DBus.Properties",
      member: "PropertiesChanged",
      body: ["org.bluez.Device1", { Connected: new Variant("b", false) }, []],
    });
    expect(events.at(-1)?.event).toBe("AirhopBLE.linkDisconnected");
    await module.dispose();
  });

  it("refuses bad writes with the contract's codes", async () => {
    const { module } = radio(new FakeBluez());
    await expect(module.writeToLink("c:00", "!!", 0)).rejects.toMatchObject({
      code: "INVALID_DATA",
    });
    await expect(module.writeToLink("c:00", "AQID", 0)).rejects.toMatchObject({
      code: "UNKNOWN_LINK",
    });
    await module.dispose();
  });

  it("serves the characteristic, links a central on its first write, and notifies once per broadcast", async () => {
    const bus = new FakeBluez();
    const { module, events } = radio(bus);
    await module.getRadioState();
    await module.startAdvertising(SERVICE_UUID, "0011223344556677");
    expect(bus.members()).toEqual([
      "UnregisterAdvertisement",
      "UnregisterApplication",
      "RegisterApplication",
      "RegisterAdvertisement",
    ]);

    const characteristic = bus.exported.get(CHARACTERISTIC_PATH) as unknown as {
      WriteValue(value: Buffer, options: Record<string, Variant>): void;
      StartNotify(): void;
      notify(data: Uint8Array): void;
    };
    const notify = vi.spyOn(characteristic, "notify");
    for (const device of ["dev_01_01_01_01_01_01", "dev_02_02_02_02_02_02"]) {
      characteristic.WriteValue(Buffer.from([9]), {
        device: new Variant("o", `${ADAPTER}/${device}`),
        offset: new Variant("q", 0),
      });
    }
    expect(
      events
        .filter((e) => e.event === "AirhopBLE.linkConnected")
        .map((e) => e.body.linkID),
    ).toEqual(["p:01:01:01:01:01:01", "p:02:02:02:02:02:02"]);
    await expect(
      module.writeToLink("p:01:01:01:01:01:01", "AQID", 0),
    ).rejects.toMatchObject({
      code: "NOT_SUBSCRIBED",
    });

    characteristic.StartNotify();
    await module.writeToLink("p:01:01:01:01:01:01", "AQID", 0);
    await module.writeToLink("p:02:02:02:02:02:02", "AQID", 0);
    await settle();
    expect(notify).toHaveBeenCalledTimes(1);
    await module.dispose();
  });

  it("gives a central's link the frame its MTU notifies whole, and follows a later exchange", async () => {
    const bus = new FakeBluez();
    const { module, events } = radio(bus);
    await module.getRadioState();
    await module.startAdvertising(SERVICE_UUID, "0011223344556677");
    const characteristic = bus.exported.get(CHARACTERISTIC_PATH) as unknown as {
      WriteValue(value: Buffer, options: Record<string, Variant>): void;
    };
    const write = (device: string, mtu?: number): void => {
      characteristic.WriteValue(Buffer.from([9]), {
        device: new Variant("o", `${ADAPTER}/${device}`),
        ...(mtu === undefined ? {} : { mtu: new Variant("q", mtu) }),
      });
    };
    write("dev_01_01_01_01_01_01", 185);
    write("dev_01_01_01_01_01_01", 185);
    write("dev_01_01_01_01_01_01", 517);
    write("dev_02_02_02_02_02_02");
    const linked = events.filter(
      (e) =>
        e.event === "AirhopBLE.linkConnected" ||
        e.event === "AirhopBLE.linkMaxFrameChanged",
    );
    expect(linked).toEqual([
      {
        event: "AirhopBLE.linkConnected",
        body: {
          linkID: "p:01:01:01:01:01:01",
          role: "peripheral",
          rssi: -99,
          maxFrame: 182,
        },
      },
      // Past the MTU, the attribute ceiling.
      {
        event: "AirhopBLE.linkMaxFrameChanged",
        body: { linkID: "p:01:01:01:01:01:01", maxFrame: 512 },
      },
      // No MTU passed: the ATT default until an exchange says otherwise.
      {
        event: "AirhopBLE.linkConnected",
        body: {
          linkID: "p:02:02:02:02:02:02",
          role: "peripheral",
          rssi: -99,
          maxFrame: 20,
        },
      },
    ]);
    await module.dispose();
  });

  it("drops a write that finds no central subscribed, and keeps the link", async () => {
    const bus = new FakeBluez();
    const { module, events } = radio(bus);
    await module.getRadioState();
    await module.startAdvertising(SERVICE_UUID, "0011223344556677");
    const characteristic = bus.exported.get(CHARACTERISTIC_PATH) as unknown as {
      WriteValue(value: Buffer, options: Record<string, Variant>): void;
      StartNotify(): void;
      StopNotify(): void;
      notify(data: Uint8Array): void;
    };
    const notify = vi.spyOn(characteristic, "notify");
    characteristic.WriteValue(Buffer.from([9]), {
      device: new Variant("o", `${ADAPTER}/dev_01_01_01_01_01_01`),
    });
    characteristic.StartNotify();
    // Both queue while a central is subscribed; the second reaches the head of
    // the queue only after it has unsubscribed, so it is dropped.
    const writes = [
      module.writeToLink("p:01:01:01:01:01:01", "AQID", 0),
      module.writeToLink("p:01:01:01:01:01:01", "BAUG", 0),
    ];
    characteristic.StopNotify();
    await Promise.all(writes);
    await settle();
    expect(notify.mock.calls.length).toBeLessThan(2);
    expect(events.map((e) => e.event)).not.toContain(
      "AirhopBLE.linkDisconnected",
    );
    expect(module.describe().links).toHaveLength(1);
    await module.dispose();
  });

  it("lets BlueZ's registrations go when the adapter switches off, and advertises again when it is back", async () => {
    const bus = new FakeBluez();
    const { module } = radio(bus);
    await module.getRadioState();
    await module.startAdvertising(SERVICE_UUID, "0011223344556677");
    bus.calls = [];
    adapterPowered(bus, false);
    expect(module.describe().advertising).toBe(false);
    // BlueZ would otherwise bring the advertisement back with the adapter,
    // whether or not Airhop still wants it by then.
    await settle();
    expect(bus.members()).toEqual([
      "UnregisterAdvertisement",
      "UnregisterApplication",
    ]);
    adapterPowered(bus, true);
    bus.calls = [];
    await module.startAdvertising(SERVICE_UUID, "0011223344556677");
    // The registrations BlueZ kept through the power cycle go first.
    expect(bus.members()).toEqual([
      "UnregisterAdvertisement",
      "UnregisterApplication",
      "RegisterApplication",
      "RegisterAdvertisement",
    ]);
    expect(module.describe().advertising).toBe(true);
    await module.dispose();
  });

  it("tells Airhop the radio is gone when the system bus drops", async () => {
    const bus = new FakeBluez();
    const { module, events, loseBus } = radio(bus);
    await module.getRadioState();
    await module.startScanning([SERVICE_UUID]);
    loseBus();
    expect(
      events.filter((e) => e.event === "AirhopBLE.adapterStateChanged"),
    ).toEqual([
      { event: "AirhopBLE.adapterStateChanged", body: { enabled: false } },
    ]);
    expect(module.describe()).toMatchObject({
      scanning: false,
      poweredOn: false,
    });
    expect(await module.getRadioState()).toMatchObject({ poweredOn: true });
    await module.dispose();
  });

  it("takes BlueZ's signals only from BlueZ", async () => {
    const bus = new FakeBluez();
    const { module, events } = radio(bus);
    await module.getRadioState();
    // Any local user can send a signal straight to the node.
    adapterPowered(bus, false, ":1.99");
    bus.signal(
      {
        path: "/org/freedesktop/DBus",
        interface: "org.freedesktop.DBus",
        member: "NameOwnerChanged",
        body: ["org.bluez", BLUEZ_OWNER, ""],
      },
      ":1.99",
    );
    expect(
      events.filter((e) => e.event === "AirhopBLE.adapterStateChanged"),
    ).toEqual([]);
    expect(module.describe()).toMatchObject({ poweredOn: true, problem: null });
    adapterPowered(bus, false);
    expect(module.describe().poweredOn).toBe(false);
    await module.dispose();
  });

  it("tells Airhop when BlueZ drops the advertisement on its own, for Airhop to retry", async () => {
    const bus = new FakeBluez();
    const { module, events } = radio(bus);
    await module.getRadioState();
    await module.startAdvertising(SERVICE_UUID, "0011223344556677");
    const advertisement = bus.exported.get(ADVERTISEMENT_PATH) as unknown as {
      Release(): void;
    };
    bus.calls = [];
    advertisement.Release();
    await settle();
    expect(module.describe().advertising).toBe(false);
    // Nothing registers again behind Airhop's back.
    expect(bus.members()).not.toContain("RegisterAdvertisement");
    expect(
      events.filter((e) => e.event === "AirhopBLE.advertiseFailed"),
    ).toEqual([{ event: "AirhopBLE.advertiseFailed", body: { errorCode: 4 } }]);
    await module.dispose();
  });

  it("tells Airhop when the adapter is switched off, once", async () => {
    const bus = new FakeBluez();
    const { module, events } = radio(bus);
    await module.getRadioState();
    adapterPowered(bus, false);
    adapterPowered(bus, false);
    expect(
      events.filter((e) => e.event === "AirhopBLE.adapterStateChanged"),
    ).toEqual([
      { event: "AirhopBLE.adapterStateChanged", body: { enabled: false } },
    ]);
    expect(module.describe().problem).toBe("off");
    await module.dispose();
  });
});
