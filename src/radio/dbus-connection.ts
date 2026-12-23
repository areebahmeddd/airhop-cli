// A thin, typed layer over @particle/dbus-next for talking to BlueZ.
//
// Raw method calls and match rules rather than dbus-next's proxy objects: a
// proxy introspects its object on creation, and a scan in a busy room adds
// dozens of device objects a minute, each of which would cost a round trip
// for an interface the code already knows. Every call carries a deadline,
// because dbus-next waits forever for a reply and a wedged bluetoothd would
// otherwise hang the radio with it.

import {
  DBusError,
  Message,
  MessageType,
  systemBus,
  Variant,
  type interface as dbusInterface,
  type MessageBus,
} from "@particle/dbus-next";
import type { EventEmitter } from "node:events";
import type { Duplex } from "node:stream";

export { DBusError, Variant };

export type ExportedInterface = dbusInterface.Interface;

// libdbus's own default reply timeout.
const CALL_TIMEOUT_MS = 25_000;

export type Properties = Record<string, Variant>;
export type InterfaceMap = Record<string, Properties>;
export type ManagedObjects = Record<string, InterfaceMap>;

export interface SignalMessage {
  sender: string;
  path: string;
  interface: string;
  member: string;
  body: unknown[];
}

class CallTimeoutError extends Error {
  constructor(member: string, timeoutMs: number) {
    super(
      `D-Bus call ${member} got no reply within ${String(timeoutMs / 1000)} s`,
    );
    this.name = "CallTimeoutError";
  }
}

export interface CallOptions {
  destination: string;
  path: string;
  interface: string;
  member: string;
  signature?: string;
  body?: unknown[];
  timeoutMs?: number;
}

// What the radio needs from a bus, so tests can stand a fake in for BlueZ.
export interface RadioBus {
  call(options: CallOptions): Promise<unknown[]>;
  getManagedObjects(destination: string): Promise<ManagedObjects>;
  setProperty(
    destination: string,
    path: string,
    iface: string,
    name: string,
    value: Variant,
  ): Promise<void>;
  addMatch(rule: string): Promise<void>;
  // The unique name owning a well-known one, or null when nobody does.
  nameOwner(name: string): Promise<string | null>;
  onSignal(handler: (signal: SignalMessage) => void): () => void;
  export(path: string, iface: ExportedInterface): void;
  unexport(path: string, iface: ExportedInterface): void;
  close(): void;
}

export function errorName(error: unknown): string | null {
  return error instanceof DBusError ? error.type : null;
}

export class DbusConnection implements RadioBus {
  private readonly bus: MessageBus;
  private readonly signalHandlers = new Set<(signal: SignalMessage) => void>();
  private closed = false;

  private constructor(bus: MessageBus) {
    this.bus = bus;
    bus.on("message", (msg: Message) => {
      if (msg.type !== MessageType.SIGNAL) return;
      const signal: SignalMessage = {
        sender: msg.sender,
        path: msg.path,
        interface: msg.interface,
        member: msg.member,
        body: msg.body as unknown[],
      };
      for (const handler of this.signalHandlers) handler(signal);
    });
  }

