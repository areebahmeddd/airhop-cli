import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  Directory,
  File,
  Paths,
  mimeTypeForName,
} from "../../shims/expo-file-system";
import { useTempStorage } from "../temp-storage";

let dir: string;
beforeEach(() => {
  dir = useTempStorage();
});

describe("expo-file-system", () => {
  it("writes, reads, copies and deletes files under the data directory", async () => {
    const file = new File(Paths.cache, "a.txt");
    file.create();
    file.writeSync("hello");
    expect(file.exists).toBe(true);
    expect(await file.text()).toBe("hello");
    expect(file.uri.startsWith("file://")).toBe(true);
    const copy = new File(Paths.cache, "b.txt");
    file.copySync(copy);
    expect(copy.textSync()).toBe("hello");
    file.delete();
    expect(file.exists).toBe(false);
    expect(new File(copy.uri).exists).toBe(true);
  });

  it("lists a directory", () => {
    const sub = path.join(dir, "cache", "sub");
    mkdirSync(sub);
    writeFileSync(path.join(sub, "x.bin"), "x");
    const names = new Directory(sub).list().map((entry) => entry.name);
    expect(names).toEqual(["x.bin"]);
  });

  it("names the types Airhop sends", () => {
    expect(mimeTypeForName("photo.JPG")).toBe("image/jpeg");
    expect(mimeTypeForName("blob")).toBe("application/octet-stream");
  });
});
