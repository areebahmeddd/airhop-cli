import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { airhopAliases, cliRoot, SHIMS } from "../scripts/aliases.mjs";

const tsconfig = JSON.parse(
  readFileSync(path.join(cliRoot, "tsconfig.json"), "utf8"),
) as {
  compilerOptions: { paths: Record<string, string[]> };
};
const paths = tsconfig.compilerOptions.paths;
const airhop = JSON.parse(
  readFileSync(path.join(cliRoot, "airhop", "tsconfig.json"), "utf8"),
) as {
  compilerOptions: { paths: Record<string, string[]> };
};

describe("the module map", () => {
  it("names every shim in tsconfig.json, pointing at the same file", () => {
    for (const [pkg, file] of Object.entries(SHIMS)) {
      expect(paths[pkg]).toEqual([`./shims/${file}`]);
    }
  });

  it("mirrors every Airhop alias in tsconfig.json", () => {
    for (const [pattern, targets] of Object.entries(
      airhop.compilerOptions.paths,
    )) {
      const target = targets[0] ?? "";
      expect(paths[pattern]).toEqual([
        `./airhop/${target.replace(/^\.\//, "")}`,
      ]);
    }
    expect(airhopAliases().length).toBe(
      Object.keys(airhop.compilerOptions.paths).length,
    );
  });

  it("has no tsconfig path the build does not also resolve", () => {
    const known = new Set([
      ...Object.keys(SHIMS),
      ...Object.keys(airhop.compilerOptions.paths),
    ]);
    for (const pattern of Object.keys(paths))
      expect(known.has(pattern)).toBe(true);
  });
});
