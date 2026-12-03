import { constants as fsConstants } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
} from "node:fs/promises";
import { join, parse, relative, resolve, sep } from "node:path";
import { createGunzip, createGzip } from "node:zlib";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const BLOCK = 512;
const MAX_METADATA = 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });

interface TarEntry {
  name: string;
  type: "file" | "directory";
  size: number;
  mode: number;
}

class ByteReader {
  private readonly iterator: AsyncIterator<Buffer>;
  private buffered = Buffer.alloc(0);

  constructor(private readonly stream: Readable) {
    this.iterator = stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  }

  destroy(): void {
    this.stream.destroy();
  }

  async read(size: number): Promise<Buffer | null> {
    if (size === 0) return Buffer.alloc(0);
    while (this.buffered.length < size) {
      const next = await this.iterator.next();
      if (next.done) return null;
      this.buffered = this.buffered.length
        ? Buffer.concat([this.buffered, Buffer.from(next.value)])
        : Buffer.from(next.value);
    }
    const result = this.buffered.subarray(0, size);
    this.buffered = this.buffered.subarray(size);
    return result;
  }

  async skip(size: number): Promise<void> {
    let remaining = size;
    while (remaining > 0) {
      const chunk = await this.read(Math.min(remaining, 64 * 1024));
      if (!chunk) throw new Error("Truncated tar archive");
      remaining -= chunk.length;
    }
  }

}

function field(buffer: Buffer, offset: number, length: number): string {
  const end = buffer.indexOf(0, offset);
  return buffer.subarray(offset, end === -1 || end >= offset + length ? offset + length : end).toString("utf8");
}

function octal(buffer: Buffer, offset: number, length: number): number {
  const raw = buffer.subarray(offset, offset + length).toString("ascii").replace(/\0.*$/s, "").trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) throw new Error("Invalid tar numeric field");
  const value = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(value)) throw new Error("Tar entry is too large");
  return value;
}

function validateHeader(header: Buffer): void {
  const expected = octal(header, 148, 8);
  let actual = 0;
  for (let index = 0; index < BLOCK; index++) {
    actual += index >= 148 && index < 156 ? 32 : header[index]!;
  }
  if (expected !== actual) throw new Error("Invalid tar header checksum");
}

function safeMemberName(raw: string, directory: boolean): string {
  if (!raw || raw.startsWith("/") || raw.includes("\\") || raw.includes("\0")) {
    throw new Error("Unsicherer Archivpfad oder Dateityp");
  }
  const parts = raw.split("/").filter((part) => part !== "" && part !== ".");
  if (!parts.length || parts.some((part) => part === ".." || part.includes(":"))) {
    throw new Error("Unsicherer Archivpfad oder Dateityp");
  }
  const normalized = parts.join("/");
  return directory ? normalized : normalized;
}

function parsePax(data: Buffer): Record<string, string> {
  const result: Record<string, string> = {};
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(32, offset);
    if (space < 0) throw new Error("Invalid PAX metadata");
    const recordLength = Number.parseInt(data.subarray(offset, space).toString("ascii"), 10);
    if (!Number.isInteger(recordLength) || recordLength <= space - offset + 1 || offset + recordLength > data.length) {
      throw new Error("Invalid PAX metadata");
    }
    const record = utf8.decode(data.subarray(space + 1, offset + recordLength - 1));
    const separator = record.indexOf("=");
    if (separator <= 0) throw new Error("Invalid PAX metadata");
    const key = record.slice(0, separator);
    if (key === "path" || key === "size") result[key] = record.slice(separator + 1);
    offset += recordLength;
  }
  return result;
}

async function sourceStream(path: string): Promise<Readable> {
  const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  let regular: boolean;
  try {
    regular = (await handle.stat()).isFile();
  } catch (error) {
    await handle.close();
    throw error;
  }
  if (!regular) {
    await handle.close();
    throw new Error("Archive source is not a regular file");
  }
  const raw = handle.createReadStream();
  if (!path.endsWith(".gz")) return raw;
  const gunzip = createGunzip();
  raw.once("error", (error) => gunzip.destroy(error));
  gunzip.once("close", () => raw.destroy());
  raw.pipe(gunzip);
  return gunzip;
}

