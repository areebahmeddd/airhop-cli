// Airhop's Bluetooth radio on Linux: the NativeAirhopBLE contract, filled
// from BlueZ over the system D-Bus.
//
// Raw bytes in and out, and nothing above them: like Airhop's Android and iOS
// modules it never reads a packet. It keeps the Android module's link IDs
// (`c:` plus the address for a link this node dialed, `p:` for one that
// dialed it), its error codes, its write queue limits and its connection
// guards, so Airhop's TypeScript cannot tell it from a phone.
//
// Two things BlueZ does differently shape the peripheral half:
//
// - BlueZ never says which central subscribed. A central is linked on its
//   first write instead, which every Airhop central sends as soon as it
//   subscribes (its announce).
// - BlueZ notifies every subscribed central at once (see NotifyFanout) and
//   cuts each copy to that central's MTU. A peripheral link reports that MTU,
//   which BlueZ passes with every write, less the ATT header as its frame
//   limit. A central link takes long writes and reports none, read as 512.
//
// Discovery runs without a UUID filter: BlueZ 5.87 crashes on one, so devices
// are matched here instead, by advertised UUID or service data.

import type { Spec } from "@bridge/NativeAirhopBLE";
import { describeError, type Logger } from "../log";
import {
  ADAPTER_IFACE,
  ADVERTISING_MANAGER_IFACE,
  BluezObjects,
  CHARACTERISTIC_IFACE,
  DEVICE_IFACE,
  GATT_MANAGER_IFACE,
  addressFromDevicePath,
  devicePathOf,
  type ObjectChange,
} from "./bluez-objects";
import {
  Variant,
  errorName,
  serviceDataFor,
  variantBoolean,
  variantBytes,
  variantNumber,
  variantString,
  variantStrings,
  type RadioBus,
  type SignalMessage,
} from "./dbus-connection";
import { DialPolicy } from "./dial-policy";
import {
  ADVERTISEMENT_PATH,
  APP_PATH,
  Advertisement,
  GattApplication,
  type WriteRequest,
} from "./gatt-application";
import { LinkWriteQueue } from "./link-write-queue";
import { NotifyFanout } from "./notify-fanout";
import { readPowerSupply, type PowerSupply } from "./power-supply";
import { RadioError } from "./radio-error";

// Never change: a different characteristic partitions the network. The
// service UUID arrives from Airhop with each start call.
export const CHARACTERISTIC_UUID = "a1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d";

const BLUEZ = "org.bluez";

// Android's limit, and roughly what one controller holds before new
// connections start failing.
const MAX_CENTRAL_LINKS = 6;

// ATT's minimum MTU, where the stack has no figure yet; the 3 bytes a write or
// notification spends on its opcode and handle; and the ceiling on one
// attribute value, past any MTU.
const DEFAULT_ATT_MTU = 23;
const ATT_WRITE_OVERHEAD = 3;
const MAX_ATTRIBUTE_VALUE = 512;
// The Android module's -99 for "linked, strength unknown".
const UNKNOWN_RSSI = -99;

// Long enough for a phone in a busy room to answer a connection request and
// finish service discovery; a dial past these is a dead slot.
const CONNECT_TIMEOUT_MS = 15_000;
const SERVICES_TIMEOUT_MS = 10_000;
const WRITE_TIMEOUT_MS = 10_000;

// The Android module's device monitor: a real peer announces within seconds
// of linking, and the mesh forgets a peer silent for a minute.
const FIRST_TRAFFIC_DEADLINE_MS = 15_000;
const INACTIVITY_TIMEOUT_MS = 60_000;
const MONITOR_INTERVAL_MS = 5_000;

// Battery reports, coalesced like the Android module's to moves the power
// policy could act on.
const POWER_POLL_MS = 60_000;
const BATTERY_REPORT_STEP = 5;

// A dropped system bus is rare (dbus restarted under the node) but recoverable.
const BUS_RECONNECT_MS = 5_000;

const EVT_PACKET_RECEIVED = "AirhopBLE.packetReceived";
const EVT_LINK_CONNECTED = "AirhopBLE.linkConnected";
const EVT_LINK_MAX_FRAME_CHANGED = "AirhopBLE.linkMaxFrameChanged";
const EVT_LINK_DISCONNECTED = "AirhopBLE.linkDisconnected";
const EVT_RSSI_UPDATED = "AirhopBLE.rssiUpdated";
const EVT_ADAPTER_STATE = "AirhopBLE.adapterStateChanged";
const EVT_SCAN_FAILED = "AirhopBLE.scanFailed";
const EVT_POWER_STATE = "AirhopBLE.powerStateChanged";
const EVT_ADVERTISE_FAILED = "AirhopBLE.advertiseFailed";

// Android's SCAN_FAILED_INTERNAL_ERROR, the closest of its codes to BlueZ
// refusing to resume a duty-cycled scan.
const SCAN_FAILED_INTERNAL_ERROR = 3;
// Android's ADVERTISE_FAILED_INTERNAL_ERROR, for BlueZ dropping the
// advertisement on its own: Airhop retries it on its ladder. Never 5, which
// Airhop reads as an adapter with no peripheral role.
const ADVERTISE_FAILED_INTERNAL_ERROR = 4;

// Scan duty cycles per power mode, as the Android module runs them. null is a
// continuous scan.
const SCAN_CYCLES: Record<string, { onMs: number; offMs: number } | null> = {
  performance: null,
  balanced: null,
  "power-saver": { onMs: 2_000, offMs: 28_000 },
  "ultra-low-power": { onMs: 1_000, offMs: 29_000 },
};

const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

type RadioState = Awaited<ReturnType<Spec["getRadioState"]>>;
// Why the radio is down, as the status shows it.
type RadioProblem =
  "no-bus" | "no-bluez" | "access-denied" | "no-adapter" | "off";

interface Link {
  linkID: string;
  role: "central" | "peripheral";
  devicePath: string;
  address: string;
  // Central links only: the remote characteristic and the advertised peer ID
  // this link was dialed under.
  characteristicPath: string | null;
  peerID: string | null;
  // Peripheral links only: the longest notification the central takes whole.
  maxFrame: number | null;
  queue: LinkWriteQueue;
  openedAtMs: number;
  lastHeardAtMs: number;
  spoke: boolean;
}

export interface BluezBleModuleOptions {
  // The adapter to run on (hci1), or null for the first one.
  adapterName: string | null;
  openBus: (onError: (error: Error) => void) => Promise<RadioBus>;
  emit: (event: string, body: object) => void;
  log: Logger;
  readPower?: () => PowerSupply;
  // Milliseconds on a clock that only moves forward.
  now?: () => number;
}

class Canceled extends Error {}

