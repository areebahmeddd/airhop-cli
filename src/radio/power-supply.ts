// The battery and charger as the kernel reports them, for Airhop's power
// policy (getRadioState and powerStateChanged).
//
// A Pi on a wall supply has no battery at all, and reads as charging: the
// policy then runs the radios flat out, which is right for a node with
// nothing to save. A board on a UPS HAT or a laptop reports a real battery
// through the same sysfs class.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const POWER_SUPPLY_ROOT = "/sys/class/power_supply";

export interface PowerSupply {
  // 0 to 100, or -1 when there is no battery to report.
  batteryPercent: number;
  charging: boolean;
}

function readAttribute(dir: string, name: string): string | null {
  try {
    return readFileSync(path.join(dir, name), "utf8").trim();
  } catch {
    return null;
  }
}

export function readPowerSupply(root: string = POWER_SUPPLY_ROOT): PowerSupply {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return { batteryPercent: -1, charging: true };
  }
  let batteryPercent = -1;
  let batteryStatus: string | null = null;
  let externalOnline = false;
  for (const entry of entries) {
    const dir = path.join(root, entry);
    const type = readAttribute(dir, "type");
    // A peripheral's own battery (a mouse, a headset) reports scope Device and
    // says nothing about what powers this machine.
    if (readAttribute(dir, "scope") === "Device") continue;
    if (type === "Battery") {
      const capacity = Number(readAttribute(dir, "capacity"));
      if (
        batteryPercent < 0 &&
        Number.isInteger(capacity) &&
        capacity >= 0 &&
        capacity <= 100
      ) {
        batteryPercent = capacity;
        batteryStatus = readAttribute(dir, "status");
      }
    } else if (readAttribute(dir, "online") === "1") {
      externalOnline = true;
    }
  }
  if (batteryPercent < 0) return { batteryPercent: -1, charging: true };
  const charging =
    externalOnline ||
    batteryStatus === "Charging" ||
    batteryStatus === "Full" ||
    batteryStatus === "Not charging";
  return { batteryPercent, charging };
}