  // Resolves once the bus has answered Hello, or rejects when there is no
  // system bus to reach (a container, a minimal chroot). dbus-next reports
  // neither outcome for a socket that closes mid-handshake, so the open has a
  // deadline too, and a failed attempt lets its socket go.
  static async system(
    onError: (error: Error) => void,
    timeoutMs = CALL_TIMEOUT_MS,
  ): Promise<DbusConnection> {
    const bus = systemBus();
    let timer: NodeJS.Timeout | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        const fail = (error: unknown): void => {
          bus.removeListener("connect", ok);
          reject(error instanceof Error ? error : new Error(String(error)));
        };
        const ok = (): void => {
          bus.removeListener("error", fail);
          resolve();
        };
        bus.once("connect", ok);
        bus.once("error", fail);
        timer = setTimeout(() => {
          bus.removeListener("connect", ok);
          bus.removeListener("error", fail);
          reject(
            new Error(
              `the system bus did not answer within ${String(timeoutMs / 1000)} s`,
            ),
          );
        }, timeoutMs);
        timer.unref();
      });
    } catch (error) {
      // Its own error listener is gone, so a late socket error has nowhere to
      // go.
      bus.on("error", () => {});
      bus.disconnect();
      // disconnect() only ends this side, and a bus that never answered may
      // never end its own, which would keep the socket open for good.
      (
        bus as unknown as { _connection: { stream: Duplex } }
      )._connection.stream.destroy();
      throw error;
    } finally {
      clearTimeout(timer);
    }
    const connection = new DbusConnection(bus);
    const lost = (error: unknown): void => {
      if (connection.closed) return;
      connection.closed = true;
      onError(error instanceof Error ? error : new Error(String(error)));
    };
    bus.on("error", lost);
    // dbus-next forwards a stream error but not a clean end, which is what a
    // restarted dbus-daemon sends. Without this the bus would only be noticed
    // gone at the next call's timeout, and a quiet scan makes none.
    (bus as unknown as { _connection: EventEmitter })._connection.once(
      "end",
      () => lost(new Error("the system bus closed the connection")),
    );
    return connection;
  }

  async call(options: CallOptions): Promise<unknown[]> {
    const message = new Message({
      destination: options.destination,
      path: options.path,
      interface: options.interface,
      member: options.member,
      signature: options.signature ?? "",
      body: options.body ?? [],
    });
    const timeoutMs = options.timeoutMs ?? CALL_TIMEOUT_MS;
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new CallTimeoutError(options.member, timeoutMs)),
        timeoutMs,
      );
      timer.unref();
    });
    try {
      const reply = await Promise.race([this.bus.call(message), deadline]);
      return (reply?.body ?? []) as unknown[];
    } finally {
      clearTimeout(timer);
    }
  }

  async getManagedObjects(destination: string): Promise<ManagedObjects> {
    const [objects] = await this.call({
      destination,
      path: "/",
      interface: "org.freedesktop.DBus.ObjectManager",
      member: "GetManagedObjects",
    });
    return (objects ?? {}) as ManagedObjects;
  }

  async setProperty(
    destination: string,
    path: string,
    iface: string,
    name: string,
    value: Variant,
  ): Promise<void> {
    await this.call({
      destination,
      path,
      interface: "org.freedesktop.DBus.Properties",
      member: "Set",
      signature: "ssv",
      body: [iface, name, value],
    });
  }

  async addMatch(rule: string): Promise<void> {
    await this.call({
      destination: "org.freedesktop.DBus",
      path: "/org/freedesktop/DBus",
      interface: "org.freedesktop.DBus",
      member: "AddMatch",
      signature: "s",
      body: [rule],
    });
  }

  async nameOwner(name: string): Promise<string | null> {
    try {
      const [owner] = await this.call({
        destination: "org.freedesktop.DBus",
        path: "/org/freedesktop/DBus",
        interface: "org.freedesktop.DBus",
        member: "GetNameOwner",
        signature: "s",
        body: [name],
      });
      return typeof owner === "string" ? owner : null;
    } catch (error) {
      if (errorName(error) === "org.freedesktop.DBus.Error.NameHasNoOwner")
        return null;
      throw error;
    }
  }

  onSignal(handler: (signal: SignalMessage) => void): () => void {
    this.signalHandlers.add(handler);
    return () => this.signalHandlers.delete(handler);
  }

  export(path: string, iface: ExportedInterface): void {
    this.bus.export(path, iface);
  }

  unexport(path: string, iface: ExportedInterface): void {
    this.bus.unexport(path, iface);
  }

  close(): void {
    this.closed = true;
    this.signalHandlers.clear();
    this.bus.disconnect();
  }
}

// Reading a variant whose shape BlueZ documents. A value of the wrong shape
// reads as absent rather than throwing, so one malformed device property
// cannot take the radio down.
export function variantString(
  props: Properties | undefined,
  name: string,
): string | undefined {
  const v = props?.[name]?.value as unknown;
  return typeof v === "string" ? v : undefined;
}

export function variantBoolean(
  props: Properties | undefined,
  name: string,
): boolean | undefined {
  const v = props?.[name]?.value as unknown;
  return typeof v === "boolean" ? v : undefined;
}

export function variantNumber(
  props: Properties | undefined,
  name: string,
): number | undefined {
  const v = props?.[name]?.value as unknown;
  return typeof v === "number" ? v : undefined;
}

export function variantStrings(
  props: Properties | undefined,
  name: string,
): string[] | undefined {
  const v = props?.[name]?.value as unknown;
  return Array.isArray(v) && v.every((s) => typeof s === "string")
    ? v
    : undefined;
}

export function variantBytes(
  props: Properties | undefined,
  name: string,
): Uint8Array | undefined {
  const v = props?.[name]?.value as unknown;
  return v instanceof Uint8Array ? v : undefined;
}

// ServiceData is a{sv} keyed by 128-bit UUID, each value an `ay`.
export function serviceDataFor(
  props: Properties | undefined,
  uuid: string,
): Uint8Array | undefined {
  const map = props?.ServiceData?.value as unknown;
  if (typeof map !== "object" || map === null) return undefined;
  for (const [key, value] of Object.entries(map as Record<string, unknown>)) {
    if (key.toLowerCase() !== uuid.toLowerCase()) continue;
    const bytes = value instanceof Variant ? (value.value as unknown) : value;
    return bytes instanceof Uint8Array ? bytes : undefined;
  }
  return undefined;
}
