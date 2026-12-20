// The WebSocket nostr-tools opens relays on: `ws`, with an incoming message
// capped and, under --socks5, every connection carried by a SOCKS5 proxy
// (a local Tor client, typically).
//
// Installed before the mesh builds its first relay pool, since a pool keeps
// the implementation it was built with. Node has a WebSocket of its own, but
// it bounds no incoming message and speaks no SOCKS.

import { useWebSocketImplementation } from "nostr-tools/pool";
import { SocksProxyAgent } from "socks-proxy-agent";
import WebSocket from "ws";
import { formatSocks5, type Socks5Endpoint } from "./socks5-address";

// The cap Airhop's iOS relay socket enforces. A relay frame past it is a
// relay misbehaving, not a message anyone could have sent.
const MAX_MESSAGE_BYTES = 1024 * 1024;
const HANDSHAKE_TIMEOUT_MS = 15_000;

export function installRelaySocket(socks5: Socks5Endpoint | null): void {
  // socks5h, not socks5: the proxy resolves relay names too, so no lookup
  // leaves this machine outside it.
  const agent =
    socks5 === null
      ? undefined
      : new SocksProxyAgent(`socks5h://${formatSocks5(socks5)}`);

  class RelaySocket extends WebSocket {
    constructor(url: string | URL) {
      super(url, {
        agent,
        maxPayload: MAX_MESSAGE_BYTES,
        handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
      });
      // A Node emitter throws an "error" nobody listens for, where a browser
      // WebSocket drops it. nostr-tools clears onerror before closing a socket
      // still connecting, which ws reports as an error, so this listener keeps
      // that from crashing the process. The relay's failure still reaches
      // onerror and onclose.
      this.on("error", () => {});
    }
  }

  // A nostr-tools setter, not a React hook.
  useWebSocketImplementation(RelaySocket);
}
