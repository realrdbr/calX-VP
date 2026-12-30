import { constants as fsConstants, closeSync, existsSync, openSync, writeSync } from "node:fs";
import {
  chmod,
  lstat,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { ensurePrivateDirectory, formatError, isMain, ROOT, runCommand } from "./common.ts";

const STATE = join(ROOT, ".local-state");
const SOCKET = join(STATE, "start-all.sock");
const LOG = join(STATE, "start-all.log");
const SCRIPT = fileURLToPath(import.meta.url);

export interface StartOptions {
  mode: "docker" | "docker-proxy" | "calendar-only" | "vp-only";
  backups: boolean;
}

export async function launch(options: StartOptions): Promise<void> {
  await ensurePrivateDirectory(STATE);
  const logFd = openSync(LOG, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | fsConstants.O_NOFOLLOW, 0o600);
  await chmod(LOG, 0o600);
  const args = ["--import", "tsx", SCRIPT, "--serve", "--mode", options.mode];
  if (options.backups) args.push("--backups");
  const stdio: Array<"ignore" | number | "ipc"> = [
    "ignore", logFd, logFd, "ipc",
    "ignore", "ignore", "ignore", "ignore", "ignore", 9,
  ];
  let child: ChildProcess;
  try {
    child = spawn(process.execPath, args, { cwd: ROOT, detached: true, stdio });
  } finally {
    closeSync(logFd);
  }
  const ready = await new Promise<boolean>((resolvePromise) => {
    let done = false;
    const timer = setTimeout(() => finish(false), 15_000);
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolvePromise(ok);
    };
    child.once("message", (message) => finish(message === "ready"));
    child.once("error", () => finish(false));
    child.once("exit", () => finish(false));
  });
  if (!ready) {
    try {
      process.kill(-child.pid!, "SIGTERM");
    } catch {
      // The child may already have exited.
    }
    throw new Error("Hintergrundstart fehlgeschlagen; siehe .local-state/start-all.log");
  }
  child.disconnect();
  child.unref();
}

export async function stop(): Promise<number> {
  return new Promise<number>((resolvePromise) => {
    const client = net.createConnection(SOCKET);
    let result = "";
    let completed = false;
    const finish = (status: number) => {
      if (completed) return;
      completed = true;
      client.destroy();
      resolvePromise(status);
    };
    client.setTimeout(2_000);
    client.once("connect", () => {
      client.setTimeout(0);
      console.log("Beende Hintergrundbetrieb; ein Abschlussbackup kann einige Zeit dauern.");
      client.write("stop\n");
    });
    client.on("data", (chunk) => {
      result += chunk.toString("utf8");
    });
    client.once("end", () => {
      if (result === "0\n") {
        console.log("Alle Dienste wurden beendet.");
        finish(0);
      } else {
        console.error("Beenden fehlgeschlagen; siehe .local-state/start-all.log");
        finish(1);
      }
    });
    client.once("timeout", () => {
      console.error("Beenden fehlgeschlagen; siehe .local-state/start-all.log");
      finish(1);
    });
    client.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") {
        console.error("Kein mit -d gestarteter Hintergrundbetrieb erreichbar.");
      } else {
        console.error(formatError(error));
      }
      finish(1);
    });
  });
}

function writeReady(fd?: number): void {
  if (fd !== undefined) writeSync(fd, Buffer.from("1"));
  if (process.send) process.send("ready");
}

async function removeStaleSocket(): Promise<void> {
  try {
    const info = await lstat(SOCKET);
    if (!info.isSocket()) throw new Error("Socket-Pfad ist kein Unix-Socket.");
    const active = await new Promise<boolean>((resolvePromise) => {
      const probe = net.createConnection(SOCKET);
      let settled = false;
      const finish = (result: boolean) => {
        if (settled) return;
        settled = true;
        probe.destroy();
        resolvePromise(result);
      };
      probe.setTimeout(1_000);
      probe.once("connect", () => finish(true));
      probe.once("timeout", () => finish(true));
      probe.once("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ECONNREFUSED" || error.code === "ENOENT") finish(false);
        else finish(true);
      });
    });
    if (active) throw new Error("Ein Hintergrundbetrieb ist bereits aktiv.");
    await unlink(SOCKET);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

const COMPOSE_PROFILES = ["full", "calendar-only", "vp-only"] as const;
type EffectiveComposeProfile = (typeof COMPOSE_PROFILES)[number];

