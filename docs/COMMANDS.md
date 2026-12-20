# Commands

Every command takes `--help`. Most talk to the running node over its socket, and exit with code 3 when none answers. The flags and environment variables every command shares are in the README's [Configuration](../README.md#configuration).

A chat is named by its label (`#bluetooth`, `#9q8yy`, a channel or group name) or by a peer's nickname or peer ID. A name that matches more than one is refused with the choices.

## The Node

| Command                       | Does                                                                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `airhop`                      | Open the chat screen, starting the mesh in the same process if needed                                                              |
| `airhop status`               | Radio, internet, roles, peers and unread at a glance                                                                               |
| `airhop id [--qr] [--invert]` | Nickname, peer ID, fingerprint, safety words and contact code; `--qr` draws the code for a phone to scan, `--invert` dark on light |
| `airhop daemon`               | Run the node in the foreground                                                                                                     |
| `airhop daemon stop`          | Stop the running node                                                                                                              |
| `airhop wipe [--yes]`         | Erase the node: identity, keys, chats and files                                                                                    |

## Chats

| Command                                                         | Does                                                                                                                                     |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `airhop chat list [--all]`                                      | Conversations, most recent first, without anyone blocked; `--all` adds the empty `#block` to `#region` channels while no location is set |
| `airhop chat read <chat> [-n <count>] [--follow] [--mark-read]` | The latest messages, 20 by default and up to 500; `--follow` keeps printing as they arrive                                               |
| `airhop chat send <chat> [words...] [--nearby]`                 | Send a message, read from stdin with no words or `-`; `--nearby` keeps it off the bridge                                                 |
| `airhop chat mark-read <chat>`                                  | Clear the unread count, which sends read receipts in a DM                                                                                |
| `airhop chat leave <chat>`                                      | Leave a channel or group, or close a DM                                                                                                  |

Reading leaves the unread count alone unless given `--mark-read`, since marking a DM read tells the sender.

## Channels

| Command                                          | Does                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `airhop channel join <link or geohash>`          | Join a private channel by its invite link, or a location channel by geohash                |
| `airhop channel create <name> [--internet]`      | Create a private channel and print its invite link; `--internet` carries it over Nostr too |
| `airhop channel invite <chat> [--qr] [--invert]` | Print a private channel's invite link, or draw it as a QR code                             |

## Files

| Command                                           | Does                                                                                            |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `airhop file send <chat> <path>`                  | Send a file of up to 1 MiB over Bluetooth, into `#bluetooth` or a DM with someone nearby        |
| `airhop file get <chat> <message-id> [-o <path>]` | Save a received file elsewhere, or to stdout with `-o -`; message IDs are in `chat read --json` |

Files, photos and voice notes received over Bluetooth are also saved to the data directory's `downloads/` folder as they arrive; the service's folder is readable only by the service, so `file get` is how a member of the `airhop` group takes a copy. One sent over the internet shows as its name and size only, since the node does not fetch it.

## People

| Command                                | Does                                                                 |
| -------------------------------------- | -------------------------------------------------------------------- |
| `airhop peer list`                     | Peers this node can hear, linked ones first                          |
| `airhop peer block <peer>`             | Hide everything from them and end any session with them              |
| `airhop peer unblock <peer>`           | Let them through again                                               |
| `airhop peer blocked`                  | Everyone blocked                                                     |
| `airhop contact list`                  | Every contact                                                        |
| `airhop contact add <code>`            | Add someone from their contact code, `airhop://peer` link or peer ID |
| `airhop contact verify <peer> [--yes]` | Compare safety words in person or on a call, then mark them verified |
| `airhop contact rename <peer> <name>`  | Call a contact by a name of your own; an empty name restores theirs  |
| `airhop contact remove <peer>`         | Forget a contact                                                     |

## Groups

| Command                                   | Does                                                          |
| ----------------------------------------- | ------------------------------------------------------------- |
| `airhop group list`                       | Groups this node is in, and invites waiting                   |
| `airhop group create <name> <members...>` | Create a private group with contacts this node holds keys for |
| `airhop group add <group> <members...>`   | Invite more people; only the creator can                      |
| `airhop group remove <group> <member>`    | Take someone out; only the creator can                        |
| `airhop group accept <invite>`            | Join a group this node was invited to                         |
| `airhop group decline <invite>`           | Turn an invite down                                           |
| `airhop group leave <group>`              | Leave a group                                                 |

## Reach and Roles

| Command                                    | Does                                                                                                                 |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `airhop internet enable`                   | Use the internet when there is one                                                                                   |
| `airhop internet disable`                  | Stay on Bluetooth                                                                                                    |
| `airhop relay list`                        | Your own relays, discovery, the relays DMs go through, and whether any is connected                                  |
| `airhop relay add <url>`                   | Add a relay of your own (`wss://`), used for location channels and the bridge                                        |
| `airhop relay remove <url>`                | Remove one; removing the last turns discovery back on                                                                |
| `airhop relay discovery <enable\|disable>` | Use the relays found near each location beside your own, or only your own                                            |
| `airhop role list`                         | Show each role                                                                                                       |
| `airhop role enable <role>`                | Enable `gateway` (lend this node's internet to phones nearby) or `bridge` (link this area's `#bluetooth` to another) |
| `airhop role disable <role>`               | Disable `gateway` or `bridge`                                                                                        |
| `airhop presence show`                     | Show the current presence                                                                                            |
| `airhop presence set <presence>`           | `online`, `invisible` (stops advertising) or `away` (stops the mesh and the gateway)                                 |
| `airhop location show`                     | Show the location set                                                                                                |
| `airhop location set <lat,lng or geohash>` | Where the node stands, for location channels and the bridge; only the geohash cell leaves the node                   |
| `airhop location clear`                    | Forget the location                                                                                                  |

## Scripting

Data goes to stdout and diagnostics to stderr. `--json` prints each command's data as one JSON value, and one per line for `chat read --follow`. Colors are off when stdout is not a terminal, with `--no-color`, or when `NO_COLOR` is set.

```bash
uptime | airhop chat send ops-room
airhop chat read '#bluetooth' --follow --json | jq -r .text
airhop status --json | jq .bluetooth
```

| Exit code | Means                                                                                                                  |
| --------- | ---------------------------------------------------------------------------------------------------------------------- |
| 0         | Done                                                                                                                   |
| 1         | Failed                                                                                                                 |
| 2         | Bad usage, or a name that matches more than one thing                                                                  |
| 3         | No daemon reachable                                                                                                    |
| 4         | Not found                                                                                                              |
| 128 + N   | Ended by signal N: 130 for Ctrl+C, 143 for SIGTERM. The daemon and the chat screen stop cleanly on a signal and exit 0 |
