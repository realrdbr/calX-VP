import assert from "node:assert/strict";
import {
  lstat,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { archiveEntries, createTar, createTarGz, extractRegular } from "../ops-ts/archive.ts";
import { decryptBuffer, decryptFile, encrypt, encryptFile } from "../ops-ts/crypto.ts";
import { monthLater, nextMidnight, organize, prune } from "../ops-ts/backup.ts";
import { configuration, retentionDays } from "../ops-ts/configure_journal.ts";
import { restore } from "../ops-ts/restore.ts";
import { installRestoredData } from "../ops-ts/restore_install.ts";
import { writeNtfySnapshot } from "../ops-ts/ntfy_snapshot.ts";
import { Readable, Writable } from "node:stream";
import { DatabaseSync } from "node:sqlite";

async function withProject<T>(run: (root: string) => Promise<T>): Promise<T> {
  const root = join(process.cwd(), `.ops-ts-test-${process.pid}-${randomBytes(4).toString("hex")}`);
  await mkdir(root, { mode: 0o700 });
  try {
    return await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function tarHeader(name: string, type: string, size: number): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write("0000600\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(size.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.fill(32, 148, 156);
  header[156] = type.charCodeAt(0);
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return header;
}

function tarWithMember(name: string, type: string, content = Buffer.alloc(0)): Buffer {
  const padding = Buffer.alloc((512 - (content.length % 512)) % 512);
  return Buffer.concat([tarHeader(name, type, content.length), content, padding, Buffer.alloc(1024)]);
}

test("backup date helpers preserve calendar-month and daylight-saving behavior", () => {
  const spring = new Date("2026-03-29T00:00:00+01:00");
  const autumn = new Date("2026-10-25T00:00:00+02:00");
  assert.equal((nextMidnight(spring).getTime() - spring.getTime()) / 3_600_000, 23);
  assert.equal((nextMidnight(autumn).getTime() - autumn.getTime()) / 3_600_000, 25);
  assert.equal(monthLater(new Date("2026-01-31T00:00:00+01:00")).toISOString(), "2026-02-27T23:00:00.000Z");
  assert.equal(monthLater(new Date("2024-01-31T00:00:00+01:00")).toISOString(), "2024-02-28T23:00:00.000Z");
});

test("backup organization and retention handle flat and dated archives", async () => {
  await withProject(async (root) => {
    const dated = join(root, "2026-01-31");
    await mkdir(dated);
    const old = "calle-20260131T000000Z-01234567.tar.gz.enc";
    const legacy = "calle-20260101T000000Z-01234567.tar.gz.enc";
    const recent = "calle-20260201T000000Z-01234567.tar.gz.enc";
    await writeFile(join(dated, old), "old");
    await writeFile(join(root, legacy), "legacy");
    await writeFile(join(root, recent), "new");
    await writeFile(join(root, "keep.tar.gz.enc"), "keep");
    await prune(root, new Date("2026-02-28T01:00:00Z"), "Europe/Berlin");
    assert.equal(await lstat(join(dated, old)).then(() => true, () => false), false);
    assert.equal(await lstat(join(root, legacy)).then(() => true, () => false), false);
    assert.equal(await lstat(dated).then(() => true, () => false), false);
    assert.equal(await readFile(join(root, recent), "utf8"), "new");
    assert.equal(await readFile(join(root, "keep.tar.gz.enc"), "utf8"), "keep");

    const flat = join(root, "calle-20260913T230000Z-01234567.tar.gz.enc");
    await writeFile(flat, "original");
    await organize(root, "Europe/Berlin");
    const grouped = join(root, "2026-09-14", "calle-20260913T230000Z-01234567.tar.gz.enc");
    assert.equal(await readFile(grouped, "utf8"), "original");
    assert.equal(await lstat(flat).then(() => true, () => false), false);
  });
});

test("AES-GCM rejects tampering before returning any decrypted bytes", async () => {
  const key = randomBytes(32);
  const source = Buffer.from("private backup data ".repeat(20_000));
  const chunks: Buffer[] = [];
  const output = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  await encrypt(Readable.from([source]), output, key);
  output.end();
  await new Promise<void>((resolve) => output.once("finish", resolve));
  const encoded = Buffer.concat(chunks);
  assert.deepEqual(decryptBuffer(encoded, key), source);
  const corrupted = Buffer.from(encoded);
  corrupted[corrupted.length - 20]! ^= 1;
  assert.throws(() => decryptBuffer(corrupted, key));
});

test("archive extraction rejects traversal, symlinks, and special files before writing", async () => {
  await withProject(async (root) => {
    const destination = join(root, "output");
    for (const [name, type] of [["../escape", "0"], ["link", "2"], ["device", "3"]]) {
      const archive = join(root, "unsafe.tar");
      await writeFile(archive, tarWithMember(name, type));
      await assert.rejects(extractRegular(archive, destination), /Unsicherer Archivpfad oder Dateityp/);
      assert.equal(await lstat(destination).then(() => true, () => false), false);
      assert.equal(await lstat(join(root, "escape")).then(() => true, () => false), false);
    }

    const valid = join(root, "safe.tar");
    await writeFile(valid, tarWithMember("folder/data.txt", "0", Buffer.from("safe")));
    await extractRegular(valid, destination);
    assert.equal(await readFile(join(destination, "folder", "data.txt"), "utf8"), "safe");
    assert.equal((await lstat(join(destination, "folder", "data.txt"))).mode & 0o777, 0o600);
  });
});

test("archive extraction refuses symlinked destination parents", async () => {
  await withProject(async (root) => {
    const outside = join(root, "outside");
    const destination = join(root, "output");
    await mkdir(outside);
    await mkdir(destination);
    await symlink(outside, join(destination, "folder"));
    const archive = join(root, "safe.tar");
    await writeFile(archive, tarWithMember("folder/data.txt", "0", Buffer.from("unsafe")));
    await assert.rejects(extractRegular(archive, destination));
    assert.equal(await lstat(join(outside, "data.txt")).then(() => true, () => false), false);
  });
});

test("archive writer output round-trips through gzip extraction", async () => {
  await withProject(async (root) => {
    const source = join(root, "source");
    const nested = join(source, "folder");
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, "item.txt"), "archive content");
    const archive = join(root, "payload.tar.gz");
    await createTarGz(archiveEntries(root, [{ source, name: "uploads" }]), archive);
    const output = join(root, "extracted");
    await extractRegular(archive, output);
    assert.equal(await readFile(join(output, "uploads", "folder", "item.txt"), "utf8"), "archive content");
  });
});

test("ntfy snapshots create readable online SQLite copies in a regular tar archive", async () => {
  await withProject(async (root) => {
    const source = join(root, "ntfy-source");
    await mkdir(source);
    for (const name of ["auth.db", "cache.db"]) {
      const database = new DatabaseSync(join(source, name));
      database.exec("CREATE TABLE snapshot_check (value TEXT); INSERT INTO snapshot_check VALUES ('preserved');");
      database.close();
    }

    const chunks: Buffer[] = [];
    const output = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(Buffer.from(chunk));
        callback();
      },
    });
    await writeNtfySnapshot(source, output);
    const archive = join(root, "ntfy.tar");
    await writeFile(archive, Buffer.concat(chunks));
    const extracted = join(root, "snapshot");
    await extractRegular(archive, extracted);
    for (const name of ["auth.db", "cache.db"]) {
      const database = new DatabaseSync(join(extracted, name), { readOnly: true });
      assert.equal(database.prepare("SELECT value FROM snapshot_check").get()?.value, "preserved");
      database.close();
    }
  });
});

