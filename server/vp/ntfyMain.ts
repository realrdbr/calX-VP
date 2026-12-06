import type { NtfyFetch, Plan } from "./types";
import { resolveNtfyPublisherAuth } from "./service";

export interface VpDataAdapter {
  log(message: string): void;
  cleanupCache(): void | Promise<void>;
  loadPlanFromCache(date: Date): Plan | null | Promise<Plan | null>;
  fetchPlanFromVpMobil(date: Date): Promise<Plan>;
  isRemotePlanNewer(cached: Plan | null, remote: Plan): boolean;
  savePlanToCache(date: Date, plan: Plan): void | Promise<void>;
  isNotFound(error: unknown): boolean;
  isUnauthorized(error: unknown): boolean;
}

function isoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export async function sendNotify(
  user = "all",
  env: NodeJS.ProcessEnv = process.env,
  fetcher: NtfyFetch = fetch as NtfyFetch,
  log: (message: string) => void = console.log,
): Promise<void> {
  log(`Send notification to ${user}`);
  const url = (env.NTFY_INTERNAL_URL ?? "").replace(/\/+$/, "");
  if (!url) throw new Error("NTFY_INTERNAL_URL muss für den internen ntfy-Dienst gesetzt sein.");
  const [username, password] = resolveNtfyPublisherAuth(env);
  const topic = env.NTFY_TOPIC ?? "vprintfy";
  await fetcher(`${url}/${topic}`, {
    method: "POST",
    body: "Neuer Plan verfügbar!",
    headers: {
      Priority: "normal", Title: "VPrintfy", Tags: "calendar",
      Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
    },
    signal: AbortSignal.timeout(10_000),
  }).then(async response => {
    if (!response.ok) throw new Error(`ntfy HTTP ${response.status}`);
  });
}

export async function lookForUpdate(
  selectedDate: Date,
  vpData: VpDataAdapter,
  options: { env?: NodeJS.ProcessEnv; fetcher?: NtfyFetch } = {},
): Promise<void> {
  await vpData.cleanupCache();
  const cachedPlan = await vpData.loadPlanFromCache(selectedDate);
  let remotePlan: Plan;
  try {
    remotePlan = await vpData.fetchPlanFromVpMobil(selectedDate);
  } catch (error) {
    const day = isoDate(selectedDate);
    if (vpData.isNotFound(error)) {
      if (cachedPlan) {
        vpData.log(`VpMobil hat keinen Plan für ${day} geliefert. Nutze vorhandenen Cache.`);
        return;
      }
      vpData.log(`VpMobil hat keinen Plan für ${day} geliefert und es gibt keinen Cache.`);
      throw error;
    }
    if (vpData.isUnauthorized(error)) {
      vpData.log("VpMobil-Zugriff verweigert. Zugangsdaten prüfen.");
      throw error;
    }
    if (cachedPlan) {
      vpData.log(`VpMobil konnte nicht erreicht werden (${String(error)}). Nutze vorhandenen Cache.`);
      return;
    }
    vpData.log(`VpMobil konnte nicht erreicht werden (${String(error)}) und es gibt keinen Cache.`);
    throw error;
  }
  const day = isoDate(selectedDate);
  if (vpData.isRemotePlanNewer(cachedPlan, remotePlan)) {
    vpData.log(`Neuerer Plan für ${day} gefunden. Cache wird aktualisiert.`);
    await vpData.savePlanToCache(selectedDate, remotePlan);
    await sendNotify("all", options.env, options.fetcher, vpData.log.bind(vpData));
    return;
  }
  vpData.log(`Kein neuerer Plan für ${day} gefunden. Nutze vorhandenen Cache.`);
}

export async function runForever(
  vpData: VpDataAdapter,
  options: { env?: NodeJS.ProcessEnv; fetcher?: NtfyFetch; now?: () => Date } = {},
): Promise<never> {
  const env = options.env ?? process.env;
  const interval = Number(env.NOTIFICATION_INTERVAL_SECONDS ?? "60");
  if (!Number.isInteger(interval) || interval < 0) throw new Error("NOTIFICATION_INTERVAL_SECONDS muss eine nicht-negative ganze Zahl sein.");
  while (true) {
    await lookForUpdate(options.now?.() ?? new Date(), vpData, options);
    await new Promise(resolve => setTimeout(resolve, interval * 1000));
  }
}
