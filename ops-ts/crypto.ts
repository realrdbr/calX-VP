import { constants as fsConstants, createWriteStream } from "node:fs";
import {
  chmod,
  link,
  open,
  rm,
  unlink,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import type { DecipherGCM } from "node:crypto";
import { Readable, type Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { formatError, isMain } from "./common.ts";

export const MAGIC = Buffer.from("CALLE-BACKUP-1\n", "ascii");
const LEGACY_MAGIC = Buffer.from("43414c31312d4241434b55502d310a", "hex");
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const CHUNK_SIZE = 1024 * 1024;

function validateKey(key: Buffer): void {
  if (key.length !== 32) throw new Error("Ungültiger Backup-Schlüssel");
}

async function write(target: Writable, data: Buffer): Promise<void> {
  if (!target.write(data)) {
    await new Promise<void>((resolve, reject) => {
      target.once("drain", resolve);
      target.once("error", reject);
    });
  }
}

export async function encrypt(
  source: Readable,
  target: Writable,
  key: Buffer,
): Promise<void> {
  validateKey(key);
  const nonce = randomBytes(NONCE_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(MAGIC);
  await write(target, Buffer.concat([MAGIC, nonce]));
  for await (const input of source) {
    const chunk = cipher.update(input);
    if (chunk.length) await write(target, chunk);
  }
  const final = cipher.final();
  if (final.length) await write(target, final);
  await write(target, cipher.getAuthTag());
}

export function decryptBuffer(encrypted: Buffer, key: Buffer): Buffer {
  validateKey(key);
  const magic = encrypted.subarray(0, MAGIC.length).equals(MAGIC) ? MAGIC
    : encrypted.subarray(0, LEGACY_MAGIC.length).equals(LEGACY_MAGIC) ? LEGACY_MAGIC : null;
  if (!magic || encrypted.length < magic.length + NONCE_LENGTH + TAG_LENGTH) {
    throw new Error("Unbekanntes Backupformat");
  }
  const nonceStart = magic.length;
  const nonce = encrypted.subarray(nonceStart, nonceStart + NONCE_LENGTH);
  const data = encrypted.subarray(nonceStart + NONCE_LENGTH, encrypted.length - TAG_LENGTH);
  const tag = encrypted.subarray(encrypted.length - TAG_LENGTH);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(magic);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

export async function encryptFile(
  sourcePath: string,
  destinationPath: string,
  key: Buffer,
): Promise<void> {
  validateKey(key);
  const output = createWriteStream(destinationPath, { flags: "wx", mode: 0o600 });
  let input;
  try {
    const completion = finished(output);
    completion.catch(() => undefined);
    input = await open(sourcePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    if (!(await input.stat()).isFile()) throw new Error("Backupquelle ist keine reguläre Datei.");
    await encrypt(input.createReadStream(), output, key);
    input = undefined;
    output.end();
    await completion;
    await chmod(destinationPath, 0o600);
  } catch (error) {
    if (input) await input.close().catch(() => undefined);
    output.destroy();
    await rm(destinationPath, { force: true });
    throw error;
  }
}

export async function decryptFile(
  sourcePath: string,
  destinationPath: string,
  key: Buffer,
): Promise<void> {
  validateKey(key);
  const parent = dirname(destinationPath);
  const temporary = join(parent, `.${basename(destinationPath)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  let handle;
  let input;
  try {
    input = await open(sourcePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    if (!(await input.stat()).isFile()) throw new Error("Backupdatei ist keine reguläre Datei.");
    handle = await open(
      temporary,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
      0o600,
    );
    const source = input.createReadStream();
    let prefix = Buffer.alloc(0);
    let nonce: Buffer | undefined;
    let decipher: DecipherGCM | undefined;
    let tail = Buffer.alloc(0);
    let headerDone = false;
    for await (const raw of source) {
      let chunk = Buffer.from(raw);
      if (!headerDone) {
        prefix = Buffer.concat([prefix, chunk]);
        const magic = prefix.subarray(0, MAGIC.length).equals(MAGIC) ? MAGIC
          : prefix.subarray(0, LEGACY_MAGIC.length).equals(LEGACY_MAGIC) ? LEGACY_MAGIC : null;
        const headerLength = magic?.length ? magic.length + NONCE_LENGTH : MAGIC.length + NONCE_LENGTH;
        if (prefix.length < headerLength) continue;
        if (!magic) {
          throw new Error("Unbekanntes Backupformat");
        }
        nonce = prefix.subarray(magic.length, headerLength);
        decipher = createDecipheriv("aes-256-gcm", key, nonce);
        decipher.setAAD(magic);
        chunk = prefix.subarray(headerLength);
        prefix = Buffer.alloc(0);
        headerDone = true;
      }
      const combined = Buffer.concat([tail, chunk]);
      if (combined.length > TAG_LENGTH) {
        const encrypted = combined.subarray(0, combined.length - TAG_LENGTH);
        const plain = decipher!.update(encrypted);
        if (plain.length) {
          await writeHandle(handle, plain);
        }
        tail = combined.subarray(combined.length - TAG_LENGTH);
      } else {
        tail = combined;
      }
    }
    if (!headerDone || tail.length !== TAG_LENGTH || !decipher) {
      throw new Error("Unvollständiges Backup");
    }
    input = undefined;
    decipher.setAuthTag(tail);
    const final = decipher.final();
    if (final.length) await writeHandle(handle, final);
    await handle.sync();
    await handle.chmod(0o600);
    await handle.close();
    handle = undefined;
    await link(temporary, destinationPath);
    await unlink(temporary);
  } catch (error) {
    if (input) await input.close().catch(() => undefined);
    if (handle) await handle.close().catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function writeHandle(handle: Awaited<ReturnType<typeof open>>, data: Buffer): Promise<void> {
  let offset = 0;
  while (offset < data.length) {
    const result = await handle.write(data, offset, data.length - offset);
    offset += result.bytesWritten;
  }
}

async function readKeyAndPayload(source: Readable): Promise<{ key: Buffer; payload: Readable }> {
  const iterator = source[Symbol.asyncIterator]();
  const chunks: Buffer[] = [];
  let length = 0;
  while (length < 32) {
    const next = await iterator.next();
    if (next.done) throw new Error("Ungültiger Backup-Schlüssel");
    const chunk = Buffer.from(next.value);
    chunks.push(chunk);
    length += chunk.length;
  }
  const all = Buffer.concat(chunks);
  const key = all.subarray(0, 32);
  const firstPayload = all.subarray(32);
  const payload = (async function* () {
    if (firstPayload.length) yield firstPayload;
    for (;;) {
      const next = await iterator.next();
      if (next.done) break;
      yield Buffer.from(next.value);
    }
  })();
  return { key, payload: Readable.from(payload) };
}

export async function streamEncryptStdin(
  source: Readable,
  target: Writable,
): Promise<void> {
  const { key, payload } = await readKeyAndPayload(source);
  await encrypt(payload, target, key);
}

export async function cryptoCli(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: crypto.ts stream-encrypt | crypto.ts decrypt KEY ARCHIVE OUTPUT.tar.gz");
    return;
  }
  if (args.length === 1 && args[0] === "stream-encrypt") {
    await streamEncryptStdin(process.stdin, process.stdout);
    return;
  }
  if (args.length === 4 && args[0] === "decrypt") {
    const keyHandle = await open(args[1]!, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    let key: Buffer;
    try {
      if (!(await keyHandle.stat()).isFile()) throw new Error("Backup-Schlüssel darf kein Symlink sein.");
      key = await keyHandle.readFile();
    } finally {
      await keyHandle.close();
    }
    await decryptFile(args[2]!, args[3]!, key);
    return;
  }
  throw new Error("Usage: crypto.ts decrypt KEY ARCHIVE OUTPUT.tar.gz");
}

export async function main(): Promise<void> {
  await cryptoCli(process.argv.slice(2));
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    console.error(formatError(error));
    process.exitCode = 1;
  });
}
