# Airhop CLI

<p>
  <a href="https://www.npmjs.com/package/airhop-cli"><img src="https://img.shields.io/npm/v/airhop-cli?style=flat-square" alt="npm" /></a>
  <a href="https://github.com/areebahmeddd/airhop-cli/releases"><img src="https://img.shields.io/github/v/release/areebahmeddd/airhop-cli?style=flat-square" alt="Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="License" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/node/v/airhop-cli?style=flat-square" alt="Node" /></a>
  <a href="https://github.com/areebahmeddd/airhop-cli/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/areebahmeddd/airhop-cli/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://codecov.io/gh/areebahmeddd/airhop-cli"><img src="https://img.shields.io/codecov/c/github/areebahmeddd/airhop-cli?style=flat-square" alt="Coverage" /></a>
  <a href="https://securityscorecards.dev/viewer/?uri=github.com/areebahmeddd/airhop-cli"><img src="https://api.securityscorecards.dev/projects/github.com/areebahmeddd/airhop-cli/badge?style=flat-square" alt="OpenSSF Scorecard" /></a>
</p>

A mesh node and terminal client for [Airhop](https://github.com/areebahmeddd/airhop) on Linux and Raspberry Pi. It joins the Bluetooth mesh of the phones nearby, relays their packets, holds their offline mail, and reaches people beyond Bluetooth range over Nostr.

It runs [Airhop's protocol](https://github.com/areebahmeddd/airhop/blob/main/docs/spec/PROTOCOLS.md) code, so the phones see one more peer, and the private messages it carries stay end-to-end encrypted. On a machine with internet, it can also act as the gateway or the bridge for the phones around it.

![airhop starting, then chatting in #bluetooth, joining a location channel with /join and opening a DM with /dm](docs/images/demo.gif)

## What It Does

| Feature  | Description                                                                                                                           |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Identity | A nickname, fingerprint, safety words and a contact code drawn as a QR code a phone can scan                                          |
| Chats    | The public `#bluetooth` room, location channels, private channels, private groups, and DMs, over Nostr when out of Bluetooth range    |
| Files    | Sends any file up to 1 MiB. Received files, photos and voice notes are saved to `downloads/`                                          |
| Roles    | Every node relays and carries mail. Gateway lends its internet to phones nearby, and bridge links this area's `#bluetooth` to another |
| Safety   | Blocking, contacts verified by safety words, and `airhop wipe` to erase the node                                                      |

## What Stays on the Phone

Some of the app's features are for a phone. The node handles them like this:

| Feature                                     | On the node                                                             |
| ------------------------------------------- | ----------------------------------------------------------------------- |
| Push-to-talk                                | Relayed for others, and the voice note sent with each burst is saved    |
| Live video                                  | Relayed for others, and shown as one line                               |
| Rings                                       | Refused, as the app refuses one from someone it has not allowed to ring |
| Wi-Fi Aware and LAN links                   | Bluetooth and the internet only                                         |
| Built-in Tor                                | The system's Tor, through `--socks5` ([Configuration](#configuration))  |
| Disappearing timers                         | Set from the other side, and followed on the node                       |
| Forwarding and retry                        | None. Send a failed message again to retry it                           |
| The Cashu wallet and moving to a new device | None                                                                    |
| Languages                                   | English only                                                            |

## Requirements

| Requirement | Version                                                                              |
| ----------- | ------------------------------------------------------------------------------------ |
| Linux       | x64 or arm64, including a Raspberry Pi 3, 4, 5 or Zero 2 W on 64-bit Raspberry Pi OS |
| BlueZ       | 5.80+, running, with a Bluetooth LE adapter                                          |
| Node        | 24+, for the npm package only (the executable and the `.deb` carry their own)        |

BlueZ 5.80 ships with Debian 13, Raspberry Pi OS Trixie and Ubuntu 26.04, so those and newer releases take the `.deb` as they are.

## Getting Started

Pick one of the two ways below, and [verify the download](SECURITY.md#verifying-a-release) before installing it.

### With the .deb, as a Service

For a node that stays up, such as a Pi left running for the phones around it. The node runs in the background from boot and comes back after a crash, and you open the chat screen when you want it.

1. Download `airhop-cli_<version>_arm64.deb` (or `_amd64.deb` on a PC) from the [releases](https://github.com/areebahmeddd/airhop-cli/releases) page and install it. The service starts at once.

   ```bash
   sudo apt install ./airhop-cli_*.deb
   ```

2. Join the `airhop` group so your commands reach the service, then log out and back in.

   ```bash
   sudo usermod -aG airhop $USER
   ```

3. Open the chat screen.

   ```bash
   airhop
   ```

### With the Executable or npm, as Yourself

For trying it out, or a laptop. The node runs under your own account, only while the chat screen or the daemon is open.

1. Install the single executable or the npm package.

   ```bash
   # The single executable (airhop-linux-x64 on a PC)
   curl -fLO https://github.com/areebahmeddd/airhop-cli/releases/latest/download/airhop-linux-arm64
   sudo install -m 0755 airhop-linux-arm64 /usr/local/bin/airhop
   ```

   ```bash
   # Or the npm package, on Node 24+
   npm install -g airhop-cli
   ```

2. Join the `bluetooth` group so the node can use the radio, then log out and back in.

   ```bash
   sudo usermod -aG bluetooth $USER
   ```

3. Open the chat screen. The first start creates the node's identity.

   ```bash
   airhop
   ```

> [!TIP]
> To keep the node up after the screen closes, run `airhop daemon` in a shell of its own first. The chat screen and every command, over SSH too, then connect to it, and come and go without taking the node down.

## The Chat Screen

The composer's prompt names the open chat and its kind (public, location, teleported, private, direct or group), in green when it is end-to-end encrypted. A blue ✓ marks a verified contact. A chat counts as read once it has stayed open for a second, so moving past one sends no read receipts.

| Key                        | Does                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| Up, Down, Ctrl+P/N         | Switch chats                                                                              |
| Page Up, Page Down         | Scroll the open chat                                                                      |
| Ctrl+R                     | Find in the open chat: Ctrl+R or Up for older, Down for newer, Enter stays, Esc goes back |
| Enter                      | Send                                                                                      |
| Tab, Shift+Tab             | Complete a command or a name, then cycle the matches                                      |
| Right, at the line's end   | Accept the completion hint                                                                |
| Ctrl+A/E, Ctrl+W, Ctrl+U/K | Line editing, as in a shell                                                               |
| Esc                        | Dismiss a notice                                                                          |
| Ctrl+C                     | Quit                                                                                      |

| Command                       | Does                                             |
| ----------------------------- | ------------------------------------------------ |
| `/join <link or geohash>`     | Join a private channel or a location channel     |
| `/dm <peer>`                  | Open a direct message                            |
| `/file <path>`                | Send a file into the open chat                   |
| `/leave`                      | Leave the open channel or group, or close the DM |
| `/hug <name>`, `/slap <name>` | Send a hug or a slap                             |
| `/help`, `/quit`              | Help, and quit                                   |

## Commands

Every command takes `--help`, and `--json` for scripts. A few to start with:

```bash
airhop status                      # radio, internet, roles, peers and unread
airhop id --qr                     # a QR code a phone scans to add this node
airhop chat send '#bluetooth' hello
airhop chat read alice --follow
airhop contact verify alice        # compare safety words, then mark verified
```

The [command reference](docs/COMMANDS.md) lists every command, how a chat is named, the JSON output and the exit codes.

## Managing the Service

The `.deb` installs a hardened systemd unit and an `airhop` system user in the `bluetooth` group, then enables and starts the service. Members of the `airhop` group reach it from every command and chat screen. Nothing listens on the network.

```bash
systemctl status airhop
journalctl -u airhop -f
```

An upgrade restarts the service only if it was running. Removing the package stops it, and installing it again starts it.

Stopping and wiping act on your own node unless a socket is named, so name the service's:

```bash
airhop daemon stop -s /run/airhop/airhop.sock
airhop wipe -s /run/airhop/airhop.sock
```

The service keeps received files in `/var/lib/airhop/downloads`, which only it can read; `airhop file get <chat> <message-id>` copies one out.

> [!WARNING]
> Purging the package (`sudo apt purge airhop-cli`) also deletes `/var/lib/airhop`, and with it the node's identity.

## Configuration

There is no config file. Settings made with commands (roles, relays, presence, location) are kept with the node. Flags and environment variables only say where things are and how to reach the internet.

| Flag             | Environment        | Means                                                |
| ---------------- | ------------------ | ---------------------------------------------------- |
| `-d, --data-dir` | `AIRHOP_DATA_DIR`  | The data directory                                   |
| `-s, --socket`   | `AIRHOP_SOCKET`    | The control socket                                   |
| `--socks5`       | `AIRHOP_SOCKS5`    | A SOCKS5 proxy for all internet traffic, `host:port` |
| `--adapter`      | `AIRHOP_ADAPTER`   | The Bluetooth adapter, such as `hci1`                |
| `--log-level`    | `AIRHOP_LOG_LEVEL` | `error`, `warn`, `info` or `debug`                   |

| What           | User                                                                     | Service                   |
| -------------- | ------------------------------------------------------------------------ | ------------------------- |
| Data directory | `$XDG_DATA_HOME/airhop`, usually `~/.local/share/airhop`                 | `/var/lib/airhop`         |
| Control socket | `$XDG_RUNTIME_DIR/airhop/airhop.sock`, or the data directory without one | `/run/airhop/airhop.sock` |

The data directory holds the keys (`keychain.json`, readable only by its owner), chats and settings (`kv/`) and received files (`downloads/`). Anyone with root or the disk can read the keys, so use full-disk encryption on a machine that could be taken (see the [threat model](SECURITY.md#threat-model)).

**Tor:** install it with `sudo apt install tor`, then start the node with `--socks5 127.0.0.1:9050`. For the service, run `sudo systemctl edit airhop`, add `Environment=AIRHOP_SOCKS5=127.0.0.1:9050` under `[Service]`, and restart it with `sudo systemctl restart airhop`.

**Location:** a Pi has no GPS, so set the node's location by hand, for example `airhop location set 37.7749,-122.4194` (San Francisco) or by geohash, `airhop location set 9q8yyk`. The chat list then shows the nearby location channels.

## Building from Source

```bash
git clone --recurse-submodules https://github.com/areebahmeddd/airhop-cli.git
cd airhop-cli
npm ci
npm run check
```

Airhop's code comes in as the `airhop` submodule, pinned to a release tag. With Node 26+, `npm run sea` builds the single executable for the machine's architecture, and `npm run deb` packages it as a `.deb`. To contribute, read the [contributing guide](CONTRIBUTING.md).

## Documentation

| Document                                 | Description                                                               |
| ---------------------------------------- | ------------------------------------------------------------------------- |
| [COMMANDS.md](docs/COMMANDS.md)          | Every command, JSON output and exit codes                                 |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md)  | How Airhop's code runs under Node, storage, the radio, daemon and clients |
| [TESTING.md](docs/TESTING.md)            | The host checks and the hardware runbook                                  |
| [RELEASE.md](docs/RELEASE.md)            | Cutting a release, and what it publishes where                            |
| [CHANGELOG.md](CHANGELOG.md)             | What each release shipped                                                 |
| [CONTRIBUTING.md](CONTRIBUTING.md)       | Setup, tests, commits and pull requests                                   |
| [AGENTS.md](AGENTS.md)                   | The rules for changing the code                                           |
| [SECURITY.md](SECURITY.md)               | Threat model, verifying a release and reporting a vulnerability           |
| [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) | Community standards                                                       |

## Acknowledgments

- [Airhop](https://github.com/areebahmeddd/airhop), whose protocol code, stores and services this runs.
