# Releases

A release is a tag `v<major>.<minor>.<patch>` (SemVer) whose version matches `package.json` and has its entry in `CHANGELOG.md`. The **Build and Release** workflow does the rest from the tag; nothing is built or uploaded by hand.

## What a Release Ships

| Artifact                                       | Built by                   | Verified with                         |
| ---------------------------------------------- | -------------------------- | ------------------------------------- |
| `airhop-cli` on npm (`dist/airhop.mjs`)        | `npm run build`            | `npm audit signatures` (provenance)   |
| `airhop-linux-x64`, `airhop-linux-arm64`       | Node 26 on a native runner | `SHA256SUMS`, `gh attestation verify` |
| `airhop-cli_<version>_amd64.deb`, `_arm64.deb` | `npm run deb`, same runner | `SHA256SUMS`, `gh attestation verify` |

Each executable embeds the Node that built it and the V8 code cache, which loads only on the architecture it was compiled on, so each architecture is built on its own runner rather than cross-built.

## Cutting a Release

1. Bump the `airhop` submodule to the Airhop release tag the CLI should ship, if it moved, and run `npm run check` and [TESTING.md](TESTING.md)'s hardware runbook against it.
2. Raise `version` in `package.json` (`npm version <x.y.z> --no-git-tag-version`), move the changelog's Unreleased section under the new version with today's date, commit, and push a tag `v<x.y.z>`.
3. The workflow checks the tag against `package.json` and the changelog, then:
   - builds, smoke runs and packages the executable on each architecture, and attests both files;
   - runs the tests, bundles, smoke runs the bundle and publishes exactly that bundle to npm with provenance (`--ignore-scripts`, so `prepublishOnly` does not bundle it again);
   - creates the GitHub release with the changelog entry as its notes, both executables, both packages and `SHA256SUMS`.

A version already on npm is skipped rather than failed, so a run that broke after publishing can be rerun.

## Publishing to npm

The workflow publishes through npm's trusted publishing: npm checks the run's OIDC token against the repository and workflow it was told to trust, and no token is stored.

The package's settings on npmjs.com need two things:

- A trusted publisher: this repository and the workflow `release.yml`.
- Publishing access that requires two-factor authentication and disallows tokens.
