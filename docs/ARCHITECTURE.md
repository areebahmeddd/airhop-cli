# Architecture

airhop-cli is Airhop's mesh, unchanged, running under Node on Linux. Airhop's TypeScript already holds every protocol decision (the wire format, Noise, the ratchet, routing, gossip sync, courier mail, Nostr), and its native modules only move raw bytes. So the CLI replaces the native side and the React Native runtime, and reuses everything above them.

```text
airhop (chat screen)      airhop chat send ...      airhop status --json
          │                         │                         │
          └─────────────────────────┼─────────────────────────┘
             Unix socket, JSON-RPC 2.0, one message per line
                                    │
┌───────────────────────────────────┴──────────────────────────────────┐
│ airhop daemon                                                        │
│                                                                      │
│   src/daemon     handlers, views, event feed, downloads              │
│   airhop/src     Airhop's services, stores and core, unchanged       │
│   shims/         react-native, MMKV and Expo, for Node               │
│   src/radio      NativeAirhopBLE over BlueZ                          │
│   src/storage    KV partitions, key file, data paths                 │
└─────────────┬─────────────────────────────────────────┬──────────────┘
              │                                         │
 BlueZ over the system D-Bus              Nostr relays over WebSocket,
 (Bluetooth LE, both roles)               optionally through SOCKS5
```

## Reusing Airhop

Airhop is the `airhop` git submodule, pinned to a release tag. Nothing under it is edited, and nothing in this repository reaches outside its own folder: the build fails if the bundle pulls in a file from anywhere else.

`scripts/aliases.mjs` is the one module map, used by the esbuild bundle and by Vitest. It reads Airhop's path aliases (`@core/*`, `@services/*` and the rest) from Airhop's own `tsconfig.json`, so a new alias in an Airhop release needs no edit here, and it maps each React Native or Expo package to a Node module in `shims/`. `tsconfig.json` mirrors the map for the type checker, and a test fails if the two disagree.

| Shim                                                                 | Stands in for                                                                                   |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `react-native`                                                       | Platform (reports `android`), AppState (always active), the event emitters, TurboModuleRegistry |
| `react-native-mmkv`                                                  | One JSON file per partition, through `src/storage/kv-store.ts`                                  |
| `expo-secure-store`                                                  | The key file, through `src/storage/keychain-file.ts`                                            |
| `expo-file-system`                                                   | `File`, `Directory` and `Paths` over `node:fs`, rooted in the data directory                    |
| `expo-network`                                                       | The kernel's interface list, polled while anyone listens                                        |
| `expo-location`                                                      | The location set with `airhop location set`, or denied when none is                             |
| `expo-localization`                                                  | English, always                                                                                 |
| `expo-notifications`, `expo-audio`, `expo-haptics`, `expo-clipboard` | Accepted and ignored: the node has no shade, speaker, motor or clipboard                        |
| `react-devtools-core`                                                | Nothing: Ink imports it only in development                                                     |

Airhop looks up its native modules by name when a bridge spec loads. `shims/native-registry.ts` answers for `AirhopBLE` with the BlueZ radio and returns null for the rest (Wi-Fi Aware, LAN, voice, video, Tor and the app module), which Airhop already reads as a platform without them.

Airhop's stores open their partitions and its specs resolve their modules the moment they are imported. So the CLI configures storage and registers the radio first, then loads Airhop through a dynamic import (`src/daemon/node-host.ts`). `src/daemon/mesh-runtime.ts` then starts the mesh the way Airhop's own boot start does, minus what belongs to a phone.

Moving to a new Airhop release is a submodule bump to its tag followed by `npm run check`. A shim that lacks something the new release calls shows up as a type error or a failing test. A stand-in that cannot be written without changing Airhop waits for that change in Airhop rather than being worked around.

## Storage

The data directory is `$XDG_DATA_HOME/airhop`, or the `StateDirectory` systemd hands the service. Its `kv/` folder holds one JSON file per store partition, with the synchronous handle MMKV gives Airhop. A partition lives in memory and is written atomically (temporary file, fsync, rename) a moment after its first unsaved change, and every partition is written on any orderly exit.