export class BluezBleModule implements Spec {
  private readonly objects = new BluezObjects();
  private readonly policy: DialPolicy;
  private readonly fanout: NotifyFanout;
  private readonly now: () => number;
  private readonly readPower: () => PowerSupply;
  private readonly log: Logger;

  private bus: RadioBus | null = null;
  private busPromise: Promise<RadioBus | null> | null = null;
  private busReconnectTimer: NodeJS.Timeout | null = null;
  private unsubscribeSignals: (() => void) | null = null;
  private noSystemBus = false;
  private accessDenied = false;
  // Whether BlueZ's object tree has been read on this bus. A read that failed
  // (bluetoothd busy at boot) is tried again on the next state query.
  private bluezLoaded = false;
  private adapterPath: string | null = null;
  // The last adapter state Airhop was told, so a change is reported once and
  // only a real change is reported at all.
  private reportedEnabled: boolean | null = null;
  // The last reason for being down that the node's own clients were told of.
  private reportedProblem: RadioProblem | null | undefined;
  private readonly stateListeners = new Set<() => void>();

  private readonly links = new Map<string, Link>();
  private readonly linkByCharacteristic = new Map<string, string>();
  private readonly dialing = new Set<string>();
  private readonly dialedPeerIDs = new Set<string>();
  private readonly servicesWaiters = new Map<
    string,
    Set<(resolved: boolean) => void>
  >();
  // Dialed devices still connected when they were let go; each is removed
  // from BlueZ once its disconnect lands.
  private readonly pendingForget = new Set<string>();

  private gatt: GattApplication | null = null;
  private advertisement: Advertisement | null = null;
  private advertising = false;

  private scanningRequested = false;
  private scanUUIDs: string[] = [];
  private discovering = false;
  // Bumped whenever scanning stops or the radio goes away, so a dial in
  // flight from before notices it is no longer wanted.
  private scanGeneration = 0;
  // Bumped whenever the radio goes away, so a start a teardown overtook does
  // not mark a radio running that is not.
  private radioEpoch = 0;
  private powerMode = "balanced";
  private cycleTimer: NodeJS.Timeout | null = null;
  // Bumped whenever the duty cycle is cleared, so a toggle already awaiting
  // BlueZ does not re-arm a cycle that was replaced.
  private cycleToken = 0;

  private monitorTimer: NodeJS.Timeout | null = null;
  private powerTimer: NodeJS.Timeout | null = null;
  private reportedPower: PowerSupply | null = null;

  // Start and stop calls run one at a time, so BlueZ never sees a register
  // racing its own unregister. A teardown from a signal runs at once, and a
  // start it overtook notices through radioEpoch.
  private chain: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(private readonly options: BluezBleModuleOptions) {
    // Monotonic, as Android's elapsedRealtime: a Pi has no real-time clock,
    // and NTP stepping the wall clock after boot would reap every link at once
    // or keep dead ones forever.
    this.now = options.now ?? (() => performance.now());
    this.readPower = options.readPower ?? (() => readPowerSupply());
    this.log = options.log;
    this.policy = new DialPolicy(this.now);
    this.fanout = new NotifyFanout(this.now);
  }

  // ---- The contract ----

  // A missing bus, bluetoothd or adapter reads as switched off rather than
  // unsupported: Airhop polls an adapter that is off and gives up on one that
  // is unsupported, and each of these can come back without a restart. The
  // one real "unsupported", an adapter that cannot advertise, comes from
  // startAdvertising.
  async getRadioState(): Promise<RadioState> {
    const bus = await this.ensureRadio();
    const power = this.readPower();
    this.startPowerWatch(power);
    const common = {
      batteryPercent: power.batteryPercent,
      charging: power.charging,
      powerSaveMode: false,
    };
    if (bus === null) {
      this.reportedEnabled = false;
      return {
        supported: true,
        poweredOn: false,
        authorization: "granted",
        ...common,
      };
    }
    if (this.accessDenied) {
      this.reportedEnabled = false;
      return {
        supported: true,
        poweredOn: false,
        authorization: "denied",
        ...common,
      };
    }
    const powered = this.adapterPowered();
    this.reportedEnabled = powered;
    return {
      supported: true,
      poweredOn: powered,
      authorization: "granted",
      ...common,
    };
  }

  startAdvertising(serviceUUID: string, localName: string): Promise<void> {
    return this.serial(async () => {
      const { bus, adapterPath } = await this.readyRadio();
      if (!this.objects.has(adapterPath, GATT_MANAGER_IFACE)) {
        throw new RadioError("UNSUPPORTED", "This adapter cannot serve GATT");
      }
      if (!this.objects.has(adapterPath, ADVERTISING_MANAGER_IFACE)) {
        throw new RadioError(
          "UNSUPPORTED",
          "This adapter cannot advertise over BLE",
        );
      }
      if (this.advertising) return;
      const epoch = this.radioEpoch;

      // BlueZ keeps an application and an advertisement registered across a
      // power cycle, while this node let its objects go with the radio. A
      // register for the same path would then fail with AlreadyExists.
      await this.unregisterPeripheral(bus, adapterPath);

      this.gatt = new GattApplication(bus, serviceUUID, CHARACTERISTIC_UUID, {
        onWrite: (request) => this.onPeripheralWrite(request),
        onNotifyingChanged: (notifying) => {
          this.log.debug(`notifications ${notifying ? "on" : "off"}`);
        },
      });
      const advertisement = new Advertisement(
        bus,
        serviceUUID,
        peerIDBytes(localName),
        () => {
          // BlueZ dropped the advertisement on its own (an adapter reset), and
          // no adapter event may follow. Airhop is told, as Android tells it of
          // a failed advertiser, and restarts it on its own ladder if the node
          // should still advertise.
          if (this.advertisement !== advertisement) return;
          this.log.info("BlueZ released the advertisement");
          void this.stopAdvertising()
            .catch(() => {})
            .then(() => {
              this.options.emit(EVT_ADVERTISE_FAILED, {
                errorCode: ADVERTISE_FAILED_INTERNAL_ERROR,
              });
            });
        },
      );
      this.advertisement = advertisement;
      this.gatt.export();
      advertisement.export();
      try {
        await this.call(
          bus,
          adapterPath,
          GATT_MANAGER_IFACE,
          "RegisterApplication",
          "oa{sv}",
          [APP_PATH, {}],
        );
        await this.call(
          bus,
          adapterPath,
          ADVERTISING_MANAGER_IFACE,
          "RegisterAdvertisement",
          "oa{sv}",
          [ADVERTISEMENT_PATH, {}],
        );
      } catch (error) {
        await this.releasePeripheral(bus, adapterPath);
        throw refusal(error, "Starting advertising");
      }
      if (epoch !== this.radioEpoch) {
        throw new RadioError(
          "RADIO_OFF",
          "The radio went away while advertising started",
        );
      }
      this.advertising = true;
      this.log.info("advertising");
    });
  }

