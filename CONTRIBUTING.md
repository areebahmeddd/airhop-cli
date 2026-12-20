# Contributing to airhop-cli

This guide walks you from picking up an issue to a merged pull request. The rules the code itself must follow live in [`AGENTS.md`](AGENTS.md), which binds human contributors and AI agents alike.

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Found a vulnerability? Report it privately, as [`SECURITY.md`](SECURITY.md) describes, never in a public issue.

## 1. Read First

1. [`README.md`](README.md): what the CLI does and how it runs
2. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): how Airhop's code runs under Node, storage, the radio, the daemon and the clients
3. [`AGENTS.md`](AGENTS.md): the rules, including Airhop's own, which apply here too

## 2. Set Up

You need git and Node 26+. The npm package also runs on Node 24, which CI checks.

```bash
git clone --recurse-submodules https://github.com/areebahmeddd/airhop-cli.git
cd airhop-cli
npm ci
npm run check
```

`npm run test:watch` reruns the tests as you edit. To try a change against a real node, `npm run build` and run `node dist/airhop.mjs`.

## 3. Make the Change

Keep the change to one concern, and follow the file's existing conventions before introducing your own. Protocol, crypto, routing and message handling are Airhop's, and so is any change this repository needs from it: it goes to [Airhop](https://github.com/areebahmeddd/airhop), and arrives here as a submodule bump.

## 4. Test

A bug fix comes with a test that fails without the fix. Beyond that:

- **The radio** is tested against the fake BlueZ in `test/radio/`, then on hardware with [`docs/TESTING.md`](docs/TESTING.md)'s runbook. Say in the pull request which boards and phones you used.
- **A command or a socket method** gets a case in `test/integration/daemon.test.ts`, which drives a whole daemon over its socket.
- **The chat screen** keeps its state in `chat-screen-model.ts`, tested with a fake client; components are tested with Ink's `renderToString`.

## 5. Commits

Commits follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0), scoped where one fits: `feat(tui): ...`, `fix(radio): ...`, `docs: ...`. One logical change per commit.

Every commit carries a `Signed-off-by` trailer, which `git commit -s` adds. It certifies the [Developer Certificate of Origin](https://developercertificate.org): that you wrote the contribution or have the right to submit it under this project's license.

## 6. Pull Request Checklist

- [ ] A bug fix has a test that fails without it
- [ ] `npm run check` passes
- [ ] A radio, systemd or packaging change was run on hardware, and the pull request says on what
- [ ] `CHANGELOG.md` has an entry under `## [Unreleased]` for anything a user would notice

## 7. Releases

Releases are cut by the maintainer, never from a pull request. [`docs/RELEASE.md`](docs/RELEASE.md) has the steps.