async function scanTar(path: string): Promise<TarEntry[]> {
  const reader = new ByteReader(await sourceStream(path));
  try {
    return await scanTarReader(reader);
  } finally {
    reader.destroy();
  }
}

async function scanTarReader(reader: ByteReader): Promise<TarEntry[]> {
  const entries: TarEntry[] = [];
  const names = new Set<string>();
  let pendingPath: string | undefined;
  let pendingPax: Record<string, string> = {};

  for (;;) {
    const header = await reader.read(BLOCK);
    if (!header) break;
    if (header.length !== BLOCK) throw new Error("Truncated tar header");
    if (header.every((byte) => byte === 0)) break;
    validateHeader(header);
    const typeflag = header[156]!;
    let size = octal(header, 124, 12);
    const name = field(header, 0, 100);
    const prefix = field(header, 345, 155);
    let rawName = prefix ? `${prefix}/${name}` : name;

    if (typeflag === 0x78 || typeflag === 0x4c) {
      if (size > MAX_METADATA) throw new Error("Tar metadata too large");
      const metadata = await reader.read(size);
      if (!metadata) throw new Error("Truncated tar metadata");
      if (typeflag === 0x78) pendingPax = parsePax(metadata);
      else pendingPath = utf8.decode(metadata).replace(/\0+$/, "").replace(/\n+$/, "");
      await reader.skip(Math.ceil(size / BLOCK) * BLOCK - size);
      continue;
    }
    if (typeflag !== 0 && typeflag !== 0x30 && typeflag !== 0x35) {
      throw new Error("Unsicherer Archivpfad oder Dateityp");
    }
    const isDirectory = typeflag === 0x35;
    if (pendingPax.size !== undefined) {
      if (!/^\d+$/.test(pendingPax.size)) throw new Error("Invalid PAX size");
      size = Number(pendingPax.size);
    }
    rawName = pendingPax.path ?? pendingPath ?? rawName;
    pendingPath = undefined;
    pendingPax = {};
    if (!Number.isSafeInteger(size) || size < 0 || (isDirectory && size !== 0)) {
      throw new Error("Invalid tar entry size");
    }
    const normalized = safeMemberName(rawName, isDirectory);
    if (names.has(normalized)) throw new Error("Duplicate tar member");
    names.add(normalized);
    entries.push({
      name: normalized,
      type: isDirectory ? "directory" : "file",
      size: isDirectory ? 0 : size,
      mode: octal(header, 100, 8),
    });
    await reader.skip(size + (BLOCK - (size % BLOCK)) % BLOCK);
  }
  if (pendingPath !== undefined || Object.keys(pendingPax).length) {
    throw new Error("Tar metadata has no following entry");
  }
  const kinds = new Map(entries.map((entry) => [entry.name, entry.type]));
  for (const entry of entries) {
    const parents = entry.name.split("/");
    parents.pop();
    let parent = "";
    for (const component of parents) {
      parent = parent ? `${parent}/${component}` : component;
      if (kinds.get(parent) === "file") throw new Error("Unsicherer Archivpfad oder Dateityp");
    }
  }
  return entries;
}

async function ensureSafeDirectory(path: string): Promise<void> {
  const absolute = resolve(path);
  const root = parse(absolute).root;
  let current = root;
  const components = relative(root, absolute).split(sep).filter(Boolean);
  for (const [index, component] of components.entries()) {
    current = join(current, component);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new Error("Extraction destination contains a non-directory or symlink");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      try {
        await mkdir(current, { mode: 0o700 });
      } catch (creationError) {
        if ((creationError as NodeJS.ErrnoException).code !== "EEXIST") throw creationError;
        const info = await lstat(current);
        if (info.isSymbolicLink() || !info.isDirectory()) {
          throw new Error("Extraction destination contains a non-directory or symlink");
        }
      }
    }
    if (index === components.length - 1) {
      await chmod(current, 0o700);
    }
  }
}

