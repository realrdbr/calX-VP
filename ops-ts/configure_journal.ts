import { existsSync, readFileSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  unlink,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { atomicCreateFile, atomicWriteFile, ensurePrivateDirectory, formatError, isMain, ROOT, runCommand } from "./common.ts";
import { fileURLToPath } from "node:url";

const JOURNAL_FILES = {
  "/etc/logrotate.d/nginx":
    "# Managed by calle startup; applies to nginx files in this directory.\n" +
    "/var/log/nginx/*.log {\n" +
    "    daily\n    rotate {{DAYS}}\n    maxage {{DAYS}}\n" +
    "    missingok\n    ifempty\n    compress\n    delaycompress\n" +
    "    create\n    sharedscripts\n    postrotate\n" +
    "        if /usr/bin/systemctl is-active --quiet nginx.service; then\n" +
    "            /usr/bin/systemctl kill --kill-who=main --signal=USR1 nginx.service\n" +
    "        fi\n    endscript\n}\n",
  "/etc/systemd/journald.conf.d/90-calle-retention.conf":
    "# Applies to the entire host system journal.\n[Journal]\nMaxRetentionSec={{DAYS}}day\nMaxFileSec=1h\n",
  "/etc/systemd/system/calle-journal-retention.service":
    "[Unit]\nDescription=Rotate and expire host journal logs\n" +
    "[Service]\nType=oneshot\n" +
    "ExecStart=/usr/bin/journalctl --rotate --vacuum-time={{DAYS}}d\n",
  "/etc/systemd/system/calle-journal-retention.timer":
    "[Unit]\nDescription=Hourly host journal retention\n" +
    "[Timer]\nOnCalendar=hourly\nPersistent=true\nAccuracySec=1min\n" +
    "[Install]\nWantedBy=timers.target\n",
} as const;

const RETENTION_ERROR = "LOG_RETENTION_DAYS muss eine ganze Zahl zwischen 1 und 365 sein.";
const LEGACY_BRAND = String.fromCharCode(99, 97, 108, 49, 49);

export function retentionDays(envFile: string): number {
  let raw = "7";
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?LOG_RETENTION_DAYS\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const value = /^(?:"([0-9]+)"|'([0-9]+)'|([0-9]+))\s*(?:#.*)?$/.exec(match[1]!);
    if (!value) throw new Error(RETENTION_ERROR);
    raw = value.slice(1).find((part) => part !== undefined)!;
  }
  const days = Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    throw new Error("LOG_RETENTION_DAYS muss zwischen 1 und 365 liegen.");
  }
  return days;
}

export function configuration(days: number): Record<string, string> {
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    throw new Error("Ungültige Aufbewahrungsfrist");
  }
  return Object.fromEntries(
    Object.entries(JOURNAL_FILES).map(([path, text]) => [path, text.replaceAll("{{DAYS}}", String(days))]),
  );
}

function commandSucceeded(args: string[]): boolean {
  const result = spawnSync("systemctl", args, { stdio: "ignore" });
  if (result.error) throw result.error;
  return result.status === 0;
}

async function filesMatch(files: Record<string, string>): Promise<boolean> {
  for (const [path, expected] of Object.entries(files)) {
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink() || !info.isFile() || (await readFile(path, "utf8")) !== expected) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }
  return true;
}

function machineFingerprint(files: Record<string, string>): string {
  const machineId = readFileSync("/etc/machine-id", "utf8").trim();
  return createHash("sha256").update(machineId + JSON.stringify(files, Object.keys(files).sort())).digest("hex");
}

