import {
  constants as fsConstants,
  createReadStream,
  createWriteStream,
  readFileSync,
  readdirSync,
} from "node:fs";
import type { Stats } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rmdir,
  rm,
  unlink,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { randomBytes } from "node:crypto";
import type { Readable } from "node:stream";
import { archiveEntries, createTarGz } from "./archive.ts";
import { encryptFile } from "./crypto.ts";
import { ensurePrivateDirectory, ROOT, runCommand } from "./common.ts";
import { isMain, formatError } from "./common.ts";

const LEGACY_ARCHIVE_PREFIX = String.fromCharCode(99, 97, 108, 49, 49);
export const ARCHIVE_PATTERN = new RegExp(`^(?:calle|${LEGACY_ARCHIVE_PREFIX})-\\d{8}T\\d{6}Z-[0-9a-f]{8}\\.tar\\.gz\\.enc$`);
const DEFAULT_TIME_ZONE = "Europe/Berlin";

function timezoneFormatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
}

function partsAt(value: Date, timeZone: string): Record<string, number> {
  const parts: Record<string, number> = {};
  for (const part of timezoneFormatter(timeZone).formatToParts(value)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return parts;
}

function zonedDateTime(parts: { year: number; month: number; day: number; hour: number; minute: number; second: number }, timeZone: string): Date {
  let timestamp = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = partsAt(new Date(timestamp), timeZone);
    const currentAsUtc = Date.UTC(current.year!, current.month! - 1, current.day!, current.hour!, current.minute!, current.second!);
    const desiredAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    const correction = desiredAsUtc - currentAsUtc;
    timestamp += correction;
    if (correction === 0) break;
  }
  return new Date(timestamp);
}

export function nextMidnight(now: Date, timeZone = DEFAULT_TIME_ZONE): Date {
  const current = partsAt(now, timeZone);
  const nextDay = new Date(Date.UTC(current.year!, current.month! - 1, current.day! + 1));
  return zonedDateTime({
    year: nextDay.getUTCFullYear(),
    month: nextDay.getUTCMonth() + 1,
    day: nextDay.getUTCDate(),
    hour: 0,
    minute: 0,
    second: 0,
  }, timeZone);
}

export function monthLater(value: Date, timeZone = DEFAULT_TIME_ZONE): Date {
  const current = partsAt(value, timeZone);
  const year = current.month === 12 ? current.year! + 1 : current.year!;
  const month = current.month === 12 ? 1 : current.month! + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return zonedDateTime({
    year,
    month,
    day: Math.min(current.day!, lastDay),
    hour: current.hour!,
    minute: current.minute!,
    second: current.second!,
  }, timeZone);
}

function envValue(raw: string): string {
  const input = raw.trim();
  if (!input) return "";
  if (input.startsWith("'")) {
    const end = input.indexOf("'", 1);
    return end < 0 ? "" : input.slice(1, end);
  }
  if (input.startsWith('"')) {
    const end = input.indexOf('"', 1);
    return end < 0 ? "" : input.slice(1, end);
  }
  return input.split("#", 1)[0]!.trim();
}