  stopAdvertising(): Promise<void> {
    return this.serial(async () => {
      const bus = this.bus;
      const adapterPath = this.adapterPath;
      if (bus !== null && adapterPath !== null)
        await this.releasePeripheral(bus, adapterPath);
      else this.forgetPeripheral();
      // Without the service a connected central has nothing to talk to, so
      // the connection goes too, as it does when Android closes its server.
      // A device this node also dialed keeps its connection for that link.
      for (const link of this.linksOf("peripheral")) {
        const sharedWithCentral =
          this.centralLinkOn(link.devicePath) !== undefined;
        this.closeLink(link, "requested");
        if (!sharedWithCentral) void this.disconnectDevice(link.devicePath);
      }
      this.fanout.clear();
    });
  }

  startScanning(serviceUUIDs: string[]): Promise<void> {
    return this.serial(async () => {
      const { bus, adapterPath } = await this.readyRadio();
      this.scanUUIDs = serviceUUIDs.map((uuid) => uuid.toLowerCase());
      if (this.scanningRequested) return;
      const epoch = this.radioEpoch;
      try {
        await this.call(
          bus,
          adapterPath,
          ADAPTER_IFACE,
          "SetDiscoveryFilter",
          "a{sv}",
          [
            {
              Transport: new Variant("s", "le"),
              DuplicateData: new Variant("b", false),
            },
          ],
        );
        await this.startDiscovery(bus, adapterPath);
      } catch (error) {
        throw refusal(error, "Starting the scan");
      }
      if (epoch !== this.radioEpoch) {
        throw new RadioError(
          "RADIO_OFF",
          "The radio went away while the scan started",
        );
      }
      this.scanningRequested = true;
      this.scheduleCycle();
      this.startMonitor();
      this.log.info("scanning");
      for (const devicePath of this.objects.devicesOf(adapterPath))
        this.considerDevice(devicePath);
    });
  }

  stopScanning(): Promise<void> {
    return this.serial(async () => {
      this.scanningRequested = false;
      this.scanGeneration += 1;
      this.clearCycle();
      const bus = this.bus;
      const adapterPath = this.adapterPath;
      if (bus !== null && adapterPath !== null && this.discovering) {
        await this.stopDiscovery(bus, adapterPath);
      }
      // Stopping the scan drops the links it made, as on Android: Away, a
      // panic wipe and a daemon stopping all come through here and must leave
      // nothing connected, so the disconnects are sent before it returns.
      await Promise.all(
        this.linksOf("central").map((link) => this.dropCentral(link)),
      );
    });
  }

  writeToLink(
    linkID: string,
    dataBase64: string,
    ttlMs: number,
  ): Promise<number> {
    if (!BASE64.test(dataBase64)) {
      return Promise.reject(
        new RadioError("INVALID_DATA", "Invalid base64 payload"),
      );
    }
    const link = this.links.get(linkID);
    if (link === undefined) {
      return Promise.reject(
        new RadioError("UNKNOWN_LINK", `No active link with ID ${linkID}`),
      );
    }
    if (link.role === "peripheral") {
      if (this.gatt === null) {
        return Promise.reject(
          new RadioError("NOT_READY", "GATT server not running"),
        );
      }
      if (!this.gatt.characteristic.isNotifying) {
        return Promise.reject(
          new RadioError(
            "NOT_SUBSCRIBED",
            `Central on ${linkID} has notifications off`,
          ),
        );
      }
    }
    const offer = link.queue.offer(
      Buffer.from(dataBase64, "base64"),
      Math.max(0, ttlMs),
    );
    switch (offer.kind) {
      case "queued":
        return Promise.resolve(offer.waiting);
      case "full":
        return Promise.reject(
          new RadioError("WRITE_BUSY", `Write queue full for link ${linkID}`),
        );
      case "closed":
        return Promise.reject(
          new RadioError("UNKNOWN_LINK", `No active link with ID ${linkID}`),
        );
    }
  }

  // BlueZ has no per-connection priority call for a client; the kernel picks
  // the connection interval. The contract makes this a hint, so a no-op is
  // allowed.
  setLiveMediaActive(_active: boolean): Promise<void> {
    return Promise.resolve();
  }

  setPowerMode(mode: string): Promise<void> {
    return this.serial(async () => {
      const next = mode in SCAN_CYCLES ? mode : "balanced";
      if (next === this.powerMode) return;
      this.powerMode = next;
      if (
        !this.scanningRequested ||
        this.bus === null ||
        this.adapterPath === null
      )
        return;
      // Applying a mode restarts the scan at its new rate, as the contract
      // says.
      this.clearCycle();
      try {
        if (!this.discovering)
          await this.startDiscovery(this.bus, this.adapterPath);
      } catch (error) {
        throw refusal(error, "Restarting the scan");
      }
      this.scheduleCycle();
    });
  }

  async requestEnableBluetooth(): Promise<boolean> {
    const bus = await this.ensureRadio();
    const adapterPath = this.adapterPath;
    if (bus === null || adapterPath === null) return false;
    try {
      await bus.setProperty(
        BLUEZ,
        adapterPath,
        ADAPTER_IFACE,
        "Powered",
        new Variant("b", true),
      );
      return true;
    } catch (error) {
      // Usually rfkill: a soft block only root (or `rfkill unblock bluetooth`)
      // lifts.
      this.log.warn(`could not switch Bluetooth on: ${describeError(error)}`);
      return false;
    }
  }

  // The daemon is the long-running process already; there is no background
  // to survive.
  setBackgroundServiceEnabled(_enabled: boolean): Promise<void> {
    return Promise.resolve();
  }

  // Events go out through DeviceEventEmitter, which needs no listener count.
  addListener(_eventName: string): void {}
  removeListeners(_count: number): void {}

  // ---- Lifecycle beyond the contract ----

  // Everything off and the bus closed, for a daemon shutting down.
  async dispose(): Promise<void> {
    if (this.disposed) return;
    await this.stopScanning().catch(() => {});
    await this.stopAdvertising().catch(() => {});
    this.disposed = true;
    this.stopMonitor();
    this.stopPowerWatch();
    if (this.busReconnectTimer !== null) clearTimeout(this.busReconnectTimer);
    this.busReconnectTimer = null;
    this.unsubscribeSignals?.();
    this.unsubscribeSignals = null;
    this.bus?.close();
    this.bus = null;
    this.busPromise = null;
  }

