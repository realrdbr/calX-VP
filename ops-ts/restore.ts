import { constants as fsConstants, createReadStream } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import type { Readable } from "node:stream";
import { extractRegular } from "./archive.ts";
import { decryptFile } from "./crypto.ts";
import { assertRegularNoFollow, ensurePrivateDirectory, formatError, isMain, ROOT, runCommand } from "./common.ts";
import { backup } from "./backup.ts";

const RELEVANT_KEYS = new Set([
  "APP_ENCRYPTION_KEY",
  "CALENDAR_PRIVATE_DATA_KEY",
  "DB_NAME",
  "DB_USER",
  "DB_PASSWORD",
  "DB_ROOT_PASSWORD",
]);

function parseEnvValue(raw: string): string {
  const value = raw.trim();
  if (!value) return "";
  if (value.startsWith("'") || value.startsWith('"')) {
    const quote = value[0]!;
    const end = value.indexOf(quote, 1);
    if (end < 0) return value.slice(1);
    return value.slice(1, end);
  }
  return value.split("#", 1)[0]!.trim();
}

export async function relevantConfig(path: string): Promise<Record<string, string>> {
  await assertRegularNoFollow(path, `Konfigurationsdatei ist keine reguläre Datei: ${path}`);
  const values: Record<string, string> = {};
  for (const line of (await readFile(path, "utf8")).split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator < 0) continue;
    const key = line.slice(0, separator).trim();
    if (RELEVANT_KEYS.has(key)) values[key] = parseEnvValue(line.slice(separator + 1));
  }
  return values;
}

async function assertFile(path: string, message: string): Promise<void> {
  await assertRegularNoFollow(path, message);
}

async function ensureUploadsDirectory(path: string): Promise<void> {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("Uploads müssen ein reguläres Verzeichnis sein.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await mkdir(path, { mode: 0o700 });
  }
}

async function askForConfirmation(): Promise<string> {
  const terminal = createInterface({ input: stdin, output: stdout });
  try {
    return await terminal.question("Zum Fortfahren WIEDERHERSTELLEN eingeben: ");
  } finally {
    terminal.close();
  }
}

export interface RestoreOptions {
  root?: string;
  confirm?: () => Promise<string>;
}

export async function restore(archivePath: string, options: RestoreOptions = {}): Promise<void> {
  const root = resolve(options.root ?? ROOT);
  const backups = join(root, "backups");
  await ensurePrivateDirectory(backups);
  await ensurePrivateDirectory(join(root, ".local-state"));
  const archive = resolve(archivePath);
  await assertFile(archive, "Backupdatei nicht gefunden oder keine reguläre Datei.");
  const keyPath = join(root, ".local-state", "backup.key");
  let keyHandle;
  try {
    keyHandle = await open(keyPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") {
      throw new Error("Backup-Schlüssel darf kein Symlink sein.");
    }
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("Originaler Backup-Schlüssel .local-state/backup.key fehlt.");
    }
    throw error;
  }
  let key: Buffer;
  try {
    if (!(await keyHandle.stat()).isFile()) {
      throw new Error("Originaler Backup-Schlüssel .local-state/backup.key fehlt.");
    }
    await keyHandle.chmod(0o600);
    key = await keyHandle.readFile();
  } finally {
    await keyHandle.close();
  }
  if (key.length !== 32) throw new Error("Ungültiger Backup-Schlüssel");

  const temp = await mkdtemp(join(backups, ".restore-"));
  await chmod(temp, 0o700);
  try {
    const payload = join(temp, "payload.tar.gz");
    await decryptFile(archive, payload, key);
    const files = join(temp, "files");
    await extractRegular(payload, files);
    const ntfy = join(temp, "ntfy");
    await extractRegular(join(files, "ntfy.tar"), ntfy);
    const restoredConfig = await relevantConfig(join(files, ".env"));
    const currentConfig = await relevantConfig(join(root, ".env"));
    const configKeys = new Set([...Object.keys(restoredConfig), ...Object.keys(currentConfig)]);
    if ([...configKeys].some((key) => restoredConfig[key] !== currentConfig[key])) {
      throw new Error("Datenbankzugang oder Verschlüsselungsschlüssel weichen ab. Konfiguration vor Wiederherstellung manuell abgleichen; keine Daten geändert.");
    }
    await assertFile(join(files, "database.sql"), "Backup ist unvollständig.");
    await assertFile(join(ntfy, "auth.db"), "Backup ist unvollständig.");
    await assertFile(join(ntfy, "cache.db"), "Backup ist unvollständig.");

    console.log("WARNUNG: Kalenderdaten, Konten, Uploads und ntfy-Daten werden durch das Backup ersetzt.");
    const confirmation = await (options.confirm ?? askForConfirmation)();
    if (confirmation.trim() !== "WIEDERHERSTELLEN") {
      throw new Error("Wiederherstellung abgebrochen; keine Daten geändert.");
    }

    const compose = async (args: string[], input?: Readable | Buffer) =>
      runCommand("docker", ["compose", ...args], { cwd: root, input });
    await compose(["up", "-d", "--wait"]);
    await backup(root);
    await compose(["stop", "app", "vp", "ntfy", "ntfy-provisioner"]);
    await compose(
      ["exec", "-T", "mariadb", "sh", "-c", 'export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; exec mariadb --user=root'],
      createReadStream(join(files, "database.sql")),
    );
    const revoke = `export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"
for table in app_sessions vp_only_sessions vp_sessions; do
  exists=$(mariadb --user=root --batch --skip-column-names "$MYSQL_DATABASE" -e "SHOW TABLES LIKE '$table'") || exit 1
  if [ -n "$exists" ]; then
    mariadb --user=root "$MYSQL_DATABASE" -e "DELETE FROM $table" || exit 1
  fi
done`;
    await compose(["exec", "-T", "mariadb", "sh", "-c", revoke]);

    const uploads = join(root, "uploads");
    await ensureUploadsDirectory(uploads);
    const user = `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`;
    await compose([
      "run", "--rm", "--no-deps", "-T", "--user", user,
      "--volume", `${temp}:/restore-source:ro`,
      "--volume", `${uploads}:/restore-uploads`,
      "--entrypoint", "node", "vp", "/app/dist/restore-install.mjs",
    ]);
    console.log("Daten wiederhergestellt. start-all startet und synchronisiert die Dienste anschließend neu.");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: restore.ts ARCHIVE");
    return;
  }
  if (args.length !== 1) throw new Error("Usage: restore.ts ARCHIVE");
  await restore(args[0]!);
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    console.error(formatError(error));
    process.exitCode = 1;
  });
}
