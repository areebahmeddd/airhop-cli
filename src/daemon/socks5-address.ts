// The --socks5 address: where a SOCKS5 proxy (a local Tor client, usually)
// listens.

export interface Socks5Endpoint {
  host: string;
  port: number;
}

// host:port, [v6]:port, or a bare host on Tor's port.
export function parseSocks5(value: string): Socks5Endpoint | null {
  const trimmed = value.trim();
  const bracketed = /^\[([0-9a-fA-F:.]+)\](?::(\d+))?$/.exec(trimmed);
  const plain = /^([A-Za-z0-9.-]+)(?::(\d+))?$/.exec(trimmed);
  const match = bracketed ?? plain;
  if (match === null) return null;
  const host = match[1];
  const port = match[2] === undefined ? 9050 : Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  return { host, port };
}

// The address back as text, a v6 host in brackets.
export function formatSocks5(endpoint: Socks5Endpoint): string {
  const host = endpoint.host.includes(":")
    ? `[${endpoint.host}]`
    : endpoint.host;
  return `${host}:${String(endpoint.port)}`;
}