  // What `airhop status` shows about the radio.
  describe(): {
    adapter: string | null;
    address: string | null;
    poweredOn: boolean;
    advertising: boolean;
    scanning: boolean;
    links: { linkID: string; role: "central" | "peripheral" }[];
    problem: RadioProblem | null;
  } {
    const adapterProps =
      this.adapterPath === null
        ? undefined
        : this.objects.get(this.adapterPath, ADAPTER_IFACE);
    const poweredOn = this.adapterPowered();
    let problem: RadioProblem | null = null;
    if (this.noSystemBus) problem = "no-bus";
    else if (this.accessDenied) problem = "access-denied";
    // Not read yet, so nothing is known to be wrong: the radio is starting.
    else if (!this.bluezLoaded) problem = null;
    else if (this.bus !== null && !this.bluezPresent) problem = "no-bluez";
    else if (this.adapterPath === null) problem = "no-adapter";
    else if (!poweredOn) problem = "off";
    return {
      adapter: this.adapterPath?.split("/").pop() ?? null,
      address: variantString(adapterProps, "Address") ?? null,
      poweredOn,
      advertising: this.advertising,
      scanning: this.scanningRequested,
      links: [...this.links.values()].map((link) => ({
        linkID: link.linkID,
        role: link.role,
      })),
      problem,
    };
  }

  // ---- The bus and BlueZ's presence ----

  private bluezPresent = false;
  // BlueZ's unique name on the bus. Signals are taken only from it: the system
  // bus lets any local user send one to this node directly, past every match
  // rule.
  private bluezOwner: string | null = null;

  // The bus, with BlueZ's object tree read. Either part that failed before is
  // tried again here, so Airhop's polling of an adapter that reads as off is
  // what brings a late bus or bluetoothd in.
  private async ensureRadio(): Promise<RadioBus | null> {
    const bus = await this.ensureBus();
    if (bus !== null && !this.bluezLoaded) {
      await this.loadBluez(bus).catch((error: unknown) => {
        this.log.warn(`reading BlueZ failed: ${describeError(error)}`);
      });
    }
    this.noteState();
    return bus;
  }

