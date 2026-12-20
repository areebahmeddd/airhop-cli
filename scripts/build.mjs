// Bundles the CLI, Airhop's protocol code and every dependency into one ES
// module, dist/airhop.mjs: what npm installs, and what the single executable
// embeds. Beside it, dist/THIRD-PARTY-NOTICES.txt carries the license of
// everything the bundle inlined, since their licenses ask for the notice to
// travel with the code.
//
// The build refuses any input outside this repository. A checkout inside an
// Airhop clone would otherwise let that clone's node_modules fill in for a
// dependency missing here, and the published package would then fail on a
// machine without it.

import * as esbuild from "esbuild";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { aliasPlugin, cliRoot } from "./aliases.mjs";

const pkg = JSON.parse(
  readFileSync(path.join(cliRoot, "package.json"), "utf8"),
);
// Airhop's release version lives in app.json; its package.json version is not
// bumped with releases.
const airhopApp = JSON.parse(
  readFileSync(path.join(cliRoot, "airhop", "app.json"), "utf8"),
);

const outfile = path.join(cliRoot, "dist", "airhop.mjs");
// A stale executable or package from an earlier version must not be mistaken
// for this build's.
rmSync(path.join(cliRoot, "dist"), { recursive: true, force: true });

const result = await esbuild.build({
  absWorkingDir: cliRoot,
  entryPoints: [path.join(cliRoot, "src", "main.ts")],
  outfile,
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  minify: false,
  sourcemap: false,
  // The full license texts go in the notices file instead.
  legalComments: "none",
  metafile: true,
  jsx: "automatic",
  // This repository's tsconfig, not the one beside each Airhop file, which
  // extends Expo's and would send esbuild looking for a package not installed
  // here.
  tsconfig: path.join(cliRoot, "tsconfig.json"),
  logLevel: "warning",
  // CommonJS dependencies (ws, dbus-next) require Node's built-ins, which an
  // ES module bundle can only reach through a require of its own.
  banner: {
    js: [
      "#!/usr/bin/env node",
      'import { createRequire as __airhopCreateRequire } from "node:module";',
      "const require = __airhopCreateRequire(import.meta.url);",
    ].join("\n"),
  },
  define: {
    __DEV__: "false",
    "process.env.NODE_ENV": '"production"',
    AIRHOP_CLI_VERSION: JSON.stringify(pkg.version),
    AIRHOP_VERSION: JSON.stringify(airhopApp.expo.version),
  },
  // Absent on purpose, and left as a require() that runs only if reached: ws's
  // native speedups and the debug package's color probe, each loaded inside a
  // try, and dbus-next's X11 discovery of a session bus, which the system bus
  // never reaches.
  external: ["bufferutil", "utf-8-validate", "x11", "supports-color"],
  plugins: [aliasPlugin()],
  // Airhop's bundled data (fonts, images) never reaches the node's code paths.
  loader: { ".png": "empty", ".ttf": "empty", ".jpg": "empty" },
});

const outside = Object.keys(result.metafile.inputs).filter((input) => {
  const absolute = path.resolve(cliRoot, input);
  return path.relative(cliRoot, absolute).startsWith("..");
});
if (outside.length > 0) {
  console.error("The bundle reached outside this repository:");
  for (const input of outside.slice(0, 20)) console.error(`  ${input}`);
  process.exit(1);
}

// Airhop's code takes its packages from this repository's node_modules, one
// copy of each. A second copy from the submodule's own install would miss the
// settings made on the first, such as the SOCKS5 WebSocket nostr-tools opens
// relays on, and reach relays around Tor.
const doubled = Object.keys(result.metafile.inputs).filter((input) =>
  input.replaceAll("\\", "/").startsWith("airhop/node_modules/"),
);
if (doubled.length > 0) {
  console.error(
    "The bundle took packages from airhop/node_modules; remove it and build again:",
  );
  for (const input of doubled.slice(0, 20)) console.error(`  ${input}`);
  process.exit(1);
}

const bytes =
  result.metafile.outputs[path.relative(cliRoot, outfile).replaceAll("\\", "/")]
    ?.bytes;
console.error(
  `dist/airhop.mjs  ${bytes === undefined ? "?" : (bytes / 1024 / 1024).toFixed(2)} MiB`,
);

// The package directory of every bundled node_modules input, scoped names
// included, keyed by the path so a nested copy of a package counts once.
function bundledPackages(inputs) {
  const dirs = new Set();
  for (const input of inputs) {
    const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(
      input.replaceAll("\\", "/"),
    );
    if (match !== null) dirs.add(path.resolve(cliRoot, match[1]));
  }
  return [...dirs].sort();
}

function licenseText(dir) {
  const file = readdirSync(dir).find((name) =>
    /^(licen[cs]e|copying)(\.|$)/i.test(name),
  );
  return file === undefined
    ? null
    : readFileSync(path.join(dir, file), "utf8").trim();
}

// Older packages write the license as an object or a list of them, npm's
// deprecated forms.
function licenseName(meta) {
  const named = meta.license ?? meta.licenses;
  if (named === undefined) return "no license field";
  const all = Array.isArray(named) ? named : [named];
  return all
    .map((entry) => (typeof entry === "string" ? entry : entry.type))
    .join(" OR ");
}

const notices = [
  `airhop-cli ${pkg.version} and Airhop ${airhopApp.expo.version}\n\n${readFileSync(path.join(cliRoot, "LICENSE"), "utf8").trim()}`,
];
const missing = [];
for (const dir of bundledPackages(Object.keys(result.metafile.inputs))) {
  const meta = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
  const text = licenseText(dir);
  if (text === null) missing.push(meta.name);
  const license = licenseName(meta);
  const body =
    text ??
    `The package ships no license file; its package.json declares ${license}.`;
  notices.push(`${meta.name} ${meta.version} (${license})\n\n${body}`);
}
writeFileSync(
  path.join(cliRoot, "dist", "THIRD-PARTY-NOTICES.txt"),
  `${notices.join(`\n\n${"-".repeat(72)}\n\n`)}\n`,
);
if (missing.length > 0)
  console.error(`No license file in: ${missing.join(", ")}`);
