# Changelog

All notable changes are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.1] - 2026-12-01

### Added

- **[Node](https://github.com/areebahmeddd/airhop-cli/blob/main/docs/ARCHITECTURE.md):** Airhop's mesh on Linux x64 and arm64, Raspberry Pi 3, 4, 5 and Zero 2 W included. It relays and carries offline mail for Airhop phones over Bluetooth LE through BlueZ, and reaches peers off the mesh over Nostr, optionally through Tor. As a gateway it lends its internet to phones nearby, and as a bridge it links two areas.
- **[Daemon](https://github.com/areebahmeddd/airhop-cli/blob/main/docs/ARCHITECTURE.md#the-daemon-and-its-socket):** one process owns the radio and the stores, and serves any number of chat screens and commands over a Unix socket.
- **[Chat screen](https://github.com/areebahmeddd/airhop-cli/blob/main/README.md#the-chat-screen):** a full-screen terminal chat with the chat list, the open thread and a composer that counts each chat's limit and completes commands and names with Tab. It works over SSH and reconnects to a daemon that restarts.
- **[Commands](https://github.com/areebahmeddd/airhop-cli/blob/main/docs/COMMANDS.md):** status, identity, the daemon, chats, channels, files, peers, contacts, groups, roles, internet, relays, presence, location and wipe, each with `--json` output and stable exit codes, and a suggestion when a command name is mistyped.
- **[Packages](https://github.com/areebahmeddd/airhop-cli/blob/main/docs/RELEASE.md#what-a-release-ships):** an npm package, single executables for x64 and arm64, and `.deb` packages that run the node as a hardened systemd service, with checksums and build provenance.
