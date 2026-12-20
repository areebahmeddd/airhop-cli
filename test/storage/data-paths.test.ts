import { describe, expect, it } from "vitest";
import {
  clientSocketCandidates,
  dataPathsFor,
  isSharedSocket,
  resolveDataDir,
  resolveSocketPath,
  SYSTEM_SOCKET,
} from "../../src/storage/data-paths";

describe("data paths", () => {
  it("prefers a flag, then AIRHOP_DATA_DIR, then systemd's StateDirectory, then XDG", () => {
    expect(resolveDataDir({ dataDir: "/a" }, { AIRHOP_DATA_DIR: "/b" })).toBe(
      "/a",
    );
    expect(
      resolveDataDir({}, { AIRHOP_DATA_DIR: "/b", STATE_DIRECTORY: "/c" }),
    ).toBe("/b");
    expect(resolveDataDir({}, { STATE_DIRECTORY: "/c:/d" })).toBe("/c");
    expect(resolveDataDir({}, { XDG_DATA_HOME: "/x" })).toBe("/x/airhop");
    expect(resolveDataDir({}, { XDG_DATA_HOME: "relative" })).toMatch(
      /\.local\/share\/airhop$/,
    );
  });

  it("puts the socket in the runtime directory, or the data directory without one", () => {
    expect(resolveSocketPath({}, { RUNTIME_DIRECTORY: "/run/airhop" })).toBe(
      SYSTEM_SOCKET,
    );
    expect(resolveSocketPath({}, { XDG_RUNTIME_DIR: "/run/user/1000" })).toBe(
      "/run/user/1000/airhop/airhop.sock",
    );
    expect(resolveSocketPath({}, { AIRHOP_DATA_DIR: "/d" })).toBe(
      "/d/airhop.sock",
    );
  });

  it("has a client try its own socket, then the system service's", () => {
    expect(clientSocketCandidates({}, { XDG_RUNTIME_DIR: "/r" })).toEqual([
      "/r/airhop/airhop.sock",
      SYSTEM_SOCKET,
    ]);
    expect(clientSocketCandidates({ socketPath: "/s.sock" }, {})).toEqual([
      "/s.sock",
    ]);
  });

  it("shares only the service's socket, or one in a unit's runtime directory", () => {
    expect(isSharedSocket(SYSTEM_SOCKET, {})).toBe(true);
    expect(
      isSharedSocket("/run/unit/a.sock", { RUNTIME_DIRECTORY: "/run/unit" }),
    ).toBe(true);
    expect(
      isSharedSocket("/run/user/1000/airhop/airhop.sock", {
        RUNTIME_DIRECTORY: "",
      }),
    ).toBe(false);
    expect(isSharedSocket("/run/user/1000/airhop/airhop.sock", {})).toBe(false);
  });

  it("lays out the data directory", () => {
    const paths = dataPathsFor("/d");
    expect(paths.keychainFile).toBe("/d/keychain.json");
    expect(paths.downloadsDir).toBe("/d/downloads");
  });
});
