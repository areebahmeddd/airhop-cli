# airhop-cli: Agent Guide

> The rules for changing this repository. Written for AI agents, and binding on human contributors too.

This is Airhop's mesh on Linux. Airhop's own `airhop/AGENTS.md`, in the submodule, is binding here as well: its crypto, logging, copy, comment and TypeScript rules all apply. Read it first, then [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Rules of This Repository

- **Airhop is used, never changed.** Nothing under `airhop/` is edited. A stand-in that cannot be written without an Airhop change, or Airhop code this repository has to copy because it cannot load it, goes to Airhop as the smallest change that would end it, and arrives here with a submodule bump; it is never worked around here.
- **Never reimplement what Airhop does.** Protocol, crypto, routing, stores and message handling come from `airhop/src` through the path aliases. This repository adds storage, the radio, the daemon, the clients and the shims.
- **Self-contained.** Nothing reaches outside this folder: no import, script or path into a parent directory. The build fails if the bundle does.
- **No native code.** Everything ships as one JavaScript bundle and the single executables built from it.
- **One module map.** A new shim goes in `scripts/aliases.mjs` and in `tsconfig.json`'s paths; a test fails when they disagree.
- **Raw bytes at the radio.** `src/radio/` moves bytes between Airhop and BlueZ and decides nothing about them. The service and characteristic UUIDs never change.
- **Clients never load Airhop.** `src/commands/` and `src/tui/` import the protocol types and the RPC client, not Airhop's modules.

## Conventions

- Airhop's TypeScript rules hold in every folder here, not only in its core: no `any`, named exports, kebab-case file names that match their primary export.
- A module with logic of its own has a test suite named after it, in the matching folder under `test/`; the daemon's socket methods and their wiring are tested together in `test/integration/daemon.test.ts`.
- Docs carry no status lines, roadmaps or counts that go stale, and keep one line per paragraph.

## Checks

`npm run check` runs the type check, lint, formatting check, the invisible-character and dead-code checks, tests, build and smoke run; it must pass before a change is done. Radio changes also need the hardware runbook in [docs/TESTING.md](docs/TESTING.md). [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, commits and pull requests.