test("restore installer replaces uploads and ntfy databases with private file modes", async () => {
  await withProject(async (root) => {
    const source = join(root, "restore-source");
    const uploads = join(root, "uploads");
    const ntfy = join(root, "ntfy");
    await mkdir(join(source, "files", "uploads", "nested"), { recursive: true });
    await mkdir(join(source, "ntfy"), { recursive: true });
    await mkdir(uploads);
    await mkdir(ntfy);
    await writeFile(join(uploads, "old.txt"), "old");
    await writeFile(join(source, "files", "uploads", "nested", "new.txt"), "restored");
    for (const name of ["auth.db", "cache.db"]) {
      const database = new DatabaseSync(join(source, "ntfy", name));
      database.exec("CREATE TABLE restore_check (value TEXT); INSERT INTO restore_check VALUES ('restored');");
      database.close();
      const target = new DatabaseSync(join(ntfy, name));
      target.exec("CREATE TABLE old_data (value TEXT);");
      target.close();
    }

    await installRestoredData(source, uploads, ntfy);
    assert.equal(await lstat(join(uploads, "old.txt")).then(() => true, () => false), false);
    assert.equal(await readFile(join(uploads, "nested", "new.txt"), "utf8"), "restored");
    assert.equal((await lstat(join(uploads, "nested", "new.txt"))).mode & 0o777, 0o600);
    for (const name of ["auth.db", "cache.db"]) {
      const database = new DatabaseSync(join(ntfy, name), { readOnly: true });
      assert.equal(database.prepare("SELECT value FROM restore_check").get()?.value, "restored");
      database.close();
      assert.equal((await lstat(join(ntfy, name))).mode & 0o777, 0o600);
    }
  });
});

