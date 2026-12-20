// The node itself: running it, what state it is in, who it is, what it does
// for others, and erasing it.

import type { Command } from "commander";
import { existsSync } from "node:fs";
import path from "node:path";
import type { ApiClient } from "../api/api-client";
import type {
  Presence,
  RelaysView,
  SettingsView,
  StatusView,
} from "../api/protocol";
import { DaemonUnreachableError } from "../api/rpc-client";
import { SYSTEM_SOCKET } from "../storage/data-paths";
import { action, withClient, type CommandContext } from "./context";
import { examples } from "./examples";
import { CommandError, ExitCode } from "./exit-codes";
import { formatAgo, RADIO_FIX, type Output } from "./output";
import { confirm } from "./prompt";
import { printQr } from "./qr-text";

const PRESENCES: readonly Presence[] = ["online", "away", "invisible"];
const TOGGLED_ROLES = ["gateway", "bridge"] as const;
type ToggledRole = (typeof TOGGLED_ROLES)[number];

function onOff(output: Output, value: boolean, on = "on", off = "off"): string {
  return value ? output.style("bold", on) : output.style("dim", off);
}

function printRelays(output: Output, relays: RelaysView): void {
  const label = (text: string): string => output.style("bold", text.padEnd(11));
  const list = (urls: string[]): string[] =>
    urls.length === 0 ? [output.style("dim", "none")] : urls;
  const [first, ...rest] = list(relays.custom);
  output.line(`${label("Your own")}${first}`);
  for (const url of rest) output.line(`${" ".repeat(11)}${url}`);
  output.line(
    `${label("Discovery")}${onOff(output, relays.discovery)}${output.style("dim", relays.discovery ? "  (relays near each location, beside your own)" : "  (only your own, for location channels)")}`,
  );
  const [dm, ...more] = list(relays.messageRelays);
  output.line(`${label("Messages")}${dm}`);
  for (const url of more) output.line(`${" ".repeat(11)}${url}`);
  output.line(
    `${label("Connected")}${onOff(output, relays.connected, "yes", "no")}`,
  );
}

function printStatus(output: Output, status: StatusView): void {
  const bt = status.bluetooth;
  const label = (text: string): string => output.style("bold", text.padEnd(10));
  output.line(`${output.style("bold", status.nickname)}  ${status.peerID}`);

  const radio: string[] = [];
  if (bt.problem !== null) radio.push(output.style("red", "down"));
  else {
    // Nothing is wrong yet, but the radio has not reported in.
    radio.push(
      bt.poweredOn ? onOff(output, true) : output.style("dim", "starting"),
    );
    if (bt.advertising) radio.push("advertising");
    if (bt.scanning) radio.push("scanning");
    radio.push(`${String(bt.links)} ${bt.links === 1 ? "link" : "links"}`);
  }
  const where = [bt.adapter, bt.address].filter((x) => x !== null).join(" ");
  output.line(
    `${label("Bluetooth")}${radio.join(", ")}${where === "" ? "" : `  (${where})`}`,
  );
  if (bt.problem !== null)
    output.line(`${" ".repeat(10)}${RADIO_FIX[bt.problem]}`);

  const net = status.internet;
  const internet: string[] = [onOff(output, net.enabled)];
  if (net.enabled) {
    internet.push(net.online ? "online" : output.style("yellow", "offline"));
    internet.push(net.relaysConnected ? "relays connected" : "no relay yet");
  }
  if (net.socks5 !== null) internet.push(`through SOCKS5 ${net.socks5}`);
  output.line(`${label("Internet")}${internet.join(", ")}`);

  const roles = status.roles;
  const bridge = roles.bridge
    ? `bridge ${roles.bridgeActive ? "on, linked" : output.style("yellow", "on, waiting")}`
    : `bridge ${output.style("dim", "off")}`;
  output.line(
    `${label("Roles")}relay ${onOff(output, roles.relay)}, courier ${onOff(output, roles.courier)}, gateway ${onOff(output, roles.gateway)}, ${bridge}`,
  );
  output.line(
    `${label("Location")}${
      status.location === null
        ? output.style("dim", "not set (airhop location set)")
        : `${status.location.geohash}  (${status.location.lat.toFixed(5)}, ${status.location.lng.toFixed(5)})`
    }`,
  );
  output.line(`${label("Presence")}${status.presence}`);
  output.line(
    `${label("Peers")}${String(status.peersNearby)} nearby, ${String(status.peersDirect)} linked directly`,
  );
  output.line(`${label("Unread")}${String(status.unread)}`);
  output.line(
    `${label("Daemon")}PID ${String(status.pid)}, started ${formatAgo(status.startedAtMs)}, airhop-cli ${status.version} on Airhop ${status.airhopVersion}`,
  );
  output.line(`${label("Data")}${status.dataDir}`);
  if (status.wipeIncomplete) {
    output.line(
      output.style("red", "A wipe did not finish; run airhop wipe again"),
    );
  }
}

