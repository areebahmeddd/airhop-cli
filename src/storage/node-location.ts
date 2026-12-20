// Where this node stands, set by its owner, since a Raspberry Pi has no GPS.
//
// The expo-location shim reports it as the device's position, so Airhop's
// named location channels (#block to #region) and the bridge find their cell
// exactly as a phone with a fix would. Nothing here leaves the node: Airhop
// publishes only the truncated geohash of a cell, never the coordinates.

import { openPartition } from "./kv-store";

const PARTITION = "airhop-cli-location";
const LAT = "lat";
const LNG = "lng";

export interface NodeLocation {
  lat: number;
  lng: number;
}

export function isValidLocation(location: NodeLocation): boolean {
  return (
    Number.isFinite(location.lat) &&
    Number.isFinite(location.lng) &&
    Math.abs(location.lat) <= 90 &&
    Math.abs(location.lng) <= 180
  );
}

export function readNodeLocation(): NodeLocation | null {
  const partition = openPartition(PARTITION);
  const lat = partition.getNumber(LAT);
  const lng = partition.getNumber(LNG);
  if (lat === undefined || lng === undefined) return null;
  const location = { lat, lng };
  return isValidLocation(location) ? location : null;
}

export function writeNodeLocation(location: NodeLocation | null): void {
  const partition = openPartition(PARTITION);
  if (location === null) {
    partition.clearAll();
    return;
  }
  if (!isValidLocation(location)) {
    throw new RangeError(
      "Latitude must be within ±90 and longitude within ±180",
    );
  }
  partition.set(LAT, location.lat);
  partition.set(LNG, location.lng);
}
