// `airhop role` against a stub daemon.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsView } from "../../src/api/protocol";
import { buildProgram } from "../../src/commands/program";
import { closeServers, fakeHandlers, serve } from "../api/serve";

afterEach(closeServers);

let printed: string[] = [];

beforeEach(() => {
  printed = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    printed.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const settings: SettingsView = {
  gateway: true,
  bridge: false,
  internet: true,
  presence: "online",
  location: null,
};

async function run(...argv: string[]): Promise<unknown> {
  printed = [];
  await buildProgram().parseAsync(argv, { from: "user" });
  return JSON.parse(printed.join(""));
}

describe("role --json", () => {
  it("prints the roles in one shape from every verb", async () => {
    const { socketPath } = await serve(
      fakeHandlers({
        settings: () => settings,
        updateSettings: () => settings,
      }),
    );
    vi.stubEnv("AIRHOP_SOCKET", socketPath);
    const shape = { relay: true, courier: true, gateway: true, bridge: false };
    expect(await run("role", "list", "--json")).toEqual(shape);
    expect(await run("role", "enable", "gateway", "--json")).toEqual(shape);
    expect(await run("role", "disable", "bridge", "--json")).toEqual(shape);
  });
});