function effectiveComposeProfile(mode: StartOptions["mode"]): EffectiveComposeProfile {
  const configured = process.env.CALLE_COMPOSE_PROFILE;
  if (configured && (COMPOSE_PROFILES as readonly string[]).includes(configured)) {
    return configured as EffectiveComposeProfile;
  }
  if (mode === "vp-only") return "vp-only";
  if (mode === "calendar-only") return "calendar-only";
  return "full";
}

function compose(mode: StartOptions["mode"]): string[] {
  const profile = effectiveComposeProfile(mode);
  const profiles = ["--profile", profile];
  if (mode === "docker-proxy") profiles.push("--profile", "proxy");
  const files = ["-f", join(ROOT, "docker-compose.yml")];
  const etherpadCompose = join(STATE, "etherpad", "compose.yml");
  const notesEnabled = process.env.NOTES_APP_ENABLED !== "false";
  if (notesEnabled && existsSync(etherpadCompose)) files.push("-f", etherpadCompose);
  return ["compose", ...files, ...profiles];
}

export async function serve(options: StartOptions, readyFd?: number): Promise<number> {
  let stopping = false;
  let requester: net.Socket | undefined;
  let backupWorker: ChildProcess | undefined;
  let etherpadWorker: ChildProcess | undefined;
  let converterWorker: ChildProcess | undefined;
  let status = 0;
  const requestStop = () => {
    stopping = true;
  };
  process.on("SIGHUP", () => undefined);
  process.once("SIGTERM", requestStop);
  process.once("SIGINT", requestStop);

  const notesWorkerEnabled = process.env.NOTES_APP_ENABLED !== "false";
  const converterWorkerEnabled = process.env.CONVERTER_APP_ENABLED !== "false";
  await ensurePrivateDirectory(STATE);
  await removeStaleSocket();
  const server = net.createServer((client) => {
    client.setTimeout(2_000);
    let request = "";
    client.on("data", (data) => {
      request += data.toString("utf8");
      if (request.length > 16) {
        client.destroy();
      } else if (request.includes("\n")) {
        if (request === "stop\n") {
          client.setTimeout(0);
          requester = client;
          stopping = true;
        } else {
          client.destroy();
        }
      }
    });
    client.once("timeout", () => client.destroy());
    client.once("error", () => client.destroy());
  });
  await new Promise<void>((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(SOCKET, () => {
      server.removeListener("error", reject);
      resolvePromise();
    });
  });
  await chmod(SOCKET, 0o600);

  try {
    if (options.backups) {
      backupWorker = spawn(process.execPath, [
        "--import", "tsx", join(ROOT, "ops-ts", "backup.ts"), "--loop",
      ], { cwd: ROOT, detached: true, stdio: ["ignore", 1, 2] });
      await new Promise<void>((resolvePromise, reject) => {
        backupWorker!.once("spawn", () => resolvePromise());
        backupWorker!.once("error", reject);
      });
      backupWorker.once("error", (error) => {
        console.log(`WARNUNG: Backup-Worker unerwartet beendet: ${formatError(error)}`);
        backupWorker = undefined;
      });
    }
    if (notesWorkerEnabled) {
      try {
        etherpadWorker = spawn(process.execPath, [
          "--import", "tsx", join(ROOT, "ops-ts", "etherpad_runtime.ts"), "--loop", "--mode", options.mode,
        ], { cwd: ROOT, detached: true, stdio: ["ignore", 1, 2] });
        await new Promise<void>((resolvePromise, reject) => {
          etherpadWorker!.once("spawn", () => resolvePromise());
          etherpadWorker!.once("error", reject);
        });
        etherpadWorker.once("error", (error) => {
          console.log(`WARNUNG: Etherpad-Updateprüfung unerwartet beendet: ${formatError(error)}`);
          etherpadWorker = undefined;
        });
      } catch (error) {
        console.log(`WARNUNG: Etherpad-Updateprüfung konnte nicht gestartet werden: ${formatError(error)}`);
        etherpadWorker = undefined;
      }
    }
    if (converterWorkerEnabled) {
      try {
        converterWorker = spawn(process.execPath, [
          "--import", "tsx", join(ROOT, "ops-ts", "converter_runtime.ts"), "--loop",
        ], { cwd: ROOT, detached: true, stdio: ["ignore", 1, 2] });
        await new Promise<void>((resolvePromise, reject) => {
          converterWorker!.once("spawn", () => resolvePromise());
          converterWorker!.once("error", reject);
        });
        converterWorker.once("error", (error) => {
          console.log(`WARNUNG: Konverter-Updateprüfung unerwartet beendet: ${formatError(error)}`);
          converterWorker = undefined;
        });
      } catch (error) {
        console.log(`WARNUNG: Konverter-Updateprüfung konnte nicht gestartet werden: ${formatError(error)}`);
        converterWorker = undefined;
      }
    }
    writeReady(readyFd);
    if (readyFd !== undefined) closeSync(readyFd);
    console.log("Hintergrundbetrieb aktiv.");
    while (!stopping) {
      if (backupWorker && backupWorker.exitCode !== null) {
        console.log("WARNUNG: Backup-Worker unerwartet beendet. Bitte Hintergrundbetrieb neu starten.");
        backupWorker = undefined;
      }
      if (etherpadWorker && etherpadWorker.exitCode !== null) {
        console.log("WARNUNG: Etherpad-Updateprüfung unerwartet beendet.");
        etherpadWorker = undefined;
      }
      if (converterWorker && converterWorker.exitCode !== null) {
        console.log("WARNUNG: Konverter-Updateprüfung unerwartet beendet.");
        converterWorker = undefined;
      }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 1_000));
    }
  } finally {
    server.close();
    if (backupWorker && backupWorker.exitCode === null) {
      try {
        process.kill(-backupWorker.pid!, "SIGTERM");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
      await new Promise<void>((resolvePromise) => backupWorker!.once("exit", () => resolvePromise()));
    }
    if (etherpadWorker && etherpadWorker.exitCode === null) {
      try {
        process.kill(-etherpadWorker.pid!, "SIGTERM");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
      await new Promise<void>((resolvePromise) => etherpadWorker!.once("exit", () => resolvePromise()));
    }
    if (converterWorker && converterWorker.exitCode === null) {
      try {
        process.kill(-converterWorker.pid!, "SIGTERM");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
      await new Promise<void>((resolvePromise) => converterWorker!.once("exit", () => resolvePromise()));
    }
    if (options.backups) {
      console.log("Erstelle Abschlussbackup...");
      try {
        await runCommand(process.execPath, ["--import", "tsx", join(ROOT, "ops-ts", "backup.ts")], { cwd: ROOT });
      } catch (error) {
        console.log(`WARNUNG: Abschlussbackup fehlgeschlagen: ${formatError(error)}`);
        status = 1;
      }
    }
    try {
      await runCommand("docker", [...compose(options.mode), "down"], { cwd: ROOT });
    } catch (error) {
      console.error(formatError(error));
      status = 1;
    }
    await unlink(SOCKET).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    try {
      closeSync(9);
    } catch {
      // This process may have been started without the shell's inherited lock.
    }
    if (requester) {
      requester.end(`${status}\n`);
    }
  }
  return status;
}

export interface CliOptions extends StartOptions {
  action: "launch" | "serve" | "stop";
  readyFd?: number;
}

export function parseArgs(args: string[]): CliOptions {
  let action: CliOptions["action"] | undefined;
  let mode: StartOptions["mode"] = "docker";
  let backups = false;
  let readyFd: number | undefined;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--launch" || arg === "--serve" || arg === "--stop") {
      if (action) throw new Error("Only one of --launch, --serve, or --stop may be specified.");
      action = arg.slice(2) as CliOptions["action"];
    } else if (arg === "--mode") {
      const value = args[++index];
      if (value !== "docker" && value !== "docker-proxy" && value !== "calendar-only" && value !== "vp-only") {
        throw new Error("Invalid --mode.");
      }
      mode = value;
    } else if (arg === "--backups") backups = true;
    else if (arg === "--ready-fd") {
      const value = Number(args[++index]);
      if (!Number.isInteger(value) || value < 0) throw new Error("Invalid --ready-fd.");
      readyFd = value;
    } else throw new Error("Usage: detached_start.ts (--launch|--serve|--stop) [--mode docker|docker-proxy|calendar-only|vp-only] [--backups]");
  }
  if (!action) throw new Error("Usage: detached_start.ts (--launch|--serve|--stop) [--mode docker|docker-proxy|calendar-only|vp-only] [--backups]");
  return { action, mode, backups, readyFd };
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: detached_start.ts (--launch|--serve|--stop) [--mode docker|docker-proxy|calendar-only|vp-only] [--backups] [--ready-fd FD]");
    return;
  }
  const options = parseArgs(args);
  if (options.action === "stop") process.exitCode = await stop();
  else if (options.action === "launch") await launch(options);
  else process.exitCode = await serve(options, options.readyFd);
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    console.error(formatError(error));
    process.exitCode = 1;
  });
}
