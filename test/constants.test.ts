// Values this repository repeats from Airhop, held equal to Airhop's own: a
// different characteristic would split the network, a different file cap
// would refuse files the daemon accepts.

import { MAX_FILE_BYTES as AIRHOP_MAX_FILE_BYTES } from "@core/mesh/wire/file-packet";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cliRoot } from "../scripts/aliases.mjs";
import { MAX_FILE_BYTES, MAX_READ_LIMIT } from "../src/api/protocol";
import { CHARACTERISTIC_UUID } from "../src/radio/bluez-ble-module";
import {
  BELL_GAP_MS,
  ROOM_REPLAY_WINDOW_MS,
} from "../src/tui/chat-screen-model";
import { WORDMARK } from "../src/tui/wordmark";
import { useTempStorage } from "./temp-storage";

function airhopSource(file: string): string {
  return readFileSync(path.join(cliRoot, "airhop", file), "utf8");
}

describe("values shared with Airhop", () => {
  it("uses the characteristic UUID both Airhop radios serve", () => {
    const kotlin = airhopSource(
      "android/app/src/main/java/org/onemindlabs/airhop/ble/AirhopBLEModule.kt",
    );
    const swift = airhopSource("ios/Airhop/AirhopBLEModule.swift");
    const upper = CHARACTERISTIC_UUID.toUpperCase();
    expect(kotlin).toContain(`UUID.fromString("${upper}")`);
    expect(swift).toContain(`CBUUID(string: "${upper}")`);
  });

  it("caps files where Airhop does", () => {
    expect(MAX_FILE_BYTES).toBe(AIRHOP_MAX_FILE_BYTES);
  });

  it("reads as far back as Airhop's longest thread keeps", async () => {
    // The chat store opens its storage as it loads.
    useTempStorage();
    const airhop = await import("@store/chat-store");
    expect(MAX_READ_LIMIT).toBe(airhop.MAX_PRIVATE_THREAD_MESSAGES);
  });

  it("holds saved downloads to Airhop's received media quota", async () => {
    // Airhop keeps the quota to itself, so it is read from the source.
    const declared = /const INCOMING_QUOTA_BYTES = ([\d\s*]+);/.exec(
      airhopSource("src/services/attachment-cache.ts"),
    )?.[1];
    expect(declared).toBeDefined();
    const bytes = declared
      ?.split("*")
      .reduce((product, factor) => product * Number(factor), 1);
    // Downloads opens the chat store as it loads.
    useTempStorage();
    const { SAVED_QUOTA_BYTES } = await import("../src/daemon/downloads");
    expect(bytes).toBe(SAVED_QUOTA_BYTES);
  });

  it("treats late public messages as replayed history where Airhop does", async () => {
    // Airhop's policy module opens its settings store as it loads.
    useTempStorage();
    const airhop = await import("@services/notification-policy");
    expect(ROOM_REPLAY_WINDOW_MS).toBe(airhop.ROOM_REPLAY_WINDOW_MS);
  });

  it("rings the bell no more often than Airhop's arrival haptic", () => {
    // Airhop keeps the cooldown to itself, so it is read from the source.
    const declared = /const ARRIVED_COOLDOWN_MS = ([\d_]+);/.exec(
      airhopSource("src/services/notification-service.ts"),
    )?.[1];
    expect(Number(declared?.replaceAll("_", ""))).toBe(BELL_GAP_MS);
  });

  it("caps a group or private channel message where Airhop's composer does", async () => {
    const declared = /maxLength=\{(\d+)\}/.exec(
      airhopSource("src/features/chat/message-thread.tsx"),
    )?.[1];
    // Views open the chat store as they load.
    useTempStorage();
    const { SEALED_MESSAGE_MAX_CHARS } = await import("../src/daemon/views");
    expect(Number(declared)).toBe(SEALED_MESSAGE_MAX_CHARS);
  });

  it("draws the wordmark Airhop's README draws", () => {
    const block =
      /```text\n([\s\S]*?)\n```/.exec(airhopSource("README.md"))?.[1] ?? "";
    expect(block.split("\n").map((line) => line.trimEnd())).toEqual(WORDMARK);
  });
});
