import type { StoredGroup } from "@store/group-store";
import { beforeEach, describe, expect, it } from "vitest";
import { ErrorCode } from "../../src/api/protocol";
import { RpcError } from "../../src/api/rpc-error";
import { useTempStorage } from "../temp-storage";

// Airhop's stores open their partitions as they load.
async function load() {
  const references = await import("../../src/daemon/references");
  const { usePeerStore } = await import("@store/peer-store");
  const { useGroupStore } = await import("@store/group-store");
  usePeerStore.setState({ peers: new Map() });
  useGroupStore.setState({ groups: [] });
  const meet = (peerID: string, nickname: string): void => {
    usePeerStore.getState().upsertPeer({
      peerID,
      nickname,
      lastSeenMs: Date.now(),
      noisePubKeyHex: "00".repeat(32),
    });
  };
  const form = (groupID: string, name: string): void => {
    const group: StoredGroup = {
      groupID,
      name,
      epoch: 0,
      members: [],
      creatorFingerprint: "",
      key: "00".repeat(32),
    };
    useGroupStore.setState({
      groups: [...useGroupStore.getState().groups, group],
    });
  };
  return { ...references, meet, form };
}

function caught(run: () => unknown): RpcError {
  try {
    run();
  } catch (error) {
    if (error instanceof RpcError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

const MAYA = "0011223344556677";
const MAYA_TOO = "8899aabbccddeeff";
const NOOR = "1122334455667788";

describe("resolvePeer", () => {
  beforeEach(() => {
    useTempStorage();
  });

  it("takes a peer ID in any case, and a name with or without @", async () => {
    const { resolvePeer, meet } = await load();
    meet(NOOR, "noor");
    expect(resolvePeer(NOOR.toUpperCase())).toBe(NOOR);
    expect(resolvePeer("noor")).toBe(NOOR);
    expect(resolvePeer("@noor")).toBe(NOOR);
  });

  it("refuses a name two peers share, listing both, rather than guessing", async () => {
    const { resolvePeer, meet } = await load();
    meet(MAYA, "maya");
    meet(MAYA_TOO, "maya");
    const error = caught(() => resolvePeer("maya"));
    expect(error.code).toBe(ErrorCode.Ambiguous);
    const { matches } = error.data as { matches: string[] };
    expect(matches).toHaveLength(2);
    expect(matches.some((m) => m.endsWith(MAYA))).toBe(true);
    expect(matches.some((m) => m.endsWith(MAYA_TOO))).toBe(true);
    expect(resolvePeer(`maya#${MAYA.slice(-4)}`)).toBe(MAYA);
  });

  it("says a name nobody answers to is not found", async () => {
    const { resolvePeer } = await load();
    expect(caught(() => resolvePeer("nobody")).code).toBe(ErrorCode.NotFound);
  });
});

describe("resolveGroup", () => {
  beforeEach(() => {
    useTempStorage();
  });

  it("takes a group's key, its bare id or its name", async () => {
    const { resolveGroup, form } = await load();
    const id = "ab".repeat(16);
    form(id, "Harbor Crew");
    expect(resolveGroup(`group:${id}`)).toBe(id);
    expect(resolveGroup(id.toUpperCase())).toBe(id);
    expect(resolveGroup("#harbor crew")).toBe(id);
  });

  it("refuses a name two groups share, and an unknown one", async () => {
    const { resolveGroup, form } = await load();
    form("ab".repeat(16), "crew");
    form("cd".repeat(16), "crew");
    expect(caught(() => resolveGroup("crew")).code).toBe(ErrorCode.Ambiguous);
    expect(caught(() => resolveGroup("nobody")).code).toBe(ErrorCode.NotFound);
  });
});

describe("resolveChat", () => {
  beforeEach(() => {
    useTempStorage();
  });

  it("opens a DM by its key or by the peer's name only when asked to create one", async () => {
    const { resolveChat, meet } = await load();
    meet(NOOR, "noor");
    expect(resolveChat(`dm:${NOOR.toUpperCase()}`)).toBe(`dm:${NOOR}`);
    expect(caught(() => resolveChat("noor")).code).toBe(ErrorCode.NotFound);
    expect(resolveChat("noor", { create: true })).toBe(`dm:${NOOR}`);
  });

  it("says a room name nobody has joined is not found, without trying it as a peer", async () => {
    const { resolveChat } = await load();
    expect(caught(() => resolveChat("#nowhere")).code).toBe(ErrorCode.NotFound);
  });
});
