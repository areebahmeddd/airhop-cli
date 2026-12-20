import { describe, expect, it } from "vitest";
import { NetworkStateType, readNetworkState } from "../../shims/expo-network";

describe("expo-network", () => {
  const address = (
    a: string,
    family: "IPv4" | "IPv6" = "IPv4",
    internal = false,
  ) => ({
    address: a,
    family,
    internal,
    netmask: "",
    mac: "",
    cidr: null,
    ...(family === "IPv6" ? { scopeid: 0 } : {}),
  });

  it("reads no network from loopback and link-local addresses alone", () => {
    const state = readNetworkState({
      lo: [address("127.0.0.1", "IPv4", true)],
      eth0: [address("fe80::1", "IPv6")],
    } as never);
    expect(state.isConnected).toBe(false);
    expect(state.type).toBe(NetworkStateType.NONE);
  });

  it("does not count a container bridge as a way out", () => {
    const state = readNetworkState({
      docker0: [address("172.17.0.1")],
      veth1a2b3c: [address("fe80::2", "IPv6")],
      "br-0f9e8d": [address("172.18.0.1")],
    } as never);
    expect(state.isConnected).toBe(false);
  });

  it("names the physical link ahead of a tunnel over it", () => {
    const state = readNetworkState({
      wg0: [address("10.0.0.2")],
      wlan0: [address("192.168.1.5")],
    } as never);
    expect(state.isConnected).toBe(true);
    expect(state.type).toBe(NetworkStateType.WIFI);
  });
});
