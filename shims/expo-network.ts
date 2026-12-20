// expo-network for Node, read from the kernel's interface list.
//
// Linux tells an unprivileged process about address changes only through
// netlink, which Node does not expose, so the interfaces are polled while
// anyone listens. Airhop's reachability watch already waits 2.5 s for a
// reading to settle before acting on it, so a few seconds of polling delay
// costs nothing it would have used.

import { networkInterfaces } from "node:os";

export enum NetworkStateType {
  NONE = "NONE",
  UNKNOWN = "UNKNOWN",
  CELLULAR = "CELLULAR",
  WIFI = "WIFI",
  BLUETOOTH = "BLUETOOTH",
  ETHERNET = "ETHERNET",
  WIMAX = "WIMAX",
  VPN = "VPN",
  OTHER = "OTHER",
}

export interface NetworkState {
  type?: NetworkStateType;
  isConnected?: boolean;
  isInternetReachable?: boolean;
}

export interface NetworkStateSubscription {
  remove(): void;
}

const POLL_MS = 5_000;

// Bridges that containers and VMs on this machine talk over. They carry an
// address with no uplink behind it, so a Pi running Docker would otherwise
// read as online with its Wi-Fi down. A plain bridge such as br0 can be the
// real uplink, and counts.
const HOST_ONLY = /^(docker|veth|virbr|br-|lxcbr|lxdbr|cni|flannel|podman)/;

// Kernel naming (predictable names and the classic ones alike).
function typeOfInterface(name: string): NetworkStateType {
  if (/^(en|eth)/.test(name)) return NetworkStateType.ETHERNET;
  if (/^wl/.test(name)) return NetworkStateType.WIFI;
  if (/^(ww|ppp|rmnet|usb)/.test(name)) return NetworkStateType.CELLULAR;
  if (/^(tun|tap|wg|tailscale|zt)/.test(name)) return NetworkStateType.VPN;
  if (/^(bnep|bt)/.test(name)) return NetworkStateType.BLUETOOTH;
  return NetworkStateType.OTHER;
}

// A physical link outranks a tunnel riding on it, so moving between Wi-Fi and
// Ethernet reads as a new network even with a VPN up throughout.
const PRIORITY: readonly NetworkStateType[] = [
  NetworkStateType.ETHERNET,
  NetworkStateType.WIFI,
  NetworkStateType.CELLULAR,
  NetworkStateType.BLUETOOTH,
  NetworkStateType.VPN,
  NetworkStateType.OTHER,
];

export function readNetworkState(
  interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces(),
): NetworkState {
  const present = new Set<NetworkStateType>();
  for (const [name, addresses] of Object.entries(interfaces)) {
    if (HOST_ONLY.test(name)) continue;
    const usable = (addresses ?? []).some(
      (a) =>
        !a.internal && !(a.family === "IPv6" && a.address.startsWith("fe80:")),
    );
    if (usable) present.add(typeOfInterface(name));
  }
  const type = PRIORITY.find((t) => present.has(t));
  if (type === undefined) {
    return {
      type: NetworkStateType.NONE,
      isConnected: false,
      isInternetReachable: false,
    };
  }
  // A routable address is the most Node can see; whether a relay answers is
  // the relay pool's own question.
  return { type, isConnected: true, isInternetReachable: true };
}

function sameState(a: NetworkState, b: NetworkState): boolean {
  return (
    a.type === b.type &&
    a.isConnected === b.isConnected &&
    a.isInternetReachable === b.isInternetReachable
  );
}

const listeners = new Set<(state: NetworkState) => void>();
let timer: NodeJS.Timeout | null = null;
let last: NetworkState | null = null;

function poll(): void {
  const next = readNetworkState();
  if (last !== null && sameState(last, next)) return;
  last = next;
  for (const fn of listeners) fn(next);
}

export async function getNetworkStateAsync(): Promise<NetworkState> {
  return readNetworkState();
}

export function addNetworkStateListener(
  listener: (state: NetworkState) => void,
): NetworkStateSubscription {
  listeners.add(listener);
  if (timer === null) {
    last = readNetworkState();
    timer = setInterval(poll, POLL_MS);
    timer.unref();
  }
  return {
    remove: () => {
      listeners.delete(listener);
      if (listeners.size === 0 && timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
