// expo-file-system's object API (File, Directory, Paths) over node:fs.
//
// Paths.cache and Paths.document are folders in the node's data directory.
// Airhop writes received attachments to the cache under its own names and
// retires them on its own schedule; the node copies each one out to the
// downloads folder as it arrives (src/daemon/downloads.ts).
//
// The semantics follow Expo's native modules where Airhop depends on them:
// delete() of a missing entry throws, create() of an existing file throws
// unless told to overwrite, and move() repoints the moved object at its new
// place.

import {
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { storagePaths } from "../src/storage/storage-root";

export type FileCreateOptions = {
  intermediates?: boolean;
  overwrite?: boolean;
};
export type DirectoryCreateOptions = {
  intermediates?: boolean;
  overwrite?: boolean;
  idempotent?: boolean;
};
export type RelocationOptions = { overwrite?: boolean };

export enum EncodingType {
  UTF8 = "utf8",
  Base64 = "base64",
}

export type FileWriteOptions = {
  encoding?: EncodingType | "utf8" | "base64";
  append?: boolean;
};

export enum FileMode {
  ReadWrite = "rw",
  ReadOnly = "r",
  WriteOnly = "w",
  Append = "wa",
  Truncate = "wt",
}

export type FileInfo = {
  exists: boolean;
  uri?: string;
  size?: number;
  modificationTime?: number;
  creationTime?: number;
  md5?: string;
};

export type DirectoryInfo = {
  exists: boolean;
  uri?: string;
  size?: number;
  modificationTime?: number;
  creationTime?: number;
  files?: string[];
};

export type PathInfo = { exists: boolean; isDirectory: boolean | null };

type UriPart = string | File | Directory;

function toPath(part: UriPart): string {
  if (typeof part !== "string") return part.path;
  return part.startsWith("file:") ? fileURLToPath(part) : part;
}

function joinParts(parts: UriPart[]): string {
  if (parts.length === 0)
    throw new Error("A file system path needs at least one part");
  const [first, ...rest] = parts;
  return path.resolve(toPath(first), ...rest.map(toPath));
}

function fsError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isDirectoryPath(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function destinationFor(source: string, destination: File | Directory): string {
  return destination instanceof Directory
    ? path.join(destination.path, path.basename(source))
    : destination.path;
}

// Enough to name what Airhop sends and receives; anything else is opaque.
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  mp4: "video/mp4",
  mov: "video/quicktime",
  m4a: "audio/mp4",
  aac: "audio/aac",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  opus: "audio/opus",
  wav: "audio/wav",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  zip: "application/zip",
};

export function mimeTypeForName(name: string): string {
  const ext = path.extname(name).slice(1).toLowerCase();
  return MIME_BY_EXTENSION[ext] ?? "application/octet-stream";
}

export class FileHandle {
  offset: number | null = 0;
  private fd: number | null;

  constructor(file: string, mode: FileMode) {
    const flags: Record<FileMode, string> = {
      [FileMode.ReadWrite]: "r+",
      [FileMode.ReadOnly]: "r",
      [FileMode.WriteOnly]: "w",
      [FileMode.Append]: "a",
      [FileMode.Truncate]: "w",
    };
    this.fd = openSync(file, flags[mode]);
  }

  get size(): number | null {
    return this.fd === null ? null : fstatSync(this.fd).size;
  }

  close(): void {
    if (this.fd !== null) closeSync(this.fd);
    this.fd = null;
    this.offset = null;
  }

  readBytesSync(length: number): Uint8Array<ArrayBuffer> {
    if (this.fd === null) throw fsError("ERR_CLOSED", "File handle is closed");
    const buffer = new Uint8Array(length);
    const read = readSync(this.fd, buffer, 0, length, this.offset ?? 0);
    this.offset = (this.offset ?? 0) + read;
    return buffer.slice(0, read);
  }

  async readBytes(length: number): Promise<Uint8Array<ArrayBuffer>> {
    return this.readBytesSync(length);
  }

  writeBytesSync(bytes: Uint8Array): void {
    if (this.fd === null) throw fsError("ERR_CLOSED", "File handle is closed");
    const written = writeSync(
      this.fd,
      bytes,
      0,
      bytes.length,
      this.offset ?? 0,
    );
    this.offset = (this.offset ?? 0) + written;
  }

  async writeBytes(bytes: Uint8Array): Promise<void> {
    this.writeBytesSync(bytes);
  }
}

export class File {
  path: string;

  constructor(...uris: UriPart[]) {
    this.path = joinParts(uris);
  }

  get uri(): string {
    return pathToFileURL(this.path).href;
  }

  get name(): string {
    return path.basename(this.path);
  }

  get extension(): string {
    return path.extname(this.path);
  }

  get parentDirectory(): Directory {
    return new Directory(path.dirname(this.path));
  }

  get exists(): boolean {
    try {
      return statSync(this.path).isFile();
    } catch {
      return false;
    }
  }

  get size(): number {
    try {
      return statSync(this.path).size;
    } catch {
      return 0;
    }
  }

  get md5(): string | null {
    return null;
  }

  get modificationTime(): number | null {
    return this.exists ? statSync(this.path).mtimeMs : null;
  }

  get lastModified(): number | null {
    return this.modificationTime;
  }

  get creationTime(): number | null {
    return this.exists ? statSync(this.path).birthtimeMs : null;
  }

  get type(): string {
    return mimeTypeForName(this.name);
  }

  validatePath(): void {
    if (isDirectoryPath(this.path)) {
      throw fsError("ERR_NOT_A_FILE", `${this.path} is a directory`);
    }
  }

  create(options: FileCreateOptions = {}): void {
    this.validatePath();
    if (this.exists && options.overwrite !== true) {
      throw fsError("EEXIST", `${this.path} already exists`);
    }
    if (options.intermediates === true) {
      mkdirSync(path.dirname(this.path), { recursive: true });
    }
    writeFileSync(this.path, new Uint8Array(0));
  }

  delete(): void {
    if (!this.exists) throw fsError("ENOENT", `${this.path} does not exist`);
    rmSync(this.path);
  }

  textSync(): string {
    return readFileSync(this.path, "utf8");
  }

  async text(): Promise<string> {
    return this.textSync();
  }

  base64Sync(): string {
    return readFileSync(this.path).toString("base64");
  }

  async base64(): Promise<string> {
    return this.base64Sync();
  }

  bytesSync(): Uint8Array<ArrayBuffer> {
    const buffer = readFileSync(this.path);
    return new Uint8Array(
      buffer.buffer.slice(
        buffer.byteOffset,
        buffer.byteOffset + buffer.byteLength,
      ),
    );
  }

  async bytes(): Promise<Uint8Array<ArrayBuffer>> {
    return this.bytesSync();
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    return this.bytesSync().buffer;
  }

  writeSync(
    content: string | Uint8Array | ArrayBuffer,
    options: FileWriteOptions = {},
  ): void {
    let data: Uint8Array;
    if (typeof content === "string") {
      data = Buffer.from(
        content,
        options.encoding === "base64" ? "base64" : "utf8",
      );
    } else {
      data = content instanceof Uint8Array ? content : new Uint8Array(content);
    }
    writeFileSync(this.path, data, {
      flag: options.append === true ? "a" : "w",
    });
  }

  async write(
    content: string | Uint8Array | ArrayBuffer,
    options?: FileWriteOptions,
  ): Promise<void> {
    this.writeSync(content, options);
  }

  info(): FileInfo {
    if (!this.exists) return { exists: false, uri: this.uri };
    const stats = statSync(this.path);
    return {
      exists: true,
      uri: this.uri,
      size: stats.size,
      modificationTime: stats.mtimeMs,
      creationTime: stats.birthtimeMs,
    };
  }

  copySync(
    destination: File | Directory,
    options: RelocationOptions = {},
  ): void {
    const target = destinationFor(this.path, destination);
    if (existsSync(target) && options.overwrite !== true) {
      throw fsError("EEXIST", `${target} already exists`);
    }
    copyFileSync(this.path, target);
  }

  async copy(
    destination: File | Directory,
    options?: RelocationOptions,
  ): Promise<void> {
    this.copySync(destination, options);
  }

  moveSync(
    destination: File | Directory,
    options: RelocationOptions = {},
  ): void {
    const target = destinationFor(this.path, destination);
    if (existsSync(target) && options.overwrite !== true) {
      throw fsError("EEXIST", `${target} already exists`);
    }
    try {
      renameSync(this.path, target);
    } catch (error) {
      // Across file systems (a USB stick, a tmpfs /tmp) a rename cannot move.
      if ((error as { code?: string }).code !== "EXDEV") throw error;
      copyFileSync(this.path, target);
      rmSync(this.path);
    }
    this.path = target;
  }

  async move(
    destination: File | Directory,
    options?: RelocationOptions,
  ): Promise<void> {
    this.moveSync(destination, options);
  }

  rename(newName: string): void {
    const target = path.join(path.dirname(this.path), newName);
    renameSync(this.path, target);
    this.path = target;
  }

  open(mode: FileMode = FileMode.ReadWrite): FileHandle {
    return new FileHandle(this.path, mode);
  }
}

export class Directory {
  path: string;

  constructor(...uris: UriPart[]) {
    this.path = joinParts(uris);
  }

  get uri(): string {
    const href = pathToFileURL(this.path).href;
    return href.endsWith("/") ? href : `${href}/`;
  }

  get name(): string {
    return path.basename(this.path);
  }

  get parentDirectory(): Directory {
    return new Directory(path.dirname(this.path));
  }

  get exists(): boolean {
    return isDirectoryPath(this.path);
  }

  get size(): number | null {
    if (!this.exists) return null;
    let total = 0;
    for (const entry of this.list()) {
      total += entry instanceof File ? entry.size : (entry.size ?? 0);
    }
    return total;
  }

  validatePath(): void {
    if (existsSync(this.path) && !isDirectoryPath(this.path)) {
      throw fsError("ERR_NOT_A_DIRECTORY", `${this.path} is a file`);
    }
  }

  create(options: DirectoryCreateOptions = {}): void {
    this.validatePath();
    if (this.exists) {
      if (options.idempotent === true) return;
      if (options.overwrite !== true) {
        throw fsError("EEXIST", `${this.path} already exists`);
      }
      rmSync(this.path, { recursive: true });
    }
    mkdirSync(this.path, { recursive: options.intermediates === true });
  }

  delete(): void {
    if (!this.exists) throw fsError("ENOENT", `${this.path} does not exist`);
    rmSync(this.path, { recursive: true });
  }

  list(): (Directory | File)[] {
    return readdirSync(this.path, { withFileTypes: true }).map((entry) =>
      entry.isDirectory()
        ? new Directory(this.path, entry.name)
        : new File(this.path, entry.name),
    );
  }

  listAsRecords(): { isDirectory: boolean; uri: string }[] {
    return this.list().map((entry) => ({
      isDirectory: entry instanceof Directory,
      uri: entry.uri,
    }));
  }

  info(): DirectoryInfo {
    if (!this.exists) return { exists: false, uri: this.uri };
    const stats = statSync(this.path);
    return {
      exists: true,
      uri: this.uri,
      size: this.size ?? 0,
      modificationTime: stats.mtimeMs,
      creationTime: stats.birthtimeMs,
      files: readdirSync(this.path),
    };
  }

  createFile(name: string, _mimeType: string | null): File {
    const file = new File(this.path, name);
    file.create();
    return file;
  }

  createDirectory(name: string): Directory {
    const dir = new Directory(this.path, name);
    dir.create();
    return dir;
  }

  copySync(
    destination: File | Directory,
    options: RelocationOptions = {},
  ): void {
    const target = destinationFor(this.path, destination);
    cpSync(this.path, target, {
      recursive: true,
      force: options.overwrite === true,
      errorOnExist: options.overwrite !== true,
    });
  }

  async copy(
    destination: File | Directory,
    options?: RelocationOptions,
  ): Promise<void> {
    this.copySync(destination, options);
  }

  moveSync(
    destination: File | Directory,
    options: RelocationOptions = {},
  ): void {
    const target = destinationFor(this.path, destination);
    if (existsSync(target) && options.overwrite !== true) {
      throw fsError("EEXIST", `${target} already exists`);
    }
    renameSync(this.path, target);
    this.path = target;
  }

  async move(
    destination: File | Directory,
    options?: RelocationOptions,
  ): Promise<void> {
    this.moveSync(destination, options);
  }

  rename(newName: string): void {
    const target = path.join(path.dirname(this.path), newName);
    renameSync(this.path, target);
    this.path = target;
  }
}

export class Paths {
  static get cache(): Directory {
    return new Directory(storagePaths().cacheDir);
  }

  static get document(): Directory {
    return new Directory(storagePaths().documentsDir);
  }

  // Nothing ships beside the executable; the documents folder stands in so a
  // caller gets a real directory rather than a crash.
  static get bundle(): Directory {
    return new Directory(storagePaths().documentsDir);
  }

  static get totalDiskSpace(): number {
    const s = statfsSync(storagePaths().dataDir);
    return s.blocks * s.bsize;
  }

  static get availableDiskSpace(): number {
    const s = statfsSync(storagePaths().dataDir);
    return s.bavail * s.bsize;
  }

  static info(...uris: string[]): PathInfo {
    const target = joinParts(uris);
    if (!existsSync(target)) return { exists: false, isDirectory: null };
    return { exists: true, isDirectory: isDirectoryPath(target) };
  }

  static join(...paths: (string | File | Directory)[]): string {
    return pathToFileURL(joinParts(paths)).href;
  }

  static dirname(p: string | File | Directory): string {
    return path.dirname(toPath(p));
  }

  static basename(p: string | File | Directory, ext?: string): string {
    return path.basename(toPath(p), ext);
  }

  static extname(p: string | File | Directory): string {
    return path.extname(toPath(p));
  }
}
