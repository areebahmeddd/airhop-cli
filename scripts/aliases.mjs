// The one module-resolution map, shared by the esbuild bundle and Vitest.
//
// Two halves. Airhop's own path aliases come from its tsconfig.json, so a new
// alias in an Airhop release reaches the build with no edit here. The shims
// replace each React Native and Expo package Airhop's services import, and
// Ink's optional developer tools, with a Node module in shims/. A shim matches
// its package name exactly, so a subpath import still reaches the real
// package.
//
// tsconfig.json mirrors the same map for the type checker, and a unit test
// fails when the two disagree.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const cliRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
export const airhopRoot = path.join(cliRoot, "airhop");
export const shimsRoot = path.join(cliRoot, "shims");

// Each package that has no Node implementation, and the shim that stands in.
export const SHIMS = {
  "expo-audio": "expo-audio.ts",
  "expo-clipboard": "expo-clipboard.ts",
  "expo-file-system": "expo-file-system.ts",
  "expo-haptics": "expo-haptics.ts",
  "expo-localization": "expo-localization.ts",
  "expo-location": "expo-location.ts",
  "expo-network": "expo-network.ts",
  "expo-notifications": "expo-notifications.ts",
  "expo-secure-store": "expo-secure-store.ts",
  "react-devtools-core": "react-devtools-core.ts",
  "react-native": "react-native.ts",
  "react-native-mmkv": "react-native-mmkv.ts",
};

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A tsconfig may hold whole-line // comments, which JSON.parse refuses, so they
// are stripped. A block comment or a trailing comma still fails the build, out
// loud, rather than being read wrong.
function readJsonc(file) {
  const raw = readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, "");
  return JSON.parse(raw);
}

// [{ find, replacement }], in the shape Vite's resolve.alias takes, with `$1`
// standing for a wildcard's match.
export function airhopAliases() {
  const tsconfig = readJsonc(path.join(airhopRoot, "tsconfig.json"));
  const paths = tsconfig.compilerOptions?.paths ?? {};
  return Object.entries(paths).map(([pattern, targets]) => {
    const target = path.join(airhopRoot, targets[0]);
    if (pattern.endsWith("/*")) {
      return {
        find: new RegExp(`^${escapeRegExp(pattern.slice(0, -2))}/(.*)$`),
        replacement: `${target.slice(0, -2)}/$1`,
      };
    }
    return {
      find: new RegExp(`^${escapeRegExp(pattern)}$`),
      replacement: target,
    };
  });
}

export function shimAliases() {
  return Object.entries(SHIMS).map(([pkg, file]) => ({
    find: new RegExp(`^${escapeRegExp(pkg)}$`),
    replacement: path.join(shimsRoot, file),
  }));
}

export function allAliases() {
  return [...shimAliases(), ...airhopAliases()];
}

// The same map as an esbuild plugin. The replaced specifier goes back through
// esbuild's own resolver, so extensions and index files resolve as usual.
export function aliasPlugin() {
  const aliases = allAliases();
  return {
    name: "airhop-aliases",
    setup(build) {
      build.onResolve({ filter: /^[^./]/ }, async (args) => {
        if (args.pluginData === "aliased") return undefined;
        for (const { find, replacement } of aliases) {
          const match = find.exec(args.path);
          if (match === null) continue;
          const target = replacement.replace("$1", match[1] ?? "");
          const result = await build.resolve(target, {
            kind: args.kind,
            resolveDir: args.resolveDir,
            importer: args.importer,
            pluginData: "aliased",
          });
          if (result.errors.length > 0) {
            return { errors: result.errors };
          }
          return { path: result.path, external: result.external };
        }
        return undefined;
      });
    },
  };
}
