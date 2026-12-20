# Testing

The tests run without a radio: BlueZ is faked at the D-Bus boundary, and the daemon runs whole, Airhop's mesh included, against a bus that is never there. What only hardware can show (phones hearing the node, BlueZ's own behavior, a Pi under load) is the runbook below.

## On the Host

`npm run check` runs the first six checks below; CI runs all nine.

| Check                | Command                                                        | What it covers                                                                                                                   |
| -------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Types                | `npm run typecheck`                                            | Strict TypeScript over the CLI, the shims, the tests, and the Airhop modules the bundle reaches                                  |
| Lint and formatting  | `npm run lint`, `npm run format:check`                         | typescript-eslint's type-checked rules, Prettier                                                                                 |
| Invisible characters | `npm run verify:invisibles`                                    | Control characters, bidirectional overrides and zero-width characters in any source file                                         |
| Dead code            | `npm run deadcode`                                             | Unused files, exports and dependencies, with and without the tests                                                               |
| Tests                | `npm test`                                                     | The radio against a fake BlueZ, storage, the socket, the daemon end to end, the commands, the chat screen's model and components |
| Smoke run            | `npm run build && npm run smoke`                               | The bundle as a user runs it: first start, send and read, restart with the same identity, wipe                                   |
| Coverage             | `npm run coverage`                                             | Line and branch coverage of `src/` and `shims/`                                                                                  |
| Executable           | `npm run sea && npm run smoke -- dist/airhop-linux-<arch>`     | The same smoke run against the single executable (Node 26+)                                                                      |
| Package              | `npm run deb`, then `sudo apt install ./dist/airhop-cli_*.deb` | CI installs it on a runner, reaches the service over its socket, then purges it                                                  |

## Hardware Runbook

Run it on each board before a release, and after any change to `src/radio/`, the systemd unit, the maintainer scripts or the Airhop submodule.

### Equipment

- A Raspberry Pi 4 or 5 on 64-bit Raspberry Pi OS (Trixie or newer), with built-in Bluetooth. Repeat on a Pi 3 and a Zero 2 W when the radio code changed.
- Two phones running Airhop, one on iOS and one on Android, since the two take different BLE paths.
- A USB Bluetooth adapter, for the adapter scenarios.
- The Pi and phones within a few meters, and an internet connection for the Nostr steps.

### Setup

1. Install the `.deb` (`sudo apt install ./airhop-cli_<version>_arm64.deb`), or the single executable in `/usr/local/bin/airhop`.
2. `bluetoothctl --version` prints 5.80 or newer, and `bluetoothctl show` lists a controller with `Powered: yes`.
3. With the `.deb`: `systemctl status airhop` is active, and `journalctl -u airhop` shows `airhop daemon running as <name> (<peer ID>)`. Join the group (`sudo usermod -aG airhop $USER`) and log in again.
4. Without it: your user is in the `bluetooth` group, and `airhop daemon` runs in one shell.
5. `airhop status` reads Bluetooth on, with no hint under it.

### With a Phone

Run these with each phone.

1. Within 30 seconds of opening Airhop, `airhop peer list` shows the phone, linked, and the phone lists the Pi.
2. `airhop chat send '#bluetooth' hello from the Pi` appears in Airhop's `#bluetooth`; a reply shows in `airhop chat read '#bluetooth'`.
3. `airhop chat send <phone name> hi` opens a DM marked end-to-end encrypted on the phone. The Pi's line turns delivered, then read once the phone opens it.
4. A reply from the phone prints in `airhop chat read <phone name> --follow` as it arrives.
5. After `airhop contact add <phone peer ID>`, the safety words `airhop contact verify <phone name>` prints match the phone's. Confirm on both sides, and a blue ✓ shows beside the phone's name in the chat screen.
6. The phone adds the Pi by scanning `airhop id --qr`.
7. `airhop file send <phone name> photo.jpg` (under 1 MiB) arrives. A photo from the phone shows as a line with its path in `downloads/`, and `airhop file get` saves a copy that opens.
8. A location shared from the phone shows as coordinates.
9. `airhop channel create test-room --internet`, then `airhop channel invite test-room --qr` scanned on the phone: messages pass both ways.
10. A group created on the phone with the Pi in it shows in `airhop group list`; `airhop group accept <name>` joins it, and messages pass both ways.
11. Push-to-talk from the phone arrives as the voice note sent with it, saved in `downloads/`. A ring from the phone is refused, and the phone marks it not allowed.
12. In the chat screen, moving through the chat list past the phone's DM sends no read receipt; staying on it for a second does.
13. With another chat open, a DM from the phone sounds the terminal's bell once.

