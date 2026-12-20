import { describe, expect, it } from "vitest";
import { parseSocks5 } from "../../src/daemon/socks5-address";

describe("parseSocks5", () => {
  it("reads host:port, a bracketed IPv6 address, and a bare host on Tor's port", () => {
    expect(parseSocks5("127.0.0.1:9050")).toEqual({
      host: "127.0.0.1",
      port: 9050,
    });
    expect(parseSocks5("[::1]:9150")).toEqual({ host: "::1", port: 9150 });
    expect(parseSocks5("localhost")).toEqual({ host: "localhost", port: 9050 });
    expect(parseSocks5("host:0")).toBeNull();
    expect(parseSocks5("a b")).toBeNull();
  });
});
