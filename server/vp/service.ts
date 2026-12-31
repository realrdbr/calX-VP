import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { generateNtfyPassword } from "../ntfyPassword";
import { request, statusError } from "./diagnostics";
import type { NtfyFetch, NtfyResponse } from "./types";

export function resolveNtfyInternalUrl(env: NodeJS.ProcessEnv = process.env, inContainer = existsSync("/.dockerenv")): string {
  const configured = env.NTFY_INTERNAL_URL?.trim();
  if (!configured) throw new Error("NTFY_INTERNAL_URL muss für den internen ntfy-Dienst gesetzt sein.");
  const requested = configured.replace(/\/+$/, "");
  const parsed = new URL(requested);
  if (inContainer && ["127.0.0.1", "localhost"].includes(parsed.hostname)) return "http://ntfy";
  if (!inContainer && parsed.hostname === "ntfy") return `http://127.0.0.1:${Number(env.NTFY_PORT ?? "8090")}`;
  return requested;
}

export function resolveNtfyPublisherAuth(env: NodeJS.ProcessEnv = process.env): [string, string] {
  const username = (env.NTFY_SERVER_USERNAME ?? "vpmobil_server").trim() || "vpmobil_server";
  const password = (env.NTFY_SERVER_PASSWORD ?? "").trim();
  if (password) return [username, password];
  const seed = (env.APP_ENCRYPTION_KEY ?? "").trim();
  if (!seed) return [username, "vpmobil-server-local-only"];
  const material = Buffer.concat([
    createHash("sha256").update(seed).digest(),
    createHash("sha256").update(`${seed}:ntfy`).digest().subarray(0, 16),
  ]);
  return [username, material.toString("base64url")];
}

export interface ComposeResult { status: number | null; stdout: string; stderr: string }
export type ComposeRunner = (args: string[], cwd: string, env: NodeJS.ProcessEnv) => ComposeResult;

const defaultComposeRunner: ComposeRunner = (args, cwd, env) => {
  const result = spawnSync("docker", ["compose", ...args], {
    cwd, env, encoding: "utf8", timeout: 45_000, shell: false,
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};

function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

function sortedJson(value: Record<string, unknown>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))));
}

export interface NtfyServiceOptions {
  root: string;
  env?: NodeJS.ProcessEnv;
  fetcher?: NtfyFetch;
  composeRunner?: ComposeRunner;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

export class NtfyService {
  readonly root: string;
  readonly composeFile: string;
  readonly baseUrl: string;
  readonly internalUrl: string;
  readonly provisionerUrl: string;
  readonly provisionerSecret: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetcher: NtfyFetch;
  private readonly composeRunner: ComposeRunner;
  private readonly now: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;