### Through the Pi

1. With the two phones out of each other's range but within the Pi's, a public message and a DM from either reach the other through the Pi.

### Off the Mesh

1. With a phone out of Bluetooth range on mobile data, a DM from the Pi arrives over Nostr, and a reply comes back.
2. `airhop channel join <geohash of your area>` and the same channel on the phone: messages pass both ways.
3. `airhop role enable gateway`, then a phone with its internet off near the Pi sends a DM to someone off the mesh. It leaves through the Pi.
4. With the node started with `--socks5 127.0.0.1:9050` against a running `tor`, `airhop status` shows relays connected, and step 1 still works.

### When Things Break

| Scenario                          | Do                                                                                                   | Expect                                                                                                                                                 |
| --------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Bluetooth off                     | `bluetoothctl power off`, then `power on`                                                            | `airhop status` and the chat screen say it is off and how to unblock it; the node keeps running, and within a minute of power on the phones link again |
| BlueZ restart                     | `sudo systemctl restart bluetooth`                                                                   | The node recovers the same way, with no restart of its own                                                                                             |
| Adapter unplugged                 | Run on the USB adapter (`--adapter hci1`), unplug it, plug it back in                                | Off while it is out; advertising and links return once it is back                                                                                      |
| Internet lost                     | Drop the Pi's uplink, then restore it                                                                | `airhop status` reads offline, the mesh carries on over Bluetooth, and the relays reconnect once it is back                                            |
| Power pulled                      | Pull the Pi's power mid-conversation, then power it on                                               | The service starts with the same peer ID; at most the last second of changes is lost, and no store is corrupt                                          |
| Disk full                         | Fill the data directory's filesystem, then send and receive                                          | The node keeps running and logs what it could not save; nothing already saved is damaged                                                               |
| Daemon killed                     | `sudo systemctl kill -s KILL airhop` with a chat screen open over SSH                                | The screen says the daemon went away; systemd restarts it and the screen reconnects                                                                    |
| Daemon stopped                    | `airhop daemon stop -s /run/airhop/airhop.sock`                                                      | The service stays stopped until the next boot: systemd restarts it only after a failure                                                                |
| Second node on one data directory | `airhop daemon` while the service runs on the same directory                                         | Refused, naming the PID of the one running                                                                                                             |
| SSH drops                         | Close the terminal running `airhop` with no daemon                                                   | The in-process node stops cleanly; the next start keeps the identity                                                                                   |
| Small terminal                    | Resize the chat screen below 60 columns, then to 30 by 10                                            | The chat list hides and returns; every row stays one line, and nothing is drawn twice                                                                  |
| Long run                          | Note `systemctl status airhop` memory and `bluetoothctl devices \| wc -l` at start and after an hour | Both level off rather than climbing; a Zero 2 W (512 MiB) stays responsive                                                                             |
| Wipe                              | `airhop wipe -s /run/airhop/airhop.sock`                                                             | The service stops and `/var/lib/airhop` is empty; the old identity no longer answers, and the next start makes a new one                               |
| Wipe interrupted                  | `sudo systemctl kill -s KILL airhop` straight after `airhop wipe -s /run/airhop/airhop.sock`         | systemd restarts it once, the wipe finishes, and the service stays stopped with `/var/lib/airhop` empty                                                |

### Record

For each run, note the board, OS version, BlueZ version, `airhop --version`, each phone's model, OS and app version, and which steps failed with the matching `journalctl -u airhop` lines (`AIRHOP_LOG_LEVEL=debug` for more).
