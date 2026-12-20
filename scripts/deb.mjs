// Packages the single executable for this machine's architecture as a .deb:
// dist/airhop-cli_<version>_<amd64|arm64>.deb, holding /usr/bin/airhop, the
// hardened systemd unit, the sysusers entry for the airhop user and the
// license notices. Needs dpkg-deb, and the executable from npm run sea.
//
// The executable carries its own Node, so the package depends on nothing
// JavaScript, only on BlueZ and the system bus it drives.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cliRoot } from "./aliases.mjs";

const DEB_ARCH = { x64: "amd64", arm64: "arm64" };
const debArch = DEB_ARCH[process.arch];
if (process.platform !== "linux" || debArch === undefined) {
  console.error(
    `deb: airhop ships for Linux on x64 and arm64, not ${process.platform}-${process.arch}`,
  );
  process.exit(1);
}

const pkg = JSON.parse(
  readFileSync(path.join(cliRoot, "package.json"), "utf8"),
);
const dist = path.join(cliRoot, "dist");
const executable = path.join(dist, `airhop-linux-${process.arch}`);
const notices = path.join(dist, "THIRD-PARTY-NOTICES.txt");
for (const file of [executable, notices]) {
  if (!existsSync(file)) {
    console.error(
      `deb: ${path.relative(cliRoot, file)} does not exist; run npm run build and npm run sea first`,
    );
    process.exit(1);
  }
}

const packaging = path.join(cliRoot, "packaging");
const work = mkdtempSync(path.join(tmpdir(), "airhop-deb-"));
const root = path.join(work, "root");

function place(source, target, mode) {
  const destination = path.join(root, target);
  mkdirSync(path.dirname(destination), { recursive: true });
  copyFileSync(source, destination);
  chmodSync(destination, mode);
}

function installedKiB(dir) {
  let bytes = 0;
  for (const entry of readdirSync(dir, {
    withFileTypes: true,
    recursive: true,
  })) {
    if (entry.isFile())
      bytes += statSync(path.join(entry.parentPath, entry.name)).size;
  }
  return Math.ceil(bytes / 1024);
}

const output = path.join(dist, `airhop-cli_${pkg.version}_${debArch}.deb`);
// Exits only after the work directory goes, which an exit inside the try
// would skip.
let built;
try {
  place(executable, "usr/bin/airhop", 0o755);
  place(
    path.join(packaging, "airhop.service"),
    "usr/lib/systemd/system/airhop.service",
    0o644,
  );
  place(
    path.join(packaging, "airhop.sysusers"),
    "usr/lib/sysusers.d/airhop.conf",
    0o644,
  );
  place(
    path.join(cliRoot, "LICENSE"),
    "usr/share/doc/airhop-cli/copyright",
    0o644,
  );
  place(notices, "usr/share/doc/airhop-cli/THIRD-PARTY-NOTICES.txt", 0o644);
  place(
    path.join(cliRoot, "README.md"),
    "usr/share/doc/airhop-cli/README.md",
    0o644,
  );

  // Measured before DEBIAN/ exists: Installed-Size counts what lands on disk.
  const installedSize = installedKiB(root);
  for (const script of ["postinst", "prerm", "postrm"]) {
    place(path.join(packaging, "debian", script), `DEBIAN/${script}`, 0o755);
  }
  const control = [
    "Package: airhop-cli",
    `Version: ${pkg.version}`,
    `Architecture: ${debArch}`,
    "Maintainer: Areeb Ahmed <hi@areeb.dev>",
    `Installed-Size: ${String(installedSize)}`,
    // Node's official Linux builds need glibc 2.28 and the GCC runtime; the
    // maintainer scripts use deb-systemd-helper and deb-systemd-invoke.
    "Depends: libc6 (>= 2.28), libstdc++6, libgcc-s1, libatomic1, bluez (>= 5.80), dbus, init-system-helpers (>= 1.54~)",
    "Section: net",
    "Priority: optional",
    `Homepage: ${pkg.homepage}`,
    "Description: Airhop for Linux: an encrypted Bluetooth mesh node and terminal chat",
    " A node for the Airhop mesh. It relays and",
    " carries messages for others over Bluetooth LE, reaches people off the mesh",
    " over Nostr, and gives a terminal chat screen and scriptable commands. The",
    " package runs it as the airhop system service.",
    "",
  ].join("\n");
  writeFileSync(path.join(root, "DEBIAN", "control"), control, { mode: 0o644 });

  built = spawnSync(
    "dpkg-deb",
    ["--root-owner-group", "-Zxz", "--build", root, output],
    {
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
if (built?.error !== undefined) {
  console.error(`deb: dpkg-deb is not available: ${built.error.message}`);
  process.exit(1);
}
if (built.status !== 0) process.exit(built.status ?? 1);
console.error(path.relative(cliRoot, output));