  // Called when the reason the radio is down, if any, changes; Airhop only
  // hears whether it is up, and a status line says why it is not.
  onStateChange(listener: () => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  private noteState(): void {
    const problem = this.describe().problem;
    if (problem === this.reportedProblem) return;
    this.reportedProblem = problem;
    for (const listener of this.stateListeners) listener();
  }

  private ensureBus(): Promise<RadioBus | null> {
    if (this.disposed) return Promise.resolve(null);
    this.busPromise ??= this.openBus();
    return this.busPromise;
  }

  private async openBus(): Promise<RadioBus | null> {
    let bus: RadioBus;
    try {
      bus = await this.options.openBus((error) => this.onBusError(error));
    } catch (error) {
      // Logged once per outage, not on every poll that finds it still down.
      if (!this.noSystemBus) {
        this.log.warn(
          `no system D-Bus, so no Bluetooth: ${describeError(error)}`,
        );
      }
      this.noSystemBus = true;
      this.busPromise = null;
      return null;
    }
    if (this.disposed) {
      bus.close();
      return null;
    }
    this.noSystemBus = false;
    this.bus = bus;
    this.unsubscribeSignals = bus.onSignal((signal) => this.onSignal(signal));
    try {
      await bus.addMatch(`type='signal',sender='${BLUEZ}'`);
      await bus.addMatch(
        `type='signal',sender='org.freedesktop.DBus',interface='org.freedesktop.DBus',member='NameOwnerChanged',arg0='${BLUEZ}'`,
      );
    } catch (error) {
      this.log.warn(`watching BlueZ failed: ${describeError(error)}`);
    }
    return bus;
  }

  private async loadBluez(bus: RadioBus): Promise<void> {
    this.bluezOwner = await bus.nameOwner(BLUEZ);
    this.bluezPresent = this.bluezOwner !== null;
    if (!this.bluezPresent) {
      this.objects.clear();
      this.adapterPath = null;
      // NameOwnerChanged reports bluetoothd starting, so there is nothing to
      // retry until then.
      this.bluezLoaded = true;
      this.log.warn("BlueZ (bluetoothd) is not running");
      return;
    }
    try {
      this.objects.reset(await bus.getManagedObjects(BLUEZ));
      this.accessDenied = false;
    } catch (error) {
      if (isAccessDenied(error)) {
        // Only a group change fixes this, and it takes effect when the node
        // restarts, so there is nothing to retry.
        this.bluezLoaded = true;
        this.accessDenied = true;
        this.log.error(
          "the system bus refuses BlueZ to this user; add it to the bluetooth group and log in again",
        );
        return;
      }
      throw error;
    }
    this.bluezLoaded = true;
    this.adapterPath = this.objects.findAdapter(this.options.adapterName);
    if (this.adapterPath === null) {
      this.log.warn(
        this.options.adapterName === null
          ? "no Bluetooth adapter"
          : `no Bluetooth adapter named ${this.options.adapterName}`,
      );
    }
  }

  private onBusError(error: Error): void {
    this.log.warn(`system bus lost: ${error.message}`);
    this.unsubscribeSignals?.();
    this.unsubscribeSignals = null;
    this.bus = null;
    this.busPromise = null;
    this.bluezPresent = false;
    this.bluezOwner = null;
    this.bluezLoaded = false;
    this.radioGone();
    this.objects.clear();
    this.adapterPath = null;
    this.announceAdapter();
    if (this.disposed || this.busReconnectTimer !== null) return;
    this.busReconnectTimer = setTimeout(() => {
      this.busReconnectTimer = null;
      void this.ensureRadio().then(() => this.announceAdapter());
    }, BUS_RECONNECT_MS);
    this.busReconnectTimer.unref();
  }

  private onSignal(signal: SignalMessage): void {
    if (
      signal.member === "NameOwnerChanged" &&
      signal.interface === "org.freedesktop.DBus"
    ) {
      if (signal.sender !== "org.freedesktop.DBus") return;
      const [name, , newOwner] = signal.body as [string, string, string];
      if (name !== BLUEZ) return;
      this.bluezOwner = newOwner === "" ? null : newOwner;
      if (newOwner === "") {
        this.log.warn("BlueZ stopped");
        this.bluezPresent = false;
        this.radioGone();
        this.objects.clear();
        this.adapterPath = null;
        this.announceAdapter();
      } else {
        this.log.info("BlueZ started");
        const bus = this.bus;
        if (bus === null) return;
        void this.loadBluez(bus)
          .catch((error: unknown) =>
            this.log.warn(`reading BlueZ failed: ${describeError(error)}`),
          )
          .then(() => this.announceAdapter());
      }
      return;
    }
    if (
      signal.sender !== this.bluezOwner ||
      !signal.path.startsWith("/org/bluez")
    )
      return;
    const change = this.objects.apply(signal);
    if (change !== null) this.onObjectChange(change);
  }

  private onObjectChange(change: ObjectChange): void {
    if (change.kind === "added") {
      if (
        change.interfaces.includes(ADAPTER_IFACE) &&
        this.adapterPath === null
      ) {
        this.adapterPath = this.objects.findAdapter(this.options.adapterName);
        if (this.adapterPath !== null)
          this.log.info(`adapter ${this.adapterPath} appeared`);
        this.announceAdapter();
      }
      if (change.interfaces.includes(DEVICE_IFACE))
        this.considerDevice(change.path);
      return;
    }
    if (change.kind === "removed") {
      if (
        change.path === this.adapterPath &&
        change.interfaces.includes(ADAPTER_IFACE)
      ) {
        this.log.warn(`adapter ${change.path} went away`);
        this.radioGone();
        this.adapterPath = this.objects.findAdapter(this.options.adapterName);
        this.announceAdapter();
        return;
      }
      if (change.interfaces.includes(DEVICE_IFACE))
        this.onDeviceGone(change.path);
      return;
    }
    if (change.iface === ADAPTER_IFACE && change.path === this.adapterPath) {
      if ("Powered" in change.changed) {
        const powered = this.adapterPowered();
        this.log.info(`Bluetooth ${powered ? "on" : "off"}`);
        if (!powered) {
          const registered = this.advertisement !== null || this.gatt !== null;
          this.radioGone();
          // BlueZ keeps a registration across a power cycle and would bring
          // the advertisement back with the adapter, whatever Airhop wants by
          // then.
          const bus = this.bus;
          if (registered && bus !== null) {
            void this.serial(() => this.unregisterPeripheral(bus, change.path));
          }
        }
        this.announceAdapter();
      }
      return;
    }
    if (change.iface === DEVICE_IFACE) {
      const props = change.changed;
      if ("ServicesResolved" in props) {
        const resolved = variantBoolean(props, "ServicesResolved") === true;
        if (resolved) this.settleServices(change.path, true);
      }
      if (
        "Connected" in props &&
        variantBoolean(props, "Connected") === false
      ) {
        this.onDeviceGone(change.path);
        return;
      }
      if ("RSSI" in props) {
        const rssi = variantNumber(props, "RSSI");
        if (rssi !== undefined) {
          for (const link of this.links.values()) {
            if (link.devicePath === change.path) {
              this.options.emit(EVT_RSSI_UPDATED, {
                linkID: link.linkID,
                rssi,
              });
            }
          }
        }
      }
      if ("RSSI" in props || "UUIDs" in props || "ServiceData" in props) {
        this.considerDevice(change.path);
      }
      return;
    }
    if (change.iface === CHARACTERISTIC_IFACE && "Value" in change.changed) {
      const linkID = this.linkByCharacteristic.get(change.path);
      const link = linkID === undefined ? undefined : this.links.get(linkID);
      const value = variantBytes(change.changed, "Value");
      if (link === undefined || value === undefined) return;
      this.onInbound(link, value);
    }
  }

  private announceAdapter(): void {
    this.noteState();
    const enabled =
      this.bus !== null && !this.accessDenied && this.adapterPowered();
    if (this.reportedEnabled === null) return;
    if (this.reportedEnabled === enabled) return;
    this.reportedEnabled = enabled;
    this.options.emit(EVT_ADAPTER_STATE, { enabled });
  }

  private adapterPowered(): boolean {
    if (this.adapterPath === null) return false;
    return (
      variantBoolean(
        this.objects.get(this.adapterPath, ADAPTER_IFACE),
        "Powered",
      ) === true
    );
  }

  // The adapter is off, gone, or BlueZ itself went away, and every link and
  // registration goes with it. Airhop restarts the radios when the adapter
  // returns.
  private radioGone(): void {
    this.radioEpoch += 1;
    this.scanningRequested = false;
    this.scanGeneration += 1;
    this.discovering = false;
    this.clearCycle();
    this.forgetPeripheral();
    for (const link of [...this.links.values()]) this.closeLink(link, "lost");
    for (const devicePath of [...this.servicesWaiters.keys()]) {
      this.settleServices(devicePath, false);
    }
    this.pendingForget.clear();
    this.fanout.clear();
  }

  // ---- Peripheral role ----

  private async releasePeripheral(
    bus: RadioBus,
    adapterPath: string,
  ): Promise<void> {
    const advertisement = this.advertisement;
    const gatt = this.gatt;
    // Forgotten first, so the Release BlueZ may send for this unregister is
    // not taken for one BlueZ chose.
    this.advertisement = null;
    this.gatt = null;
    this.advertising = false;
    await this.unregisterPeripheral(bus, adapterPath);
    advertisement?.unexport();
    gatt?.unexport();
  }

  // Refused when nothing is registered, which is the usual case.
  private async unregisterPeripheral(
    bus: RadioBus,
    adapterPath: string,
  ): Promise<void> {
    await this.call(
      bus,
      adapterPath,
      ADVERTISING_MANAGER_IFACE,
      "UnregisterAdvertisement",
      "o",
      [ADVERTISEMENT_PATH],
    ).catch(() => {});
    await this.call(
      bus,
      adapterPath,
      GATT_MANAGER_IFACE,
      "UnregisterApplication",
      "o",
      [APP_PATH],
    ).catch(() => {});
  }

  // The objects go with the radio or the bus. A GattApplication is bound to
  // the bus it was made on, so the next start builds a new one.
  private forgetPeripheral(): void {
    this.advertisement?.unexport();
    this.advertisement = null;
    this.gatt?.unexport();
    this.gatt = null;
    this.advertising = false;
  }

  private onPeripheralWrite(request: WriteRequest): void {
    const devicePath = request.devicePath;
    const address =
      variantString(
        this.objects.get(devicePath, DEVICE_IFACE),
        "Address",
      )?.toUpperCase() ?? addressFromDevicePath(devicePath);
    if (address === null) return;
    const linkID = `p:${address}`;
    const maxFrame =
      request.mtu === null
        ? null
        : Math.min(MAX_ATTRIBUTE_VALUE, request.mtu - ATT_WRITE_OVERHEAD);
    let link = this.links.get(linkID);
    if (link === undefined) {
      if (this.policy.isBlocked(address)) {
        void this.disconnectDevice(devicePath);
        return;
      }
      link = this.openLink({
        linkID,
        role: "peripheral",
        devicePath,
        address,
        characteristicPath: null,
        peerID: null,
        maxFrame: maxFrame ?? DEFAULT_ATT_MTU - ATT_WRITE_OVERHEAD,
      });
    } else if (maxFrame !== null && maxFrame !== link.maxFrame) {
      // The MTU exchange landed after the central's first write.
      link.maxFrame = maxFrame;
      this.options.emit(EVT_LINK_MAX_FRAME_CHANGED, { linkID, maxFrame });
    }
    this.onInbound(link, request.value);
  }

  // A write queued while a central was subscribed and sent after the last one
  // unsubscribed has nobody to reach. It is dropped, as Android drops it,
  // rather than failed: failing would wedge the queue and drop the link.
  private notifyCentrals(linkID: string, data: Uint8Array): void {
    const gatt = this.gatt;
    if (gatt === null || !gatt.characteristic.isNotifying) return;
    const key = Buffer.from(data).toString("base64");
    const linked = [...this.links.values()]
      .filter((link) => link.role === "peripheral")
      .map((link) => link.linkID);
    if (this.fanout.shouldSend(key, linkID, linked))
      gatt.characteristic.notify(data);
  }

  // ---- Central role ----

  private considerDevice(devicePath: string): void {
    if (!this.scanningRequested || this.adapterPath === null) return;
    if (!devicePath.startsWith(`${this.adapterPath}/`)) return;
    if (
      this.dialing.has(devicePath) ||
      this.centralLinkOn(devicePath) !== undefined
    )
      return;
    if (this.linksOf("central").length + this.dialing.size >= MAX_CENTRAL_LINKS)
      return;
    const props = this.objects.get(devicePath, DEVICE_IFACE);
    // RSSI is present only while the device is in range of this scan; a
    // device BlueZ merely remembers has none.
    if (variantNumber(props, "RSSI") === undefined) return;
    const address = variantString(props, "Address")?.toUpperCase();
    if (address === undefined) return;
    const uuids = (variantStrings(props, "UUIDs") ?? []).map((uuid) =>
      uuid.toLowerCase(),
    );
    let serviceData: Uint8Array | undefined;
    for (const uuid of this.scanUUIDs) {
      serviceData ??= serviceDataFor(props, uuid);
    }
    const advertises = this.scanUUIDs.some((uuid) => uuids.includes(uuid));
    if (!advertises && serviceData === undefined) return;
    if (!this.policy.mayDial(address)) return;
    // The advertised peer ID, when the scan response carried one, catches the
    // same phone under a new private address.
    const peerID =
      serviceData !== undefined && serviceData.length >= 8
        ? Buffer.from(serviceData.subarray(0, 8)).toString("hex")
        : null;
    if (peerID !== null && this.dialedPeerIDs.has(peerID)) return;
    void this.dial(devicePath, address, peerID);
  }

  private async dial(
    devicePath: string,
    address: string,
    peerID: string | null,
  ): Promise<void> {
    const bus = this.bus;
    if (bus === null) return;
    const generation = this.scanGeneration;
    const stillWanted = (): void => {
      if (generation !== this.scanGeneration || this.bus !== bus)
        throw new Canceled();
    };
    this.dialing.add(devicePath);
    if (peerID !== null) this.dialedPeerIDs.add(peerID);
    this.log.debug(`dialing ${shortAddress(address)}`);
    try {
      try {
        await bus.call({
          destination: BLUEZ,
          path: devicePath,
          interface: DEVICE_IFACE,
          member: "Connect",
          timeoutMs: CONNECT_TIMEOUT_MS,
        });
      } catch (error) {
        // Already connected: the phone dialed this node first, and its GATT
        // client runs over the same connection.
        if (errorName(error) !== "org.bluez.Error.AlreadyConnected")
          throw error;
      }
      stillWanted();
      if (!(await this.waitForServices(devicePath)))
        throw new Error("services never resolved");
      stillWanted();
      const characteristicPath = this.objects.characteristicOf(
        devicePath,
        CHARACTERISTIC_UUID,
      );
      if (characteristicPath === null)
        throw new Error("no Airhop characteristic");
      await bus.call({
        destination: BLUEZ,
        path: characteristicPath,
        interface: CHARACTERISTIC_IFACE,
        member: "StartNotify",
      });
      stillWanted();
      // The device may have dropped while the subscription was set up, and a
      // link on a dead connection would hold a slot until the monitor reaps it.
      if (!this.objects.isConnected(devicePath))
        throw new Error("disconnected while subscribing");
      const linkID = `c:${address}`;
      this.openLink({
        linkID,
        role: "central",
        devicePath,
        address,
        characteristicPath,
        peerID,
        maxFrame: null,
      });
    } catch (error) {
      if (peerID !== null) this.dialedPeerIDs.delete(peerID);
      if (!(error instanceof Canceled)) {
        this.policy.dialFailed(address);
        this.log.debug(
          `dial ${shortAddress(address)} failed: ${describeError(error)}`,
        );
      }
      if (this.peripheralLinkOn(devicePath) === undefined) {
        await this.disconnectDevice(devicePath);
        await this.forgetDevice(devicePath);
      }
    } finally {
      this.dialing.delete(devicePath);
    }
  }

  private waitForServices(devicePath: string): Promise<boolean> {
    const props = this.objects.get(devicePath, DEVICE_IFACE);
    if (variantBoolean(props, "ServicesResolved") === true)
      return Promise.resolve(true);
    return new Promise((resolve) => {
      let waiters = this.servicesWaiters.get(devicePath);
      if (waiters === undefined) {
        waiters = new Set();
        this.servicesWaiters.set(devicePath, waiters);
      }
      const timer = setTimeout(() => {
        waiters.delete(settle);
        if (waiters.size === 0) this.servicesWaiters.delete(devicePath);
        resolve(false);
      }, SERVICES_TIMEOUT_MS);
      timer.unref();
      const settle = (resolved: boolean): void => {
        clearTimeout(timer);
        resolve(resolved);
      };
      waiters.add(settle);
    });
  }

  private settleServices(devicePath: string, resolved: boolean): void {
    const waiters = this.servicesWaiters.get(devicePath);
    if (waiters === undefined) return;
    this.servicesWaiters.delete(devicePath);
    for (const settle of waiters) settle(resolved);
  }

  private async writeToPeripheral(link: Link, data: Uint8Array): Promise<void> {
    const bus = this.bus;
    if (bus === null || link.characteristicPath === null)
      throw new Error("radio gone");
    const mtu =
      variantNumber(
        this.objects.get(link.characteristicPath, CHARACTERISTIC_IFACE),
        "MTU",
      ) ?? DEFAULT_ATT_MTU;
    // A frame that fits goes unacknowledged; a longer one needs the
    // acknowledged long write, which BlueZ splits for the peer to reassemble.
    const type =
      data.length <= mtu - ATT_WRITE_OVERHEAD ? "command" : "request";
    await bus.call({
      destination: BLUEZ,
      path: link.characteristicPath,
      interface: CHARACTERISTIC_IFACE,
      member: "WriteValue",
      signature: "aya{sv}",
      body: [Buffer.from(data), { type: new Variant("s", type) }],
      timeoutMs: WRITE_TIMEOUT_MS,
    });
  }

  private async dropCentral(link: Link): Promise<void> {
    const bus = this.bus;
    const characteristicPath = link.characteristicPath;
    const sharedWithPeripheral =
      this.peripheralLinkOn(link.devicePath) !== undefined;
    this.closeLink(link, "requested");
    if (!sharedWithPeripheral) {
      await this.disconnectDevice(link.devicePath);
      await this.forgetDevice(link.devicePath);
      return;
    }
    // The phone keeps its own link to this node over the same connection, so
    // only this node's subscription goes.
    if (bus !== null && characteristicPath !== null) {
      await bus
        .call({
          destination: BLUEZ,
          path: characteristicPath,
          interface: CHARACTERISTIC_IFACE,
          member: "StopNotify",
        })
        .catch(() => {});
    }
  }

  // ---- Links ----

  private openLink(
    fields: Omit<Link, "queue" | "openedAtMs" | "lastHeardAtMs" | "spoke">,
  ): Link {
    const now = this.now();
    const link: Link = {
      ...fields,
      openedAtMs: now,
      lastHeardAtMs: now,
      spoke: false,
      queue: new LinkWriteQueue(
        async (data) => {
          if (link.role === "central") await this.writeToPeripheral(link, data);
          else this.notifyCentrals(link.linkID, data);
        },
        () => {
          this.log.debug(
            `writes to ${describeLink(link)} keep failing; dropping the link`,
          );
          if (link.role === "central") void this.dropCentral(link);
          else {
            this.closeLink(link, "lost");
            void this.disconnectDevice(link.devicePath);
          }
        },
        this.now,
      ),
    };
    this.links.set(link.linkID, link);
    if (link.characteristicPath !== null) {
      this.linkByCharacteristic.set(link.characteristicPath, link.linkID);
    }
    this.startMonitor();
    const rssi = variantNumber(
      this.objects.get(link.devicePath, DEVICE_IFACE),
      "RSSI",
    );
    this.log.debug(`link ${describeLink(link)} up`);
    this.options.emit(EVT_LINK_CONNECTED, {
      linkID: link.linkID,
      role: link.role,
      rssi: link.role === "central" ? (rssi ?? UNKNOWN_RSSI) : UNKNOWN_RSSI,
      ...(link.maxFrame === null ? {} : { maxFrame: link.maxFrame }),
    });
    return link;
  }

  private onInbound(link: Link, value: Uint8Array): void {
    link.lastHeardAtMs = this.now();
    if (!link.spoke) {
      link.spoke = true;
      this.policy.linkHealthy(link.address);
    }
    this.options.emit(EVT_PACKET_RECEIVED, {
      linkID: link.linkID,
      dataBase64: Buffer.from(value).toString("base64"),
    });
  }

  // "requested": this node closed it. "lost": the radio or the peer did, and
  // a link that never spoke counts against the device.
  private closeLink(link: Link, reason: "requested" | "lost"): void {
    if (this.links.get(link.linkID) !== link) return;
    this.links.delete(link.linkID);
    if (link.characteristicPath !== null)
      this.linkByCharacteristic.delete(link.characteristicPath);
    if (link.peerID !== null) this.dialedPeerIDs.delete(link.peerID);
    link.queue.close();
    if (reason === "lost" && !link.spoke) {
      this.policy.linkErrored(link.address);
      this.policy.dialFailed(link.address);
    }
    this.log.debug(`link ${describeLink(link)} down`);
    this.options.emit(EVT_LINK_DISCONNECTED, { linkID: link.linkID });
    if (this.links.size === 0 && !this.scanningRequested) this.stopMonitor();
  }

  private onDeviceGone(devicePath: string): void {
    this.settleServices(devicePath, false);
    const dialed = this.centralLinkOn(devicePath) !== undefined;
    for (const link of [...this.links.values()]) {
      if (link.devicePath === devicePath) this.closeLink(link, "lost");
    }
    if (this.pendingForget.delete(devicePath) || dialed)
      void this.forgetDevice(devicePath);
  }

  private linksOf(role: "central" | "peripheral"): Link[] {
    return [...this.links.values()].filter((link) => link.role === role);
  }

  private centralLinkOn(devicePath: string): Link | undefined {
    return this.linksOf("central").find(
      (link) => link.devicePath === devicePath,
    );
  }

  private peripheralLinkOn(devicePath: string): Link | undefined {
    return this.linksOf("peripheral").find(
      (link) => link.devicePath === devicePath,
    );
  }

  private async disconnectDevice(devicePath: string): Promise<void> {
    const bus = this.bus;
    if (bus === null || !this.objects.isConnected(devicePath)) return;
    await bus
      .call({
        destination: BLUEZ,
        path: devicePath,
        interface: DEVICE_IFACE,
        member: "Disconnect",
      })
      .catch(() => {});
  }

  // Each phone shows up under a new private address every few minutes, and
  // BlueZ keeps every device it connected to. Removing one this node dialed,
  // unless someone paired or trusted it, keeps that list from growing for as
  // long as the node runs.
  private async forgetDevice(devicePath: string): Promise<void> {
    const bus = this.bus;
    const adapterPath = this.adapterPath;
    if (
      bus === null ||
      adapterPath === null ||
      devicePathOf(devicePath) !== devicePath
    )
      return;
    const props = this.objects.get(devicePath, DEVICE_IFACE);
    if (props === undefined) return;
    // The Disconnect reply can come before BlueZ reports the device gone.
    if (this.objects.isConnected(devicePath)) {
      this.pendingForget.add(devicePath);
      return;
    }
    if (
      variantBoolean(props, "Paired") === true ||
      variantBoolean(props, "Trusted") === true
    ) {
      return;
    }
    await this.call(bus, adapterPath, ADAPTER_IFACE, "RemoveDevice", "o", [
      devicePath,
    ]).catch(() => {});
  }

  // ---- Monitoring ----

  private startMonitor(): void {
    if (this.monitorTimer !== null) return;
    this.monitorTimer = setInterval(
      () => this.checkLinks(),
      MONITOR_INTERVAL_MS,
    );
    this.monitorTimer.unref();
  }

  private stopMonitor(): void {
    if (this.monitorTimer === null) return;
    clearInterval(this.monitorTimer);
    this.monitorTimer = null;
  }

  // A slot held by something that will not talk is a neighbor this node
  // cannot reach. A link that never spoke gets the short deadline, one that
  // went quiet the long one.
  private checkLinks(): void {
    const now = this.now();
    for (const link of [...this.links.values()]) {
      const silentFor = now - link.lastHeardAtMs;
      const deadline = link.spoke
        ? INACTIVITY_TIMEOUT_MS
        : FIRST_TRAFFIC_DEADLINE_MS;
      if (silentFor <= deadline) continue;
      this.log.debug(
        `link ${describeLink(link)} silent for ${String(Math.round(silentFor / 1000))} s`,
      );
      this.closeLink(link, "lost");
      // The connection may still carry this node's other link to the device.
      if (
        ![...this.links.values()].some(
          (other) => other.devicePath === link.devicePath,
        )
      ) {
        const { devicePath, role } = link;
        void this.disconnectDevice(devicePath).then(() =>
          role === "central" ? this.forgetDevice(devicePath) : undefined,
        );
      }
    }
    this.policy.prune();
  }

  private startPowerWatch(initial: PowerSupply): void {
    if (this.powerTimer !== null || this.disposed) return;
    this.reportedPower = initial;
    this.powerTimer = setInterval(() => {
      const power = this.readPower();
      const last = this.reportedPower;
      const moved =
        last === null ||
        power.charging !== last.charging ||
        Math.abs(power.batteryPercent - last.batteryPercent) >=
          BATTERY_REPORT_STEP;
      if (!moved) return;
      this.reportedPower = power;
      this.options.emit(EVT_POWER_STATE, {
        batteryPercent: power.batteryPercent,
        charging: power.charging,
      });
    }, POWER_POLL_MS);
    this.powerTimer.unref();
  }

  private stopPowerWatch(): void {
    if (this.powerTimer === null) return;
    clearInterval(this.powerTimer);
    this.powerTimer = null;
  }

  // ---- Discovery ----

  private async startDiscovery(
    bus: RadioBus,
    adapterPath: string,
  ): Promise<void> {
    try {
      await this.call(
        bus,
        adapterPath,
        ADAPTER_IFACE,
        "StartDiscovery",
        "",
        [],
      );
    } catch (error) {
      if (errorName(error) !== "org.bluez.Error.InProgress") throw error;
    }
    this.discovering = true;
  }

  private async stopDiscovery(
    bus: RadioBus,
    adapterPath: string,
  ): Promise<void> {
    this.discovering = false;
    await this.call(
      bus,
      adapterPath,
      ADAPTER_IFACE,
      "StopDiscovery",
      "",
      [],
    ).catch(() => {});
  }

  // A duty-cycled mode scans in bursts. BlueZ refusing to resume one is the
  // Android scanFailed case: Airhop believes it is scanning and would never
  // learn otherwise. Each burst queues behind the radio's other calls, so a
  // scan stopped meanwhile is never started again behind its back.
  private scheduleCycle(): void {
    const cycle = SCAN_CYCLES[this.powerMode] ?? null;
    if (cycle === null || !this.scanningRequested) return;
    const token = this.cycleToken;
    const toggle = (): void => {
      const next = this.serial(async (): Promise<number | null> => {
        const bus = this.bus;
        const adapterPath = this.adapterPath;
        if (token !== this.cycleToken || bus === null || adapterPath === null)
          return null;
        if (this.discovering) {
          await this.stopDiscovery(bus, adapterPath);
          return cycle.offMs;
        }
        await this.startDiscovery(bus, adapterPath);
        return cycle.onMs;
      });
      void next.then(
        (delay) => {
          if (delay === null || token !== this.cycleToken) return;
          this.cycleTimer = setTimeout(toggle, delay);
          this.cycleTimer.unref();
        },
        (error: unknown) => {
          if (token !== this.cycleToken) return;
          this.log.warn(`the scan would not resume: ${describeError(error)}`);
          this.scanningRequested = false;
          this.options.emit(EVT_SCAN_FAILED, {
            errorCode: SCAN_FAILED_INTERNAL_ERROR,
          });
        },
      );
    };
    this.cycleTimer = setTimeout(toggle, cycle.onMs);
    this.cycleTimer.unref();
  }

  private clearCycle(): void {
    this.cycleToken += 1;
    if (this.cycleTimer === null) return;
    clearTimeout(this.cycleTimer);
    this.cycleTimer = null;
  }

  // ---- Plumbing ----

  private async readyRadio(): Promise<{ bus: RadioBus; adapterPath: string }> {
    const bus = await this.ensureRadio();
    if (this.accessDenied) {
      throw new RadioError(
        "PERMISSION_DENIED",
        "The system bus refuses BlueZ to this user",
      );
    }
    // An adapter missing now may be a USB radio replugged a moment from now,
    // so it reads as off rather than as hardware this node will never have.
    if (bus === null || this.adapterPath === null) {
      throw new RadioError("RADIO_OFF", "No Bluetooth adapter");
    }
    if (!this.adapterPowered())
      throw new RadioError("RADIO_OFF", "Bluetooth is switched off");
    return { bus, adapterPath: this.adapterPath };
  }

  private call(
    bus: RadioBus,
    path: string,
    iface: string,
    member: string,
    signature: string,
    body: unknown[],
  ): Promise<unknown[]> {
    return bus.call({
      destination: BLUEZ,
      path,
      interface: iface,
      member,
      signature,
      body,
    });
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task, task);
    this.chain = run.catch(() => {});
    return run;
  }
}

