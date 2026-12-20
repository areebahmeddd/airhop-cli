// expo-location for Node. A Raspberry Pi has no GPS, so the position is the
// one its owner set (`airhop location set`, src/storage/node-location.ts).
// With none set, permission reads as denied, which is how Airhop already
// treats a phone without location: named location channels run over Bluetooth
// only, the bridge stays idle, and cells joined by geohash work regardless.

import { readNodeLocation } from "../src/storage/node-location";

export enum PermissionStatus {
  DENIED = "denied",
  GRANTED = "granted",
  UNDETERMINED = "undetermined",
}

export enum Accuracy {
  Lowest = 1,
  Low = 2,
  Balanced = 3,
  High = 4,
  Highest = 5,
  BestForNavigation = 6,
}

export interface LocationPermissionResponse {
  status: PermissionStatus;
  granted: boolean;
  canAskAgain: boolean;
  expires: "never" | number;
}

export interface LocationObjectCoords {
  latitude: number;
  longitude: number;
  altitude: number | null;
  accuracy: number | null;
  altitudeAccuracy: number | null;
  heading: number | null;
  speed: number | null;
}

export interface LocationObject {
  coords: LocationObjectCoords;
  timestamp: number;
  mocked?: boolean;
}

export interface LocationGeocodedAddress {
  city: string | null;
  district: string | null;
  streetNumber: string | null;
  street: string | null;
  region: string | null;
  subregion: string | null;
  country: string | null;
  postalCode: string | null;
  name: string | null;
  isoCountryCode: string | null;
  timezone: string | null;
  formattedAddress: string | null;
}

export interface LocationOptions {
  accuracy?: Accuracy;
  mayShowUserSettingsDialog?: boolean;
  timeInterval?: number;
  distanceInterval?: number;
}

export interface LocationLastKnownOptions {
  maxAge?: number;
  requiredAccuracy?: number;
}

function permission(): LocationPermissionResponse {
  const granted = readNodeLocation() !== null;
  return {
    status: granted ? PermissionStatus.GRANTED : PermissionStatus.DENIED,
    granted,
    // There is no prompt to show; the owner sets a location with a command.
    canAskAgain: false,
    expires: "never",
  };
}

// A fixed position is current at every reading. Its accuracy is unknown, which
// Airhop treats as good enough for a cell.
function position(): LocationObject | null {
  const location = readNodeLocation();
  if (location === null) return null;
  return {
    coords: {
      latitude: location.lat,
      longitude: location.lng,
      altitude: null,
      accuracy: null,
      altitudeAccuracy: null,
      heading: null,
      speed: null,
    },
    timestamp: Date.now(),
  };
}

export async function getForegroundPermissionsAsync(): Promise<LocationPermissionResponse> {
  return permission();
}

export async function requestForegroundPermissionsAsync(): Promise<LocationPermissionResponse> {
  return permission();
}

export async function getLastKnownPositionAsync(
  _options?: LocationLastKnownOptions,
): Promise<LocationObject | null> {
  return position();
}

export async function getCurrentPositionAsync(
  _options?: LocationOptions,
): Promise<LocationObject> {
  const current = position();
  if (current === null) {
    throw Object.assign(new Error("No location is set for this node"), {
      code: "E_LOCATION_UNAVAILABLE",
    });
  }
  return current;
}

export async function reverseGeocodeAsync(_location: {
  latitude: number;
  longitude: number;
}): Promise<LocationGeocodedAddress[]> {
  return [];
}

export async function hasServicesEnabledAsync(): Promise<boolean> {
  return readNodeLocation() !== null;
}