Every secret Airhop's keychain registry names lives in `keychain.json`, mode 0600. The node refuses to read it if other users can.

A wipe runs Airhop's panic wipe, which deletes every registry entry, and then deletes the data directory:

- Airhop's wipe marker is on disk before the first destructive step, and goes with the stores, which are erased last. After a wipe killed partway, the next start finds the marker, finishes the wipe the same way and exits 0 rather than coming up as a new identity.
- A store file too damaged to load does not stop `airhop wipe`, which then erases the directory without Airhop's stores.

`daemon.lock` makes one process the owner of a data directory: a daemon, or a chat screen that started the mesh itself.

## The Radio

`src/radio/bluez-ble-module.ts` fills Airhop's `NativeAirhopBLE` contract from BlueZ over the system D-Bus, with `@particle/dbus-next`, which is plain JavaScript. It runs both roles at once, as a phone does: it scans and dials as a central, and serves and advertises Airhop's GATT service as a peripheral. The service UUID arrives from Airhop with each start. The characteristic UUID, which Airhop's TypeScript never names, is repeated here and checked by a test against Airhop's Android and iOS sources.

It keeps the Android module's contract: link IDs (`c:` plus the address for a link this node dialed, `p:` for one that dialed it), error codes, write queue limits and connection guards. Airhop's TypeScript cannot tell it from a phone. Where BlueZ differs:

- BlueZ never says which central subscribed, so a central is linked on its first write, its announce.
- BlueZ notifies every subscribed central at once, so `notify-fanout.ts` sends a broadcast once rather than once per link.
- BlueZ cuts each notification to its central's MTU, which it passes with every write. A link a central dialed therefore reports that MTU less the ATT header as its `maxFrame`, or 20 (the default MTU's) when BlueZ passes none, and Airhop sizes fragments to fit.
- A link this node dialed takes long writes and reports no `maxFrame`, which Airhop reads as 512.
- BlueZ reassembles long writes, so every write that reaches the server is one whole frame.
- Discovery runs without a UUID filter, and devices are matched by advertised UUID or service data.
- A dial goes connect, then services resolved, then subscribe. A write goes as a command when it fits the MTU and as a request otherwise.
- The central role holds up to 6 links. A link found dead is disconnected and its device removed from BlueZ, so the device list stays bounded on a long run.
- BlueZ can drop the advertisement on its own, as an adapter reset does. The module raises `advertiseFailed`, the event the Android module raises when advertising fails, and Airhop advertises again.
- Signals count only from BlueZ's own connection on the bus, and owner changes only from the bus itself, so another local process cannot fake a device, a write or a power change.
- Timings use the monotonic clock: a Pi has no real-time clock, and its wall clock jumps when the network sets it.

To Airhop, a missing adapter, a stopped BlueZ and Bluetooth switched off all read as the radio being off; `airhop status` and the chat screen say which it is and how to fix it. The node keeps running for its internet roles until the radio comes back. An adapter without the GATT or advertising manager reads as unsupported, Airhop's signal to scan without advertising.

## The Daemon and Its Socket

`airhop daemon` owns the radio, the identity and the stores. Clients reach it over a Unix socket speaking JSON-RPC 2.0, one message per line; `src/api/protocol.ts` lists every method, its parameters, its result and the events. A client opens with `hello` and gets the API version back, so a client and daemon from different releases fail clearly rather than oddly.

The socket is `$XDG_RUNTIME_DIR/airhop/airhop.sock` for a user (in the data directory when there is no runtime directory, as over some SSH logins), or `/run/airhop/airhop.sock` for the service. Nothing listens on a network. Access is decided by file permissions: a user's socket directory is 0700, and the service's is 0750, open to the `airhop` group. A client tries its own socket first, then the service's; `wipe` and `daemon stop` act only on its own.

A client that subscribes gets events:

- each new message, and each message whose status or content changed
- each message the node let go of: a disappearing message, a deletion, the per-chat trim
- coarse "read me again" signals for the chat list, peers and node state, coalesced so a busy room does not become a busy socket
- the daemon stopping or being wiped

`airhop` with no daemon running starts the mesh in its own process and opens the same socket, so commands from other shells still work while the screen is open. The mesh stops when the screen closes.