test("authenticated file decryption removes partial plaintext after tampering", async () => {
  await withProject(async (root) => {
    const key = randomBytes(32);
    const input = join(root, "plain");
    const encrypted = join(root, "encrypted");
    const output = join(root, "decrypted");
    await writeFile(input, "confidential content".repeat(1_000));
    await encryptFile(input, encrypted, key);
    await decryptFile(encrypted, output, key);
    assert.equal(await readFile(output, "utf8"), "confidential content".repeat(1_000));
    const damaged = join(root, "damaged");
    const contents = await readFile(encrypted);
    contents[contents.length - 20]! ^= 1;
    await writeFile(damaged, contents);
    const failedOutput = join(root, "failed-output");
    await assert.rejects(decryptFile(damaged, failedOutput, key));
    assert.equal(await lstat(failedOutput).then(() => true, () => false), false);
  });
});

test("restore requires the exact confirmation before invoking Docker", async () => {
  await withProject(async (root) => {
    const state = join(root, ".local-state");
    const backups = join(root, "backups");
    await mkdir(state, { mode: 0o700 });
    await mkdir(backups, { mode: 0o700 });
    const key = randomBytes(32);
    await writeFile(join(state, "backup.key"), key, { mode: 0o600 });
    const env = join(root, ".env");
    await writeFile(env, "DB_NAME=restore-test\nDB_ROOT_PASSWORD=example\nAPP_ENCRYPTION_KEY=secret\n");
    const database = join(root, "database.sql");
    await writeFile(database, "CREATE DATABASE restore_test;\n");
    const auth = join(root, "auth.db");
    const cache = join(root, "cache.db");
    await writeFile(auth, "auth");
    await writeFile(cache, "cache");
    const ntfyTar = join(root, "ntfy.tar");
    await createTar(archiveEntries(root, [
      { source: auth, name: "auth.db" },
      { source: cache, name: "cache.db" },
    ]), ntfyTar);
    const payload = join(root, "payload.tar.gz");
    await createTarGz(archiveEntries(root, [
      { source: env, name: ".env" },
      { source: database, name: "database.sql" },
      { source: ntfyTar, name: "ntfy.tar" },
    ]), payload);
    const archive = join(root, "backup.tar.gz.enc");
    await encryptFile(payload, archive, key);
    await assert.rejects(
      restore(archive, { root, confirm: async () => "no" }),
      /Wiederherstellung abgebrochen; keine Daten geändert/,
    );
    assert.equal(await readFile(env, "utf8"), "DB_NAME=restore-test\nDB_ROOT_PASSWORD=example\nAPP_ENCRYPTION_KEY=secret\n");
    assert.equal(await lstat(join(root, "uploads")).then(() => true, () => false), false);
    assert.equal((await (await import("node:fs/promises")).readdir(backups)).some((name) => name.startsWith(".restore-")), false);
  });
});

test("journal retention parses values without evaluating shell syntax", async () => {
  await withProject(async (root) => {
    const env = join(root, ".env");
    await writeFile(env, "SECRET=$(do-not-run)\nLOG_RETENTION_DAYS=\"14\" # comment\n");
    assert.equal(retentionDays(env), 14);
    for (const value of ["0", "-1", "366", "$(touch unsafe)", "7; echo unsafe", "7.5"]) {
      await writeFile(env, `LOG_RETENTION_DAYS=${value}\n`);
      assert.throws(() => retentionDays(env));
    }
    const files = configuration(7);
    assert.match(files["/etc/systemd/journald.conf.d/90-calle-retention.conf"]!, /MaxRetentionSec=7day/);
    assert.match(files["/etc/systemd/system/calle-journal-retention.timer"]!, /OnCalendar=hourly/);
    assert.match(files["/etc/logrotate.d/nginx"]!, /rotate 7/);
  });
});