async function ensureSafeParents(destination: string, member: string): Promise<string> {
  await ensureSafeDirectory(destination);
  const parts = member.split("/");
  let current = destination;
  for (const part of parts.slice(0, -1)) {
    current = join(current, part);
    await ensureSafeDirectory(current);
  }
  return join(destination, ...parts);
}

async function extractTar(path: string, destination: string, expected: TarEntry[]): Promise<void> {
  const reader = new ByteReader(await sourceStream(path));
  try {
    await extractTarReader(reader, destination, expected);
  } finally {
    reader.destroy();
  }
}

async function extractTarReader(reader: ByteReader, destination: string, expected: TarEntry[]): Promise<void> {
  let index = 0;
  let pendingPath: string | undefined;
  let pendingPax: Record<string, string> = {};
  await ensureSafeDirectory(destination);

  for (;;) {
    const header = await reader.read(BLOCK);
    if (!header || header.every((byte) => byte === 0)) break;
    validateHeader(header);
    const typeflag = header[156]!;
    let size = octal(header, 124, 12);
    const name = field(header, 0, 100);
    const prefix = field(header, 345, 155);
    let rawName = prefix ? `${prefix}/${name}` : name;
    if (typeflag === 0x78 || typeflag === 0x4c) {
      const metadata = await reader.read(size);
      if (!metadata) throw new Error("Truncated tar metadata");
      if (typeflag === 0x78) pendingPax = parsePax(metadata);
      else pendingPath = utf8.decode(metadata).replace(/\0+$/, "").replace(/\n+$/, "");
      await reader.skip(Math.ceil(size / BLOCK) * BLOCK - size);
      continue;
    }
    if (pendingPax.size !== undefined) size = Number(pendingPax.size);
    rawName = pendingPax.path ?? pendingPath ?? rawName;
    pendingPath = undefined;
    pendingPax = {};
    if (typeflag !== 0 && typeflag !== 0x30 && typeflag !== 0x35) {
      throw new Error("Tar archive changed between validation and extraction");
    }
    const isDirectory = typeflag === 0x35;
    const member = expected[index++];
    if (!member || member.name !== safeMemberName(rawName, isDirectory) ||
      member.type !== (isDirectory ? "directory" : "file") || member.size !== (isDirectory ? 0 : size)) {
      throw new Error("Tar archive changed between validation and extraction");
    }

    const target = await ensureSafeParents(destination, member.name);
    if (member.type === "directory") {
      await ensureSafeDirectory(target);
    } else {
      const handle = await open(
        target,
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
        0o600,
      );
      try {
        let remaining = member.size;
        while (remaining > 0) {
          const chunk = await reader.read(Math.min(remaining, 64 * 1024));
          if (!chunk) throw new Error("Truncated tar archive");
          remaining -= chunk.length;
          let offset = 0;
          while (offset < chunk.length) {
            const result = await handle.write(chunk, offset, chunk.length - offset);
            offset += result.bytesWritten;
          }
        }
        await handle.chmod(0o600);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await reader.skip((BLOCK - (member.size % BLOCK)) % BLOCK);
    }
  }
  if (index !== expected.length) throw new Error("Tar archive changed between validation and extraction");
}

export async function extractRegular(archivePath: string, destination: string): Promise<void> {
  const entries = await scanTar(archivePath);
  await extractTar(archivePath, destination, entries);
}

function writeOctal(buffer: Buffer, offset: number, length: number, value: number): void {
  const text = value.toString(8).padStart(length - 1, "0") + "\0";
  if (text.length > length) throw new Error("Tar entry is too large");
  buffer.write(text, offset, length, "ascii");
}

function headerFor(name: string, type: "file" | "directory", size: number, mode: number): Buffer {
  const header = Buffer.alloc(BLOCK);
  const bytes = Buffer.from(name);
  if (bytes.length > 255) throw new Error(`Archive path too long: ${name}`);
  const slash = name.lastIndexOf("/");
  let shortName = name;
  let prefix = "";
  if (bytes.length > 100) {
    const candidatePrefix = name.slice(0, slash);
    const candidateName = name.slice(slash + 1);
    if (Buffer.byteLength(candidatePrefix) > 155 || Buffer.byteLength(candidateName) > 100) {
      throw new Error(`Archive path too long for ustar: ${name}`);
    }
    prefix = candidatePrefix;
    shortName = candidateName;
  }
  header.write(shortName, 0, 100, "utf8");
  writeOctal(header, 100, 8, mode & 0o777);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, Math.floor(Date.now() / 1000));
  header.fill(32, 148, 156);
  header[156] = type === "directory" ? 0x35 : 0x30;
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  if (prefix) header.write(prefix, 345, 155, "utf8");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return header;
}

