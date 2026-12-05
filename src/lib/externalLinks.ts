const meta = import.meta as ImportMeta & { env?: Record<string, string | undefined> };
type RuntimeConfig = { kalenderUrl?: string; vpEnabled?: boolean };
type RuntimeWindow = Window & { __CALLE_RUNTIME_CONFIG__?: RuntimeConfig };

const browserOrigin = typeof window !== 'undefined' ? window.location.origin : '';
const runtimeConfig = typeof window !== 'undefined' ? (window as RuntimeWindow).__CALLE_RUNTIME_CONFIG__ : undefined;
const runtimeKalenderUrl = runtimeConfig?.kalenderUrl?.trim();

export const KALENDER_URL =
  runtimeKalenderUrl || meta.env?.VITE_KALENDER_URL || browserOrigin || 'http://127.0.0.1:3000';
export const VERTRETUNGSPLAN_ENABLED = runtimeConfig?.vpEnabled !== false;
export const VERTRETUNGSPLAN_URL = '/vp/';
