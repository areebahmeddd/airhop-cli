import { defineConfig } from "vitest/config";
import { allAliases } from "./scripts/aliases.mjs";

export default defineConfig({
  tsconfig: "tsconfig.json",
  resolve: { alias: allAliases() },
  define: {
    AIRHOP_CLI_VERSION: JSON.stringify("0.0.0-test"),
    AIRHOP_VERSION: JSON.stringify("0.0.0-test"),
  },
  test: {
    include: ["test/**/*.test.{ts,tsx}"],
    setupFiles: ["test/setup.ts"],
    coverage: {
      include: ["src/**", "shims/**"],
      reporter: ["text-summary", "lcov"],
    },
  },
});
