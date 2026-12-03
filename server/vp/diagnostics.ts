import { performance } from "node:perf_hooks";
import type { NtfyFetch, NtfyResponse } from "./types";

export type DiagnosticLevel = "DEBUG" | "INFO" | "WARNING" | "ERROR";
export type DiagnosticFields = Record<string, unknown>;

const levels: Record<DiagnosticLevel, number> = { DEBUG: 10, INFO: 20, WARNING: 30, ERROR: 40 };
let logLevel: DiagnosticLevel = "INFO";

export function configureLogging(level = process.env.NTFY_LOG_LEVEL ?? "INFO"): void {
  const normalized = level.toUpperCase() as DiagnosticLevel;
  logLevel = normalized in levels ? normalized : "INFO";
}

export function emit(event: string, fields: DiagnosticFields = {}, level: DiagnosticLevel = "INFO"): void {
  if (levels[level] < levels[logLevel]) return;
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
}

export function endpoint(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.hostname}:${parsed.port || (parsed.protocol === "https:" ? 443 : 80)}`;
  } catch {
    return "invalid-url";
  }
}

export class NtfyRequestError extends Error {
  readonly status: number | null;
  readonly response: NtfyResponse | null;
  readonly name: string;

  constructor(message: string, response: NtfyResponse | null = null, name = "NtfyRequestError") {
    super(message);
    this.name = name;
    this.response = response;
    this.status = response?.status ?? null;
  }
}

export async function errorFields(error: unknown): Promise<DiagnosticFields> {
  const response = error instanceof NtfyRequestError ? error.response : null;
  const status = response?.status ?? null;
  const reason = status === 401 ? "authentication"
    : status === 403 ? "topic_permission"
      : status === 429 ? "rate_limit"
        : error instanceof Error && error.name === "TimeoutError" ? "timeout"
          : error instanceof Error && ["FetchError", "ConnectionError"].includes(error.name) ? "connection"
            : "request_failed";
  const fields: DiagnosticFields = {
    error_type: error instanceof Error ? error.name : typeof error,
    status,
    reason,
  };
  if (response && typeof (response as Response).clone === "function") {
    try {
      const body = await response.clone().json() as { code?: unknown };
      if (typeof body?.code === "number" && Number.isInteger(body.code)) fields.ntfy_code = body.code;
    } catch { /* Response bodies need not be JSON. */ }
  }
  return fields;
}

function retryDelay(response: NtfyResponse): number | null {
  const code = (response as unknown as { ntfyErrorCode?: number }).ntfyErrorCode;
  if (code !== undefined && code !== 42901) return null;
  const value = response.headers.get("Retry-After");
  if (value === null) return 5;
  let delay = Number(value);
  if (!Number.isFinite(delay)) {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return 5;
    delay = (parsed - Date.now()) / 1000;
  }
  return delay >= 0 && delay <= 10 ? Math.max(0.1, delay) : null;
}

async function readErrorCode(response: NtfyResponse): Promise<number | undefined> {
  try {
    const body = await response.clone().json() as { code?: unknown };
    return typeof body?.code === "number" && Number.isInteger(body.code) ? body.code : undefined;
  } catch {
    return undefined;
  }
}

function asFetchError(error: unknown, response?: NtfyResponse): NtfyRequestError {
  if (error instanceof NtfyRequestError) return error;
  if (error instanceof Error && error.name === "AbortError") {
    return new NtfyRequestError("Request timed out", response ?? null, "TimeoutError");
  }
  return new NtfyRequestError("Request failed", response ?? null,
    error instanceof Error ? error.name : "NtfyRequestError");
}

export async function request(
  fetcher: NtfyFetch,
  url: string,
  options: {
    operation: string;
    retryRateLimit?: boolean;
    sleep?: (milliseconds: number) => Promise<void>;
  } & RequestInit,
): Promise<NtfyResponse> {
  const { operation, retryRateLimit = false, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), ...init } = options;
  const started = performance.now();
  let response: NtfyResponse | undefined;
  try {
    response = await fetcher(url, init);
    if (retryRateLimit && response.status === 429) {
      const code = await readErrorCode(response);
      (response as unknown as { ntfyErrorCode?: number }).ntfyErrorCode = code;
      const delay = retryDelay(response);
      if (delay !== null) {
        emit("ntfy.rate_limit_retry", {
          operation, endpoint: endpoint(url), delay_seconds: delay,
        }, "WARNING");
        await response.arrayBuffer();
        await sleep(delay * 1000);
        response = await fetcher(url, init);
      }
    }
    if (!response.ok) throw new NtfyRequestError("ntfy request rejected", response, "HTTPError");
  } catch (caught) {
    const error = asFetchError(caught, response);
    emit("ntfy.request_failed", {
      operation,
      endpoint: endpoint(url),
      duration_ms: Math.round(performance.now() - started),
      ...await errorFields(error),
    }, "ERROR");
    throw error;
  }
  emit("ntfy.request_ok", {
    operation, endpoint: endpoint(url), status: response.status,
    duration_ms: Math.round(performance.now() - started),
  });
  return response;
}

export function statusError(response: NtfyResponse, message = "ntfy request rejected"): NtfyRequestError {
  return new NtfyRequestError(message, response, "HTTPError");
}

export function errorSummary(error: unknown): string {
  const fields = error instanceof NtfyRequestError
    ? `status=${error.status ?? "none"} reason=${error.status === 429 ? "rate_limit" : "request_failed"}`
    : `error_type=${error instanceof Error ? error.name : typeof error}`;
  return fields;
}