export function projectTimezone(root = ROOT): string {
  let value = process.env.APP_TIMEZONE ?? "";
  if (!value) {
    try {
      for (const line of requireText(join(root, ".env")).split(/\r?\n/)) {
        const match = /^\s*APP_TIMEZONE\s*=\s*(.*?)\s*$/.exec(line);
        if (match) value = envValue(match[1]!);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  value ||= DEFAULT_TIME_ZONE;
  timezoneFormatter(value).format(new Date());
  return value;
}

function requireText(path: string): string {
  return readFileSync(path, "utf8");
}

function dateFolder(name: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(name);
}

export function* archives(directory: string): Generator<string> {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isFile() && ARCHIVE_PATTERN.test(entry.name)) yield path;
    else if (entry.isDirectory() && dateFolder(entry.name)) {
      for (const child of readdirSync(path, { withFileTypes: true })) {
        if (child.isFile() && !child.isSymbolicLink() && ARCHIVE_PATTERN.test(child.name)) {
          yield join(path, child.name);
        }
      }
    }
  }
}

function archiveDate(path: string, timeZone: string): Date | undefined {
  const match = new RegExp(`^(?:calle|${LEGACY_ARCHIVE_PREFIX})-(\\d{8}T\\d{6}Z)-`).exec(basename(path));
  if (!match) return undefined;
  const value = new Date(`${match[1]!.slice(0, 4)}-${match[1]!.slice(4, 6)}-${match[1]!.slice(6, 8)}T${match[1]!.slice(9, 11)}:${match[1]!.slice(11, 13)}:${match[1]!.slice(13, 15)}Z`);
  return Number.isNaN(value.getTime()) ? undefined : value;
}

export async function organize(directory: string, timeZone: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || !entry.isFile() || !ARCHIVE_PATTERN.test(entry.name)) continue;
    const source = join(directory, entry.name);
    const created = archiveDate(source, timeZone);
    if (!created) continue;
    const date = partsAt(created, timeZone);
    const destination = join(directory, `${date.year}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`);
    await ensurePrivateDirectory(destination);
    try {
      await link(source, join(destination, entry.name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      continue;
    }
    await unlink(source);
  }
}

export async function prune(directory: string, now = new Date(), timeZone = DEFAULT_TIME_ZONE): Promise<void> {
  for (const archive of archives(directory)) {
    const created = archiveDate(archive, timeZone);
    if (created && monthLater(created, timeZone).getTime() <= now.getTime()) await unlink(archive);
  }
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || !entry.isDirectory() || !dateFolder(entry.name)) continue;
    const path = join(directory, entry.name);
    if ((await readdir(path)).length === 0) await rmdir(path);
  }
}

async function acquireLock(state: string): Promise<() => Promise<void>> {
  const lockPath = join(state, "backup.lock");
  const handle = await open(
    lockPath,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
    0o600,
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw new Error("Ein Backup läuft bereits oder eine verwaiste backup.lock muss entfernt werden.");
    throw error;
  });
  try {
    await handle.writeFile(`${process.pid}\n`);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(lockPath, { force: true }).catch(() => undefined);
    throw error;
  }
  return async () => {
    await handle.close();
    await rm(lockPath, { force: true });
  };
}

async function writeCommandOutput(args: string[], destination: string, root: string): Promise<void> {
  const output = createWriteStream(destination, { flags: "wx", mode: 0o600 });
  try {
    await runCommand("docker", ["compose", ...args], { cwd: root, stdout: output, timeoutMs: 3_600_000 });
    output.end();
    await new Promise<void>((resolvePromise, reject) => {
      output.once("finish", resolvePromise);
      output.once("error", reject);
    });
  } catch (error) {
    output.destroy();
    await rm(destination, { force: true });
    throw error;
  }
}

async function dockerCompose(args: string[], root: string, options: { input?: Readable | Buffer; timeoutMs?: number } = {}): Promise<void> {
  await runCommand("docker", ["compose", ...args], {
    cwd: root,
    input: options.input,
    timeoutMs: options.timeoutMs,
  });
}

