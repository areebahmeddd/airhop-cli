import { beforeEach, describe, expect, it } from "vitest";
import {
  readNodeLocation,
  writeNodeLocation,
} from "../../src/storage/node-location";
import { useTempStorage } from "../temp-storage";

describe("the node's location", () => {
  beforeEach(() => {
    useTempStorage();
  });

  it("is unset, then set, then cleared", () => {
    expect(readNodeLocation()).toBeNull();
    writeNodeLocation({ lat: 37.7749, lng: -122.4194 });
    expect(readNodeLocation()).toEqual({ lat: 37.7749, lng: -122.4194 });
    writeNodeLocation(null);
    expect(readNodeLocation()).toBeNull();
  });

  it("refuses a place off the globe", () => {
    expect(() => writeNodeLocation({ lat: 91, lng: 0 })).toThrow(RangeError);
    expect(() => writeNodeLocation({ lat: 0, lng: Number.NaN })).toThrow(
      RangeError,
    );
  });
});