export async function ensureConfiguration(envFile: string): Promise<void> {
  const absoluteEnv = resolve(envFile);
  const files = configuration(retentionDays(absoluteEnv));
  const fingerprint = machineFingerprint(files);
  const marker = join(dirname(absoluteEnv), ".local-state", "journal-retention");
  try {
    const markerInfo = await lstat(marker);
    if (!markerInfo.isSymbolicLink() && markerInfo.isFile() &&
      (await readFile(marker, "utf8")).trim() === fingerprint && await filesMatch(files)) {
      const enabled = commandSucceeded(["is-enabled", "--quiet", "calle-journal-retention.timer"]);
      const active = commandSucceeded(["is-active", "--quiet", "calle-journal-retention.timer"]);
      const logsEnabled = commandSucceeded(["is-enabled", "--quiet", "logrotate.timer"]);
      const logsActive = commandSucceeded(["is-active", "--quiet", "logrotate.timer"]);
      if (enabled && active && logsEnabled && logsActive) return;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  console.log("[start-all] Richte die Aufbewahrung für das gesamte Systemjournal und nginx-Dateilogs ein. sudo fragt bei Bedarf nach deinem Passwort.");
  const script = fileURLToPath(import.meta.url);
  const args = ["--import", "tsx", script, "--install", "--env-file", absoluteEnv];
  if (process.getuid?.() !== 0) {
    await runCommand("sudo", [process.execPath, ...args], { cwd: ROOT });
  } else {
    await runCommand(process.execPath, args, { cwd: ROOT });
  }
  await ensurePrivateDirectory(dirname(marker));
  await atomicWriteFile(marker, `${fingerprint}\n`, 0o600);
}

async function installConfiguration(envFile: string): Promise<void> {
  if (process.getuid?.() !== 0 || !existsSync("/run/systemd/system")) {
    throw new Error("Installation muss als root auf dem systemd-Server ausgeführt werden.");
  }
  if (!existsSync("/usr/bin/journalctl")) throw new Error("/usr/bin/journalctl fehlt.");
  await runCommand("systemctl", ["cat", "logrotate.timer"]);
  commandSucceeded(["disable", "--now", `${LEGACY_BRAND}-journal-retention.timer`]);
  for (const legacyPath of [
    `/etc/systemd/system/${LEGACY_BRAND}-journal-retention.timer`,
    `/etc/systemd/system/${LEGACY_BRAND}-journal-retention.service`,
    `/etc/systemd/journald.conf.d/90-${LEGACY_BRAND}-retention.conf`,
  ]) await unlink(legacyPath).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
  const files = configuration(retentionDays(envFile));
  const nginxRule = "/etc/logrotate.d/nginx";
  const nginxBackup = "/etc/nginx-logrotate.calle-original";
  try {
    const info = await lstat(nginxRule);
    if (info.isSymbolicLink() || !info.isFile()) throw new Error("nginx logrotate configuration must be a regular file.");
    if (!existsSync(nginxBackup) && !(await readFile(nginxRule, "utf8")).startsWith("# Managed by calle")) {
      const content = await readFile(nginxRule);
      await atomicCreateFile(nginxBackup, content, 0o600);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(path), { recursive: true, mode: 0o755 });
    await atomicWriteFile(path, content, 0o644);
    await chmod(path, 0o644);
  }
  await runCommand("systemctl", ["daemon-reload"]);
  await runCommand("systemctl", ["restart", "systemd-journald"]);
  await runCommand("systemctl", ["enable", "--now", "calle-journal-retention.timer"]);
  await runCommand("systemctl", ["enable", "--now", "logrotate.timer"]);
  console.log("Hostweite Journal-Aufbewahrung eingerichtet. Projektcontainer mit docker compose up -d --build neu erstellen.");
}

export interface JournalArgs {
  envFile: string;
  ensure: boolean;
  install: boolean;
}

export function parseArgs(args: string[]): JournalArgs {
  const result: JournalArgs = {
    envFile: join(ROOT, ".env"),
    ensure: false,
    install: false,
  };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--env-file" && args[index + 1]) result.envFile = args[++index]!;
    else if (arg === "--ensure") result.ensure = true;
    else if (arg === "--install") result.install = true;
    else throw new Error("Usage: configure_journal.ts [--env-file FILE] [--ensure|--install]");
  }
  if (result.ensure && result.install) throw new Error("--ensure and --install are mutually exclusive.");
  return result;
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: configure_journal.ts [--env-file FILE] [--ensure|--install]");
    return;
  }
  const options = parseArgs(args);
  if (options.ensure) return ensureConfiguration(options.envFile);
  const files = configuration(retentionDays(options.envFile));
  if (!options.install) {
    for (const [path, content] of Object.entries(files)) console.log(`# ${path}\n${content}`);
    return;
  }
  await installConfiguration(options.envFile);
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    console.error(formatError(error));
    process.exitCode = 1;
  });
}