interface WriteEntry {
  source?: string;
  name: string;
  type: "file" | "directory";
  size: number;
  mode: number;
}

async function* walkSource(source: string, archiveName: string): AsyncGenerator<WriteEntry> {
  const info = await lstat(source);
  if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) {
    throw new Error("Backupquelle enthält einen nicht unterstützten Dateityp.");
  }
  const normalized = safeMemberName(archiveName.replace(/\/$/, ""), info.isDirectory());
  if (info.isDirectory()) {
    yield { source, name: normalized, type: "directory", size: 0, mode: info.mode };
    const children = await readdir(source);
    children.sort((a, b) => a.localeCompare(b));
    for (const child of children) {
      yield* walkSource(join(source, child), `${normalized}/${child}`);
    }
  } else {
    yield { source, name: normalized, type: "file", size: info.size, mode: info.mode };
  }
}

export async function* archiveEntries(
  root: string,
  sources: Array<{ source: string; name: string }>,
): AsyncGenerator<WriteEntry> {
  for (const item of sources) yield* walkSource(item.source, item.name);
}

async function* tarStream(entries: AsyncIterable<WriteEntry>): AsyncGenerator<Buffer> {
  for await (const entry of entries) {
    yield headerFor(entry.name, entry.type, entry.size, entry.mode);
    if (entry.type === "file") {
      const handle = await open(
        entry.source!,
        fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW,
      );
      const info = await handle.stat();
      if (!info.isFile() || info.size !== entry.size) {
        await handle.close();
        throw new Error(`Backup source changed while archiving: ${entry.source}`);
      }
      let written = 0;
      try {
        for await (const chunk of handle.createReadStream()) {
          const data = Buffer.from(chunk);
          written += data.length;
          if (written > entry.size) throw new Error(`Backup source changed while archiving: ${entry.source}`);
          yield data;
        }
      } finally {
        await handle.close().catch(() => undefined);
      }
      if (written !== entry.size) throw new Error(`Backup source changed while archiving: ${entry.source}`);
      const padding = (BLOCK - (entry.size % BLOCK)) % BLOCK;
      if (padding) yield Buffer.alloc(padding);
    }
  }
  yield Buffer.alloc(BLOCK * 2);
}

export async function createTarGz(
  entries: AsyncIterable<WriteEntry>,
  destination: string,
): Promise<void> {
  await pipeline(Readable.from(tarStream(entries)), createGzip({ level: 6 }), createWriteStream(destination, { flags: "wx", mode: 0o600 }));
}

export async function createTar(
  entries: AsyncIterable<WriteEntry>,
  destination: string,
): Promise<void> {
  await pipeline(Readable.from(tarStream(entries)), createWriteStream(destination, { flags: "wx", mode: 0o600 }));
}

import { createWriteStream } from "node:fs";
