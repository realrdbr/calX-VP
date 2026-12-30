import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { spawnSync } from "node:child_process";

export const USERNAME_RE = /^[A-Za-z0-9_.-]{3,255}$/;
export const TOPIC_RE = /^[A-Za-z0-9_-]{3,255}$/;

export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type NtfyRunner = (args: string[], password?: string) => CommandResult;

export function runNtfy(args: string[], password?: string): CommandResult {
  const result = spawnSync("ntfy", args, {
    env: {
      ...process.env,
      NTFY_AUTH_FILE: process.env.NTFY_AUTH_FILE ?? "/var/lib/ntfy/auth.db",
      ...(password !== undefined ? { NTFY_PASSWORD: password } : {}),
    },
    encoding: "utf8",
    timeout: 30_000,
    shell: false,
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function reply(response: ServerResponse, status: number, payload: Record<string, unknown>): void {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
  });
  response.end(body);
}

async function readBody(request: IncomingMessage): Promise<Buffer | null> {
  const declared = Number(request.headers["content-length"] ?? 0);
  if (!Number.isInteger(declared) || declared <= 0 || declared > 2048) return null;
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += data.length;
    if (length > 2048) return null;
    chunks.push(data);
  }
  return length === declared ? Buffer.concat(chunks) : null;
}

function runOrThrow(runner: NtfyRunner, args: string[], password?: string): CommandResult {
  const result = runner(args, password);
  if (result.status === null) throw new Error("ntfy command timed out or failed to start");
  return result;
}

export function ensureReader(payload: Record<string, unknown>, username: string, runner: NtfyRunner = runNtfy): void {
  if (!Object.hasOwn(payload, "topic") || !Object.hasOwn(payload, "password")) {
    throw new TypeError("Ungültige ntfy-Zugangsdaten.");
  }
  const topic = String(payload.topic);
  const password = String(payload.password);
  if (!TOPIC_RE.test(topic) || password.length < 16 || password.length > 128) {
    throw new TypeError("Ungültige ntfy-Zugangsdaten.");
  }
  const added = runOrThrow(runner, ["user", "add", username], password);
  if (added.status !== 0) {
    const changed = runOrThrow(runner, ["user", "change-pass", username], password);
    if (changed.status !== 0) throw new Error("ntfy user failed");
  }
  runOrThrow(runner, ["access", "--reset", username, `${topic}*`]);
  if (runOrThrow(runner, ["access", username, topic, "read-write"]).status !== 0) {
    throw new Error("ntfy access failed");
  }
}

export function ensurePublisher(payload: Record<string, unknown>, username: string, runner: NtfyRunner = runNtfy): void {
  const password = String(payload.password);
  if (password.length < 16 || password.length > 128) throw new TypeError("Ungültige ntfy-Zugangsdaten.");
  const added = runOrThrow(runner, ["user", "add", username], password);
  if (added.status !== 0) {
    const changed = runOrThrow(runner, ["user", "change-pass", username], password);
    if (changed.status !== 0) throw new Error("ntfy publisher failed");
  }
  runOrThrow(runner, ["access", "--reset", username, "*"]);
  if (runOrThrow(runner, ["access", username, "*", "write-only"]).status !== 0) {
    throw new Error("ntfy publisher access failed");
  }
}

export interface ProvisionerOptions {
  secret?: string;
  runner?: NtfyRunner;
  now?: () => number;
}

export function createProvisionerServer(options: ProvisionerOptions = {}): Server {
  const secret = options.secret ?? process.env.NTFY_PROVISIONER_SECRET ?? "";
  const runner = options.runner ?? runNtfy;
  const now = options.now ?? Date.now;
  let queue = Promise.resolve();
  return createServer(async (request, response) => {
    if (request.method === "GET") {
      reply(response, request.url === "/health" ? 200 : 404, { ok: request.url === "/health" });
      return;
    }
    if (request.method !== "POST") {
      reply(response, 404, { error: "Unbekannte Operation." });
      return;
    }
    if (!secret) {
      reply(response, 503, { error: "Provisionierungs-Secret fehlt." });
      return;
    }
    const body = await readBody(request);
    if (!body) {
      reply(response, 400, { error: "Ungültige Anfragegröße." });
      return;
    }
    const signature = request.headers["x-provisioner-signature"];
    const expected = createHmac("sha256", secret).update(body).digest();
    const signatureText = String(signature ?? "");
    const supplied = /^[0-9a-f]{64}$/.test(signatureText) ? Buffer.from(signatureText, "hex") : Buffer.alloc(0);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      reply(response, 401, { error: "Ungültige Signatur." });
      return;
    }
    let payload: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(body.toString("utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      payload = parsed as Record<string, unknown>;
      if (!Number.isInteger(Number(payload.timestamp)) || typeof payload.username !== "string") throw new Error();
    } catch {
      reply(response, 400, { error: "Ungültige Anfrage." });
      return;
    }
    const username = String(payload.username);
    if (Math.abs(Math.floor(now() / 1000) - Number(payload.timestamp)) > 30 || !USERNAME_RE.test(username)) {
      reply(response, 400, { error: "Ungültige oder abgelaufene Anfrage." });
      return;
    }
    const operation = request.url;
    if (!["/ensure", "/ensure-publisher", "/delete"].includes(operation ?? "")) {
      reply(response, 404, { error: "Unbekannte Operation." });
      return;
    }
    let release!: () => void;
    const previous = queue;
    queue = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try {
      if (operation === "/ensure") ensureReader(payload, username, runner);
      else if (operation === "/ensure-publisher") ensurePublisher(payload, username, runner);
      else {
        const result = runOrThrow(runner, ["user", "del", username]);
        if (result.status !== 0 && !`${result.stderr}${result.stdout}`.toLowerCase().includes("does not exist")) {
          throw new Error("ntfy delete failed");
        }
      }
      reply(response, 200, { ok: true });
    } catch (error) {
      const status = error instanceof TypeError ? 400 : 502;
      reply(response, status, status === 400
        ? { error: error.message }
        : { error: "ntfy-Provisionierung fehlgeschlagen." });
    } finally {
      release();
    }
  });
}

export function startProvisioner(port = Number(process.env.PORT ?? 8080)): Server {
  if (!process.env.NTFY_PROVISIONER_SECRET) throw new Error("NTFY_PROVISIONER_SECRET fehlt.");
  const server = createProvisionerServer();
  server.listen(port, "0.0.0.0");
  return server;
}