## The Clients

Commands (`src/commands/`) are built with commander as nouns and verbs. They import only the protocol types and the RPC client, never Airhop's code, so each loads quickly. Data goes to stdout, as text or with `--json` as JSON; diagnostics go to stderr; exit codes are in `src/commands/exit-codes.ts`.

The chat screen (`src/tui/`) is Ink and React, with its own components for the header, chat list, thread, composer, find bar and status line. `chat-screen-model.ts` holds all of its state and talks to the daemon; the components only draw it, so the model is tested without a terminal. Ink's own hooks do the terminal's part: `useWindowSize` for resizes, `usePaste` for bracketed paste, and `useCursor` to put the terminal's real cursor in the composer, so it shows with color off and an input method composes at it.

The thread is wrapped into rows before it is drawn, so it scrolls by row and a message taller than the pane still reads in full. Widths are measured in terminal columns, so wide characters and emoji never push a row past the edge, and text from the mesh is stripped of control characters and bidirectional overrides before it is drawn.

The terminal's bell stands in for the app's haptic, on Airhop's rules for an app in use: it rings for a message in another chat, unless that chat is muted or the message is replayed public history, and at most once in Airhop's 3-second cooldown.

## The Bundle and the Executables

`scripts/build.mjs` bundles the CLI, Airhop and every dependency into one ES module, `dist/airhop.mjs`, which is what npm installs. It is an ES module because Ink's renderer uses top-level await. `dist/THIRD-PARTY-NOTICES.txt` carries the license of everything bundled.

A few optional packages stay external and are absent on purpose:

- `bufferutil` and `utf-8-validate`, the WebSocket library's native speedups, and `supports-color`, the debug package's color probe. Each is loaded inside a `try`.
- `x11`, dbus-next's discovery of a session bus, which the system bus never reaches.

`scripts/sea.mjs` builds a single executable from the bundle with Node 26's `--build-sea`, which a single executable with an ES module main needs. Each architecture is built on a runner of that architecture, so the V8 code cache can be included. `scripts/deb.mjs` packages the executable with the systemd unit and the sysusers entry.

## Choices Beyond Airhop's

- **Platform reports `android`.** Airhop gates the Android-only Bluetooth events on it, and the BlueZ radio keeps the Android module's contract.
- **English only.** The commands and screens are English, and so are the rows Airhop writes through its catalog, since the localization shim reports English. A terminal also draws right-to-left text left to right.
- **Reading does not mark read.** `airhop chat read` leaves the unread count alone unless given `--mark-read`, since marking a DM read sends read receipts. Opening a chat in the chat screen marks it once it has stayed open for a second, as opening a chat in the app does, so moving through the list on the way to another sends nothing.
- **Over-long text is never cut.** `chat send` refuses a message over its chat's limit and names the limit: the wire budget in DMs, the length past which receivers hide a message as spam in public rooms, and the app composer's 2000 characters in private channels and groups. The chat screen's composer counts against the same limit and, like the app's, takes no more once it is reached.
- **Received files are copied out.** Airhop keeps attachments in its cache under names of its own; the node copies each into `downloads/` under the file name the sender gave.
  - A saved file goes with its message, so a disappearing message takes its file along, and after Airhop's media retention, a week by default. Expired media is swept at start and every 12 hours, as the app sweeps on each return to the foreground.
  - The folder holds at most Airhop's received-media quota, the oldest going first.
  - Files put there by hand are never touched.
- **Internet media is not fetched.** Airhop downloads a photo or voice note sent over the internet through React Native's `XMLHttpRequest`, which Node lacks. It shows as its name and size, and the marker's URL and key reach no client.
- **A fixed location.** A Pi has no GPS, so `airhop location set` gives the node one through the `expo-location` shim. Without one, Airhop behaves as on a phone that denied location.
- **No nickname command.** Airhop derives a node's name from its peer ID, as the app does; `airhop contact rename` names other people locally.
- **Unhandled rejections are warnings; uncaught exceptions write the stores out and exit.** A relay that drops mid-handshake should not take the node down, and a real fault should not lose the last few seconds of chat.