async function createKey(state: string, backupDirectory: string): Promise<Buffer> {
  const keyPath = join(state, "backup.key");
  try {
    await lstat(keyPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (Array.from(archives(backupDirectory)).length) {
      throw new Error("Backup-Schlüssel fehlt; vorhandene Backups zuerst prüfen.");
    }
    const handle = await open(
      keyPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
      0o600,
    );
    try {
      await handle.writeFile(randomBytes(32));
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
  let handle;
  try {
    handle = await open(keyPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") {
      throw new Error("Backup-Schlüssel darf kein Symlink sein.");
    }
    throw error;
  }
  try {
    if (!(await handle.stat()).isFile()) throw new Error("Backup-Schlüssel darf kein Symlink sein.");
    await handle.chmod(0o600);
    const key = await handle.readFile();
    if (key.length !== 32) throw new Error("Ungültiger Backup-Schlüssel");
    return key;
  } finally {
    await handle.close();
  }
}

async function optionalArchiveSource(root: string, name: string, target: Array<{ source: string; name: string }>): Promise<void> {
  const path = join(root, name);
  try {
    await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  target.push({ source: path, name });
}

export async function backup(root = ROOT): Promise<string> {
  const directory = join(root, "backups");
  const state = join(root, ".local-state");
  await ensurePrivateDirectory(directory);
  await ensurePrivateDirectory(state);
  const release = await acquireLock(state);
  try {
    const timeZone = projectTimezone(root);
    await organize(directory, timeZone);
    await prune(directory, new Date(), timeZone);
    const envPath = join(root, ".env");
    let envInfo: Stats | undefined;
    try {
      envInfo = await lstat(envPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (!envInfo || envInfo.isSymbolicLink() || !envInfo.isFile()) {
      throw new Error(".env für eine wiederherstellbare Sicherung fehlt.");
    }
    const key = await createKey(state, directory);
    const staging = await mkdtemp(join(directory, ".pending-"));
    await chmod(staging, 0o700);
    try {
      const database = join(staging, "database.sql");
      await writeCommandOutput([
        "exec", "-T", "mariadb", "sh", "-c",
        'export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; exec mariadb-dump --user=root --single-transaction --quick --routines --events --triggers --databases "$MYSQL_DATABASE"',
      ], database, root);
      const ntfy = join(staging, "ntfy.tar");
      await writeCommandOutput(["exec", "-T", "vp", "node", "/app/dist/ntfy-snapshot.mjs"], ntfy, root);
      const payload = join(staging, "payload.tar.gz");
      const sources: Array<{ source: string; name: string }> = [
        { source: database, name: "database.sql" },
        { source: ntfy, name: "ntfy.tar" },
      ];
      for (const name of [".env", "uploads", "docker-compose.yml", "ntfy/server.yml", "proxy/nginx.conf"]) {
        await optionalArchiveSource(root, name, sources);
      }
      const notes = join(staging, "RESTORE-NOTES.txt");
      const notesFile = await open(notes, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o600);
      await notesFile.writeFile("MariaDB transactional dump and independent SQLite online snapshots. Cross-service timestamps may differ. Restore only into an isolated empty stack. Archive contains secrets.\n");
      await notesFile.close();
      sources.push({ source: notes, name: "RESTORE-NOTES.txt" });
      await createTarGz(archiveEntries(root, sources), payload);
      const encrypted = join(staging, "archive.enc");
      await encryptFile(payload, encrypted, key);

      const completed = new Date();
      const date = partsAt(completed, timeZone);
      const dayFolder = join(directory, `${date.year}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`);
      await ensurePrivateDirectory(dayFolder);
      const timestamp = completed.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
      const name = `calle-${timestamp}-${randomBytes(4).toString("hex")}.tar.gz.enc`;
      const finalPath = join(dayFolder, name);
      await link(encrypted, finalPath);
      await unlink(encrypted);
      await chmod(finalPath, 0o600);
      console.log(`[backup] Verschlüsselte Sicherung erstellt: ${name}`);
      return finalPath;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  } finally {
    await release();
  }
}

async function waitUntilMidnight(timeZone: string, signal: AbortSignal): Promise<void> {
  const target = nextMidnight(new Date(), timeZone);
  console.log(`[backup] Nächste Sicherung: ${target.toISOString()}`);
  while (!signal.aborted) {
    const remaining = target.getTime() - Date.now();
    if (remaining <= 0) return;
    await new Promise<void>((resolvePromise) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolvePromise();
      };
      const timer = setTimeout(finish, Math.min(remaining, 60_000));
      signal.addEventListener("abort", finish, { once: true });
    });
  }
}

export async function runBackupLoop(root = ROOT): Promise<void> {
  const timeZone = projectTimezone(root);
  const directory = join(root, "backups");
  await ensurePrivateDirectory(directory);
  await organize(directory, timeZone);
  await prune(directory, new Date(), timeZone);
  const controller = new AbortController();
  process.once("SIGTERM", () => controller.abort());
  process.once("SIGINT", () => controller.abort());
  while (!controller.signal.aborted) {
    await waitUntilMidnight(timeZone, controller.signal);
    if (controller.signal.aborted) break;
    try {
      await backup(root);
    } catch (error) {
      console.log(`[backup] Sicherung fehlgeschlagen: ${formatError(error)}`);
    }
  }
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: backup.ts [--loop] [--wait-first]");
    return;
  }
  const allowed = new Set(["--loop", "--wait-first"]);
  if (args.some((arg) => !allowed.has(arg))) throw new Error("Usage: backup.ts [--loop] [--wait-first]");
  if (args.includes("--loop")) await runBackupLoop();
  else await backup();
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    console.error(`[backup] Sicherung fehlgeschlagen: ${formatError(error)}`);
    process.exitCode = 1;
  });
}
