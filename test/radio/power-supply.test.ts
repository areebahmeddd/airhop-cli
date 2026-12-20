import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readPowerSupply } from "../../src/radio/power-supply";
import { tempDir } from "../temp-dir";

describe("readPowerSupply", () => {
  function supply(
    root: string,
    name: string,
    attributes: Record<string, string>,
  ): void {
    const dir = path.join(root, name);
    mkdirSync(dir, { recursive: true });
    for (const [key, value] of Object.entries(attributes)) {
      writeFileSync(path.join(dir, key), `${value}\n`);
    }
  }

  it("reads a board with no battery as charging", () => {
    const root = tempDir();
    supply(root, "AC", { type: "Mains", online: "1" });
    expect(readPowerSupply(root)).toEqual({
      batteryPercent: -1,
      charging: true,
    });
    expect(readPowerSupply(path.join(root, "missing"))).toEqual({
      batteryPercent: -1,
      charging: true,
    });
  });

  it("reads a battery, and ignores a peripheral's own", () => {
    const root = tempDir();
    supply(root, "hidpp_battery_0", {
      type: "Battery",
      scope: "Device",
      capacity: "5",
    });
    supply(root, "BAT0", {
      type: "Battery",
      capacity: "64",
      status: "Discharging",
    });
    expect(readPowerSupply(root)).toEqual({
      batteryPercent: 64,
      charging: false,
    });
  });
});