  constructor(options: NtfyServiceOptions) {
    this.root = resolve(options.root);
    this.env = options.env ?? process.env;
    const composeName = this.env.NTFY_COMPOSE_FILE ?? "ntfy-compose.yml";
    let composeFile = join(this.root, composeName);
    if (!existsSync(composeFile) && existsSync(join(this.root, "docker-compose.yml"))) {
      composeFile = join(this.root, "docker-compose.yml");
    }
    this.composeFile = composeFile;
    this.baseUrl = (this.env.NTFY_PUBLIC_URL ?? "http://localhost:3000/ntfy").replace(/\/+$/, "");
    this.internalUrl = resolveNtfyInternalUrl(this.env);
    this.provisionerUrl = (this.env.NTFY_PROVISIONER_URL ?? "").replace(/\/+$/, "");
    this.provisionerSecret = this.env.NTFY_PROVISIONER_SECRET ?? this.env.APP_ENCRYPTION_KEY ?? "";
    this.fetcher = options.fetcher ?? (fetch as NtfyFetch);
    this.composeRunner = options.composeRunner ?? defaultComposeRunner;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? (ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms)));
  }

  async provision(operation: string, values: Record<string, string>): Promise<void> {
    if (!this.provisionerUrl) throw new Error("Der interne ntfy-Provisionierungsdienst ist nicht konfiguriert.");
    if (!this.provisionerSecret) throw new Error("Das ntfy-Provisionierungs-Secret fehlt.");
    const body = sortedJson({ ...values, timestamp: Math.floor(this.now() / 1000) });
    const signature = createHmac("sha256", this.provisionerSecret).update(body).digest("hex");
    const response = await request(this.fetcher, `${this.provisionerUrl}/${operation}`, {
      operation: `provision:${operation}`,
      method: "POST",
      body,
      headers: { "Content-Type": "application/json", "X-Provisioner-Signature": signature },
      signal: AbortSignal.timeout(35_000),
      sleep: this.sleep,
    });
    if (!response.ok) throw new Error(`ntfy-Provisionierung wurde abgelehnt (HTTP ${response.status}).`);
  }

  private compose(args: string[], env: Record<string, string> = {}): ComposeResult {
    return this.composeRunner(["-f", this.composeFile, ...args], this.root, { ...this.env, ...env });
  }

  async ensureRunning(): Promise<void> {
    if (!["1", "true", "yes"].includes((this.env.NTFY_AUTOSTART ?? "true").toLowerCase())) {
      if (this.provisionerUrl) await this.ensureServerPublisher();
      return;
    }
    const result = this.compose(["up", "-d", "ntfy"]);
    if (result.status !== 0) {
      throw new Error("ntfy konnte nicht per Docker Compose gestartet werden: " + (result.stderr.trim() || result.stdout.trim()));
    }
    const deadline = this.now() + 20_000;
    while (this.now() < deadline) {
      try {
        const response = await this.fetcher(`${this.internalUrl}/v1/health`, { signal: AbortSignal.timeout(2_000) });
        if (response.ok) {
          await this.ensureServerPublisher();
          return;
        }
      } catch { /* Continue waiting for the health endpoint. */ }
      await this.sleep(500);
    }
    throw new Error(`ntfy ist unter ${this.internalUrl} nach dem Start nicht erreichbar.`);
  }

  async createReader(): Promise<[string, string, string]> {
    const username = `u_${randomBytes(12).toString("hex")}`;
    const password = generateNtfyPassword();
    const topic = `vpmobil-${randomToken().replaceAll("_", "a").replaceAll("-", "b")}`;
    if (this.provisionerUrl) {
      await this.provision("ensure", { topic, username, password });
      return [topic, username, password];
    }
    const added = this.compose(["exec", "-T", "-e", `NTFY_PASSWORD=${password}`, "ntfy", "ntfy", "user", "add", username]);
    if (added.status !== 0) throw new Error("ntfy-Nutzer konnte nicht angelegt werden: " + (added.stderr.trim() || added.stdout.trim()));
    const access = this.compose(["exec", "-T", "ntfy", "ntfy", "access", username, topic, "read-write"]);
    if (access.status !== 0) {
      this.compose(["exec", "-T", "ntfy", "ntfy", "user", "del", username]);
      throw new Error("ntfy-Zugriffsrecht konnte nicht gesetzt werden: " + (access.stderr.trim() || access.stdout.trim()));
    }
    return [topic, username, password];
  }

  async ensureReaderCredentials(topic: string, username: string, password: string): Promise<void> {
    if (this.provisionerUrl) {
      await this.provision("ensure", { topic, username, password });
      return;
    }
    const add = this.compose(["exec", "-T", "-e", `NTFY_PASSWORD=${password}`, "ntfy", "ntfy", "user", "add", username]);
    if (add.status !== 0) {
      const change = this.compose(["exec", "-T", "-e", `NTFY_PASSWORD=${password}`, "ntfy", "ntfy", "user", "change-pass", username]);
      if (change.status !== 0) {
        throw new Error("ntfy-Nutzer konnte nicht angelegt/aktualisiert werden: "
          + (change.stderr.trim() || change.stdout.trim() || add.stderr.trim() || add.stdout.trim()));
      }
    }
    this.compose(["exec", "-T", "ntfy", "ntfy", "access", "--reset", username, `${topic}*`]);
    const access = this.compose(["exec", "-T", "ntfy", "ntfy", "access", username, topic, "read-write"]);
    if (access.status !== 0) throw new Error("ntfy-Zugriffsrecht konnte nicht gesetzt werden: " + (access.stderr.trim() || access.stdout.trim()));
  }

  async ensureServerPublisher(): Promise<void> {
    const [username, password] = resolveNtfyPublisherAuth(this.env);
    if (this.provisionerUrl) {
      await this.provision("ensure-publisher", { username, password });
      return;
    }
    const add = this.compose(["exec", "-T", "-e", `NTFY_PASSWORD=${password}`, "ntfy", "ntfy", "user", "add", username]);
    if (add.status !== 0) {
      const change = this.compose(["exec", "-T", "-e", `NTFY_PASSWORD=${password}`, "ntfy", "ntfy", "user", "change-pass", username]);
      if (change.status !== 0) throw new Error("ntfy-Servernutzer konnte nicht angelegt/aktualisiert werden: "
        + (change.stderr.trim() || change.stdout.trim() || add.stderr.trim() || add.stdout.trim()));
    }
    const access = this.compose(["exec", "-T", "ntfy", "ntfy", "access", username, "*", "write-only"]);
    if (access.status !== 0) throw new Error("ntfy-Servernutzer konnte nicht autorisiert werden: " + (access.stderr.trim() || access.stdout.trim()));
  }

  async deleteReader(username: string): Promise<void> {
    if (this.provisionerUrl) {
      await this.provision("delete", { username });
      return;
    }
    const result = this.compose(["exec", "-T", "ntfy", "ntfy", "user", "del", username]);
    if (result.status !== 0) throw new Error("ntfy-Nutzer konnte nicht gelöscht werden: " + (result.stderr.trim() || result.stdout.trim()));
  }

  async sendTestNotification(topic: string, message: string): Promise<void> {
    const [username, password] = resolveNtfyPublisherAuth(this.env);
    const response = await this.fetcher(`${this.internalUrl}/${topic}`, {
      method: "POST",
      body: message,
      signal: AbortSignal.timeout(10_000),
      headers: {
        Title: "VPrintfy-Test", Priority: "high", Tags: "white_check_mark",
        Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
      },
    } as RequestInit);
    if (!response.ok) throw statusError(response);
  }
}