// `role --json`, the same shape whichever verb printed it.
function roles(
  settings: SettingsView,
): Record<"relay" | "courier" | ToggledRole, boolean> {
  return {
    relay: true,
    courier: true,
    gateway: settings.gateway,
    bridge: settings.bridge,
  };
}

function printSettings(output: Output, settings: SettingsView): void {
  output.line(`relay     ${onOff(output, true, "always on")}`);
  output.line(`courier   ${onOff(output, true, "always on")}`);
  output.line(`gateway   ${onOff(output, settings.gateway)}`);
  output.line(`bridge    ${onOff(output, settings.bridge)}`);
  if (settings.bridge && settings.location === null) {
    output.note(
      "The bridge finds its area from the node's location: airhop location set",
    );
  }
  if ((settings.gateway || settings.bridge) && !settings.internet) {
    output.note("Gateway and bridge need the internet: airhop internet enable");
  }
}

// "37.7749,-122.4194", "37.7749, -122.4194" or "37.7749 -122.4194".
function parseCoordinates(text: string): { lat: number; lng: number } | null {
  const match = /^\s*(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(
    text,
  );
  if (match === null) return null;
  return { lat: Number(match[1]), lng: Number(match[2]) };
}

async function runDaemon(context: CommandContext): Promise<void> {
  const { startDaemon, stopOnSignals } = await import("../daemon/daemon");
  const { WipeFinishedError } = await import("../daemon/node-host");
  let daemon;
  try {
    daemon = await startDaemon({
      dataDir: context.dataDir,
      adapter: context.adapter,
      socks5: context.socks5,
      socketPath: context.socketPath,
      sharedSocket: context.sharedSocket,
    });
  } catch (error) {
    // Exits 0, which leaves a service down, as `airhop wipe` does.
    if (!(error instanceof WipeFinishedError)) throw error;
    context.output.note(error.message);
    return;
  }
  stopOnSignals(daemon);
  const node = daemon.node;
  context.output.note(
    `airhop daemon running as ${node.nickname} (${node.peerID}), listening on ${daemon.socketPath}`,
  );
  const how = await daemon.done;
  context.output.note(
    how === "wiped"
      ? "airhop daemon wiped and stopped"
      : "airhop daemon stopped",
  );
}

async function wipe(context: CommandContext, yes: boolean): Promise<void> {
  let client;
  try {
    client = await context.connectOwn();
  } catch (error) {
    if (!(error instanceof DaemonUnreachableError) || error.permissionDenied)
      throw error;
    client = null;
  }

  if (client !== null) {
    try {
      const status = await client.call("status", {});
      // With another data directory named, the node that answered is not the
      // one to wipe (see stopOwn), and the named one is wiped from its files
      // instead.
      const other =
        context.dataDirNamed &&
        path.resolve(context.dataDir) !== path.resolve(status.dataDir);
      if (!other) {
        const sure = await confirm(
          `Erase ${status.nickname}'s identity, keys, chats and files in ${status.dataDir}? This cannot be undone.`,
          yes,
        );
        if (!sure)
          throw new CommandError("Nothing was wiped", ExitCode.Failure);
        const result = await client.call("wipe", { confirm: true });
        report(context, result.keysDestroyed, status.dataDir);
        return;
      }
    } finally {
      client.close();
    }
  }

  if (!existsSync(context.dataDir)) {
    // On a Pi the node is usually the service's, not this user's: a panic
    // command must not read as done when it touched nothing.
    if (existsSync(SYSTEM_SOCKET) && !context.dataDirNamed) {
      throw new CommandError(
        `Nothing to wipe in ${context.dataDir}; for the service's node, run airhop wipe -s ${SYSTEM_SOCKET}`,
      );
    }
    context.output.note(`Nothing to wipe: ${context.dataDir} does not exist`);
    return;
  }
  const sure = await confirm(
    `Erase the identity, keys, chats and files in ${context.dataDir}? This cannot be undone.`,
    yes,
  );
  if (!sure) throw new CommandError("Nothing was wiped", ExitCode.Failure);
  const { wipeOffline } = await import("../daemon/node-host");
  const result = await wipeOffline({
    dataDir: context.dataDir,
    adapter: context.adapter,
    socks5: null,
  });
  report(context, result.keysDestroyed, context.dataDir);
}

// The socket is the same for every data directory under one runtime directory,
// so with another one named, the node that answered is not the one to stop.
async function stopOwn(
  context: CommandContext,
  client: ApiClient,
): Promise<{ stopping: true }> {
  if (context.dataDirNamed) {
    const status = await client.call("status", {});
    if (path.resolve(context.dataDir) !== path.resolve(status.dataDir)) {
      throw new CommandError(
        `No airhop daemon is running for ${context.dataDir}; name its socket with -s`,
        ExitCode.NoDaemon,
      );
    }
  }
  return client.call("shutdown", {});
}

function report(
  context: CommandContext,
  keysDestroyed: boolean,
  dataDir: string,
): void {
  if (context.output.json) {
    context.output.data({ wiped: true, keysDestroyed, dataDir });
  } else {
    context.output.note(`Wiped ${dataDir}`);
  }
  if (!keysDestroyed) {
    throw new CommandError(
      "Some keys could not be deleted; run airhop wipe again",
    );
  }
}

export function registerNodeCommands(program: Command): void {
  const daemon = program
    .command("daemon")
    .description("run the node in the foreground, or stop the one running");
  examples(
    daemon
      .command("run", { isDefault: true })
      .description("run the node in the foreground; the default")
      .action(action(async (context) => runDaemon(context))),
    [
      "airhop daemon",
      "airhop daemon --socks5 127.0.0.1:9050   # internet through Tor",
      "AIRHOP_LOG_LEVEL=info airhop daemon",
    ],
  );
  daemon
    .command("stop")
    .description("ask the running daemon to stop")
    .action(
      action(async (context) => {
        const client = await context.connectOwn();
        const result = await stopOwn(context, client).finally(() =>
          client.close(),
        );
        if (context.output.json) context.output.data(result);
        else context.output.note("Stopping");
      }),
    );

  examples(
    program
      .command("status")
      .description("radio, internet, roles, peers and unread, at a glance")
      .action(
        action(async (context) => {
          const status = await withClient(context, (client) =>
            client.call("status", {}),
          );
          if (context.output.json) context.output.data(status);
          else printStatus(context.output, status);
        }),
      ),
    ["airhop status", "airhop status --json | jq .bluetooth"],
  );

  examples(
    program
      .command("id")
      .description(
        "this node's name, peer ID, fingerprint, safety words and contact code",
      )
      .option("--qr", "draw the contact code as a QR code a phone can scan")
      .option(
        "--invert",
        "draw the QR code dark on light, for a light terminal",
      )
      .action(
        action(async (context, options) => {
          const id = await withClient(context, (client) =>
            client.call("identity", {}),
          );
          const { output } = context;
          if (output.json) {
            output.data(id);
            return;
          }
          if (options.qr === true) {
            printQr(output, id.contactCode, options.invert === true);
            output.line();
          }
          output.line(`Name          ${id.nickname}`);
          output.line(`Peer ID       ${id.peerID}`);
          output.line(`Fingerprint   ${id.keyFingerprint}`);
          output.line(`Safety words  ${id.safetyWords.join(" ")}`);
          output.line(`Contact code  ${id.contactCode}`);
        }),
      ),
    ["airhop id", "airhop id --qr", "airhop id --json | jq -r .contactCode"],
  );

  const role = program
    .command("role")
    .description(
      "what this node does for others: relay, courier, gateway, bridge",
    );
  role
    .command("list", { isDefault: true })
    .description("show each role")
    .action(
      action(async (context) => {
        const settings = await withClient(context, (client) =>
          client.call("settings", {}),
        );
        if (context.output.json) context.output.data(roles(settings));
        else printSettings(context.output, settings);
      }),
    );
  for (const [verb, value] of [
    ["enable", true],
    ["disable", false],
  ] as const) {
    examples(
      role
        .command(`${verb} <role>`)
        .description(
          verb === "enable"
            ? "enable gateway (lends this node's internet to phones nearby) or bridge (links this area's #bluetooth with another over the internet)"
            : "disable gateway or bridge",
        )
        .action(
          action(async (context, _options, name: string) => {
            if (name === "relay" || name === "courier") {
              throw new CommandError(
                `A node always ${name === "relay" ? "relays" : "carries mail"}; there is nothing to ${verb}`,
                ExitCode.Usage,
              );
            }
            if (!(TOGGLED_ROLES as readonly string[]).includes(name)) {
              throw new CommandError(
                `No role ${name}; use gateway or bridge`,
                ExitCode.Usage,
              );
            }
            const settings = await withClient(context, (client) =>
              client.call("updateSettings", { [name as ToggledRole]: value }),
            );
            if (context.output.json) context.output.data(roles(settings));
            else printSettings(context.output, settings);
          }),
        ),
      [`airhop role ${verb} gateway`, `airhop role ${verb} bridge`],
    );
  }

  const internet = program
    .command("internet")
    .description("reach past Bluetooth over Nostr relays, or stay on the mesh");
  for (const [verb, value] of [
    ["enable", true],
    ["disable", false],
  ] as const) {
    internet
      .command(verb)
      .description(
        value ? "use the internet when there is one" : "Bluetooth only",
      )
      .action(
        action(async (context) => {
          const settings = await withClient(context, (client) =>
            client.call("updateSettings", { internet: value }),
          );
          if (context.output.json) context.output.data(settings);
          else
            context.output.note(`Internet ${settings.internet ? "on" : "off"}`);
        }),
      );
  }

  const relay = program
    .command("relay")
    .description("the Nostr relays this node reaches people through");
  relay
    .command("list", { isDefault: true })
    .description("show the relays: your own, discovery, and where DMs go")
    .action(
      action(async (context) => {
        const relays = await withClient(context, (client) =>
          client.call("relays", {}),
        );
        if (context.output.json) context.output.data(relays);
        else printRelays(context.output, relays);
      }),
    );
  examples(
    relay
      .command("add <url>")
      .description(
        "add a relay of your own, for location channels and the bridge",
      )
      .action(
        action(async (context, _options, url: string) => {
          const relays = await withClient(context, (client) =>
            client.call("updateRelays", { add: url }),
          );
          if (context.output.json) context.output.data(relays);
          else printRelays(context.output, relays);
        }),
      ),
    ["airhop relay add wss://relay.example.com"],
  );
  relay
    .command("remove <url>")
    .description(
      "remove a relay of your own; removing the last turns discovery back on",
    )
    .action(
      action(async (context, _options, url: string) => {
        const relays = await withClient(context, (client) =>
          client.call("updateRelays", { remove: url }),
        );
        if (context.output.json) context.output.data(relays);
        else printRelays(context.output, relays);
      }),
    );
  const discovery = relay
    .command("discovery")
    .description(
      "whether location channels also use the relays found near them",
    );
  for (const [verb, value] of [
    ["enable", true],
    ["disable", false],
  ] as const) {
    discovery
      .command(verb)
      .description(
        value
          ? "use the relays found near each location, beside your own"
          : "use only your own relays, which reaches fewer people",
      )
      .action(
        action(async (context) => {
          const relays = await withClient(context, (client) =>
            client.call("updateRelays", { discovery: value }),
          );
          if (context.output.json) context.output.data(relays);
          else printRelays(context.output, relays);
        }),
      );
  }

  const presence = program
    .command("presence")
    .description("how this node shows to others: online, away or invisible");
  presence
    .command("show", { isDefault: true })
    .description("show the current presence")
    .action(
      action(async (context) => {
        const settings = await withClient(context, (client) =>
          client.call("settings", {}),
        );
        if (context.output.json)
          context.output.data({ presence: settings.presence });
        else context.output.line(settings.presence);
      }),
    );
  examples(
    presence
      .command("set <presence>")
      .description(
        "online, invisible (no advertising) or away (stops the mesh and the gateway)",
      )
      .action(
        action(async (context, _options, value: string) => {
          if (!(PRESENCES as readonly string[]).includes(value)) {
            throw new CommandError(
              "Presence is online, away or invisible",
              ExitCode.Usage,
            );
          }
          const settings = await withClient(context, (client) =>
            client.call("updateSettings", { presence: value as Presence }),
          );
          if (context.output.json)
            context.output.data({ presence: settings.presence });
          else context.output.note(`Presence ${settings.presence}`);
        }),
      ),
    ["airhop presence set away"],
  );

  const location = program
    .command("location")
    .description(
      "where this node stands, for location channels and the bridge",
    );
  location
    .command("show", { isDefault: true })
    .description("show the location set")
    .action(
      action(async (context) => {
        const settings = await withClient(context, (client) =>
          client.call("settings", {}),
        );
        if (context.output.json)
          context.output.data({ location: settings.location });
        else if (settings.location === null) context.output.line("not set");
        else {
          const l = settings.location;
          context.output.line(
            `${l.geohash}  (${l.lat.toFixed(5)}, ${l.lng.toFixed(5)})`,
          );
        }
      }),
    );
  examples(
    location
      .command("set <place...>")
      .description(
        "latitude,longitude or a geohash; only the cell's geohash ever leaves the node",
      )
      .action(
        action(async (context, _options, words: unknown) => {
          // Variadic so `-33.86 151.21` arrives as two negative numbers rather
          // than one argument that looks like an option.
          const place = (words as string[]).join(" ");
          const coordinates = parseCoordinates(place);
          const settings = await withClient(context, (client) =>
            client.call("updateSettings", {
              location: coordinates ?? { geohash: place },
            }),
          );
          const l = settings.location;
          if (context.output.json) context.output.data({ location: l });
          else if (l !== null)
            context.output.note(`Location set to ${l.geohash}`);
        }),
      ),
    [
      "airhop location set 37.7749,-122.4194",
      "airhop location set -33.8688 151.2093",
      "airhop location set 9q8yyk",
    ],
  );
  location
    .command("clear")
    .description(
      "forget the location; named location channels go Bluetooth only",
    )
    .action(
      action(async (context) => {
        const settings = await withClient(context, (client) =>
          client.call("updateSettings", { location: null }),
        );
        if (context.output.json)
          context.output.data({ location: settings.location });
        else context.output.note("Location cleared");
      }),
    );

  examples(
    program
      .command("wipe")
      .description("erase this node's identity, keys, chats and files")
      .option("-y, --yes", "do not ask first")
      .action(
        action(async (context, options) => wipe(context, options.yes === true)),
      ),
    ["airhop wipe", "airhop wipe --yes"],
  );
}
