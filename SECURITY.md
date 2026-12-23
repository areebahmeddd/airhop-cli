# Security Policy

> [!IMPORTANT]
> Do not open a public GitHub issue for security vulnerabilities.

Report privately through GitHub's private vulnerability reporting (the repository's **Security** tab, **Report a vulnerability**) or email [hi@areeb.dev](mailto:hi@areeb.dev).

A flaw in the protocol itself (the crypto, the wire format, routing, Nostr handling) lives in Airhop's code, which this repository uses unchanged; report it to [Airhop](https://github.com/areebahmeddd/airhop/security) instead. When unsure, report here and it will be passed on.

## What to Include

- A clear description of the vulnerability
- Steps to reproduce or a proof of concept
- `airhop --version`, the machine, and how it was installed (`.deb`, single executable or npm)
- The affected part (the BlueZ radio, the control socket, key storage, the systemd unit, packaging)
- Potential impact (key extraction, access to another user's node, privilege escalation, a crash from the air)

## Response Timeline

| Stage               | Target                                    |
| ------------------- | ----------------------------------------- |
| Acknowledgment      | 48 hours                                  |
| Triage and severity | 5 business days                           |
| Critical fix        | 7 days                                    |
| High fix            | 14 days                                   |
| Public disclosure   | Coordinated with reporter after fix ships |

We will credit you in the advisory unless you prefer to stay anonymous. Only the latest release is supported.

## Verifying a Release

Every release lists SHA-256 checksums in `SHA256SUMS`, each executable and `.deb` carries a build provenance attestation, and the release is immutable once published:

```bash
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify airhop-linux-arm64 --repo areebahmeddd/airhop-cli
gh release verify-asset <tag> airhop-linux-arm64 --repo areebahmeddd/airhop-cli
```

The npm package is published with provenance, which `npm audit signatures` checks after an install.

## Threat Model

- **A hostile device in Bluetooth range** can send anything. The radio passes bytes to Airhop's protocol code and decides nothing about them, so what it can reach is Airhop's parsers, which verify a packet's signature before acting on it.
- **Another user on the machine** reaches the node only through the control socket, whose directory is 0700 for a user's node and 0750, open to the `airhop` group, for the service's. Nothing listens on a network.
- **Anyone with root or the disk** can read the keys: they live in `keychain.json`, mode 0600, since a Linux machine has no hardware keychain every install can count on. Full-disk encryption is the defense, and `airhop wipe` erases the node.
- **A peer's text** never controls the terminal it is printed to: control characters and bidirectional overrides are stripped first.

Logs carry what happened to the node (a radio refusing, a relay dropping), never keys, message text or the names of files peers sent.

## In Scope

- Anything a nearby device sends that crashes the node or reaches past the raw-bytes boundary of the radio
- Access to the control socket by a user who should not have it, or a request that escapes its method
- The systemd unit's sandbox and the `.deb`'s maintainer scripts
- A secret written anywhere but the key file, or one that survives `airhop wipe`
- Peer text that moves the cursor, rewrites a line or runs anything in the reader's terminal
- Keys, message text or file names in logs

## Out of Scope

- Denial of service by radio jamming or connection flooding (inherent to an open radio mesh)
- Members of the `airhop` group controlling the service's node, wipe included: that is what the group grants
- Reading the keys with root or physical access to an unencrypted disk
- The contents of files peers send, which are saved as sent: treat them as any download
- Vulnerabilities in the Airhop app (report those to Airhop)
- Theoretical attacks without a proof of concept