function isAccessDenied(error: unknown): boolean {
  const name = errorName(error);
  return (
    name === "org.freedesktop.DBus.Error.AccessDenied" ||
    name === "org.bluez.Error.NotAuthorized"
  );
}

function refusal(error: unknown, action: string): RadioError {
  if (error instanceof RadioError) return error;
  if (isAccessDenied(error)) {
    return new RadioError(
      "PERMISSION_DENIED",
      `${action}: the system bus refused`,
    );
  }
  const name = errorName(error);
  if (
    name === "org.bluez.Error.NotReady" ||
    name === "org.freedesktop.DBus.Error.ServiceUnknown"
  ) {
    return new RadioError("RADIO_OFF", `${action}: Bluetooth is not ready`);
  }
  return new RadioError(
    "BLE_ERROR",
    `${action} failed: ${describeError(error)}`,
  );
}

// The 8-byte peer ID (16 hex characters) Airhop passes as the local name, for
// the scan response; null when the name does not start with one.
function peerIDBytes(localName: string): Uint8Array | null {
  const hex = localName.trim();
  if (!/^[0-9a-fA-F]{16}/.test(hex)) return null;
  return Uint8Array.from(Buffer.from(hex.slice(0, 16), "hex"));
}

// Logs carry only the end of an address. Phones rotate private addresses, but
// a debug log kept for a day should still not list every device that passed,
// and Airhop's Android module never logs a whole one either.
function shortAddress(address: string): string {
  return `..${address.slice(-5)}`;
}

function describeLink(link: Link): string {
  return `${link.role === "central" ? "c" : "p"}:${shortAddress(link.address)}`;
}
