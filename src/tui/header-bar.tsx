// The top line: who this node is and how it is reaching people.

import { Box, Text } from "ink";
import type { StatusView } from "../api/protocol";
import { sanitize } from "../commands/output";
import type { ConnectionState } from "./chat-screen-model";

interface HeaderBarProps {
  status: StatusView | null;
  connection: ConnectionState;
  color: boolean;
}

// One word for the radio's state; why it is down, and what to do, is the
// status line's.
function radioWord(status: StatusView): string {
  const bt = status.bluetooth;
  if (bt.problem === "off") return "Bluetooth off";
  if (bt.problem !== null) return "Bluetooth down";
  if (!bt.poweredOn) return "Bluetooth starting";
  return `Bluetooth ${String(bt.links)} ${bt.links === 1 ? "link" : "links"}`;
}

function internetWord(status: StatusView): string {
  const net = status.internet;
  if (!net.enabled) return "internet off";
  if (!net.online) return "offline";
  return net.relaysConnected ? "relays connected" : "connecting to relays";
}

export function HeaderBar({ status, connection, color }: HeaderBarProps) {
  const rest =
    status === null
      ? []
      : [
          internetWord(status),
          `${String(status.peersNearby)} nearby`,
          ...(status.roles.gateway ? ["gateway"] : []),
          ...(status.roles.bridge
            ? [status.roles.bridgeActive ? "bridged" : "bridge waiting"]
            : []),
        ];
  // Red marks only the part that is wrong; the rest reads as usual.
  const down = status !== null && status.bluetooth.problem !== null;
  const reconnecting = connection === "reconnecting";
  // One row, cut short rather than wrapped on a narrow terminal.
  return (
    <Box height={1} flexShrink={0} overflow="hidden">
      <Box flexShrink={0}>
        <Text bold wrap="truncate-end">
          {status === null ? "airhop" : sanitize(status.nickname)}
        </Text>
      </Box>
      <Text dimColor wrap="truncate-end">
        {status === null ? "" : `  ${status.peerID}`}
      </Text>
      <Box flexShrink={1} flexGrow={1} marginLeft={2}>
        {reconnecting ? (
          <Text color={color ? "yellow" : undefined} wrap="truncate-end">
            reconnecting…
          </Text>
        ) : status === null ? null : (
          <Text wrap="truncate-end">
            <Text color={color && down ? "red" : undefined}>
              {radioWord(status)}
            </Text>
            {rest.map((part) => ` · ${part}`).join("")}
          </Text>
        )}
      </Box>
    </Box>
  );
}
