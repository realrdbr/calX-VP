import { constants as fsConstants } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  unlink,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export class CommandError extends Error {
  constructor(
    readonly command: string,
    readonly args: string[],
    readonly exitCode: number | null,
    readonly signal: NodeJS.Signals | null,
    readonly stderr: string,
  ) {
    const status = signal ? `signal ${signal}` : `exit code ${exitCode}`;
    super(
      `${command} ${args.join(" ")} failed (${status})${stderr ? `:\n${stderr.trimEnd()}` : ""}`,
    );
    this.name = "CommandError";
  }
}

export interface RunOptions {
  cwd?: string;
  input?: Readable | Buffer;
  stdout?: Writable;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export function runCommand(
  command: string,
  args: string[],
  options: RunOptions = {},
): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    let finished = false;
    let timedOut = false;
    const timer =
      options.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            child.kill("SIGTERM");
            setTimeout(() => child.kill("SIGKILL"), 2_000).unref();
          }, options.timeoutMs);
    const settle = (error?: Error) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      if (error) reject(error);
      else resolvePromise();
    };

    child.once("error", (error) => settle(error));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
      if (stderr.length > 1024 * 1024) stderr = stderr.slice(-1024 * 1024);
    });

    if (options.stdout) {
      child.stdout.pipe(options.stdout, { end: false });
      child.stdout.once("error", (error) => {
        child.kill("SIGTERM");
        settle(error);
      });
      options.stdout.once("error", (error) => {
        child.kill("SIGTERM");
        settle(error);
      });
    } else {
      child.stdout.resume();
    }

    if (options.input) {
      child.stdin.once("error", (error: NodeJS.ErrnoException) => {
        if (error.code !== "EPIPE") settle(error);
      });
      if (Buffer.isBuffer(options.input)) {
        child.stdin.end(options.input);
      } else {
        options.input.once("error", (error) => {
          child.kill("SIGTERM");
          settle(error);
        });
        options.input.pipe(child.stdin);
      }
    } else {
      child.stdin.end();
    }

    child.once("close", (code, signal) => {
      if (timedOut) {
        settle(new Error(`${command} ${args.join(" ")} timed out after ${options.timeoutMs}ms`));
      } else if (code === 0) {
        settle();
      } else {
        settle(new CommandError(command, args, code, signal, stderr));
      }
    });
  });
}

export async function ensurePrivateDirectory(path: string): Promise<void> {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(`Directory must be a real directory, not a symlink: ${path}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (creationError) {
      if ((creationError as NodeJS.ErrnoException).code !== "EEXIST") throw creationError;
      const info = await lstat(path);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new Error(`Directory must be a real directory, not a symlink: ${path}`);
      }
    }
  }
  await chmod(path, 0o700);
}

export async function assertRegularNoFollow(path: string, message: string): Promise<void> {
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(message);
}

export async function atomicWriteFile(
  path: string,
  content: string | Buffer,
  mode = 0o600,
): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  let handle;
  try {
    handle = await open(
      temporary,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
      mode,
    );
    await handle.writeFile(content);
    await handle.sync();
    await handle.chmod(mode);
    await handle.close();
    handle = undefined;
    await rename(temporary, path);
    const directory = await open(dirname(path), fsConstants.O_RDONLY);
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function atomicCreateFile(
  path: string,
  content: string | Buffer,
  mode = 0o600,
): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  let handle;
  try {
    handle = await open(
      temporary,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
      mode,
    );
    await handle.writeFile(content);
    await handle.sync();
    await handle.chmod(mode);
    await handle.close();
    handle = undefined;
    await link(temporary, path);
    await unlink(temporary);
    const directory = await open(dirname(path), fsConstants.O_RDONLY);
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function readRegularFile(path: string, message: string): Promise<Buffer> {
  await assertRegularNoFollow(path, message);
  return readFile(path);
}

export function isMain(moduleUrl: string): boolean {
  const entry = process.argv[1];
  return Boolean(entry && resolve(entry) === fileURLToPath(moduleUrl));
}

export function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
