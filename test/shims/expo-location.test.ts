import { beforeEach, describe, expect, it } from "vitest";
import * as Location from "../../shims/expo-location";
import { writeNodeLocation } from "../../src/storage/node-location";
import { useTempStorage } from "../temp-storage";

beforeEach(() => {
  useTempStorage();
});

describe("expo-location", () => {
  it("is denied with no location set", async () => {
    expect((await Location.getForegroundPermissionsAsync()).granted).toBe(
      false,
    );
    expect(await Location.getLastKnownPositionAsync()).toBeNull();
    await expect(Location.getCurrentPositionAsync()).rejects.toThrow(
      /No location/,
    );
    expect(await Location.hasServicesEnabledAsync()).toBe(false);
  });

  it("reports the node's location as a current fix once one is set", async () => {
    writeNodeLocation({ lat: 51.5, lng: -0.12 });
    const permission = await Location.requestForegroundPermissionsAsync();
    expect(permission.status).toBe(Location.PermissionStatus.GRANTED);
    const fix = await Location.getLastKnownPositionAsync();
    expect(fix?.coords.latitude).toBe(51.5);
    expect(fix?.coords.longitude).toBe(-0.12);
    expect(fix?.coords.accuracy).toBeNull();
    expect(Math.abs((fix?.timestamp ?? 0) - Date.now())).toBeLessThan(1000);
  });
});
