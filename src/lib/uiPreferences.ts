// Leichtgewichtige Darstellungseinstellungen, die der Browser sofort ohne
// Serverabfrage lesen kann. Es werden keine Geheimnisse oder Sitzungsdaten
// gespeichert, nur Theme, Akzentfarbe und VP-Anzeigeoptionen.
export type ThemeMode = 'system' | 'light' | 'dark';

export interface UiPreferencesSnapshot {
  username: string;
  themeMode: ThemeMode;
  accentColor: string;
  vpBlockMode: boolean;
  vpShowTimes: boolean;
}

export const UI_PREFS_COOKIE_NAME = 'calle_ui';
export const DEFAULT_ACCENT_COLOR = '#f42b6a';
const MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
const PUBLIC_UI_SEGMENTS = new Set(['login', 'notes', 'datenschutz', 'impressum', 'info']);

function normalizeUsername(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64 || /[\u0000-\u001f\u007f;]/.test(trimmed)) return '';
  return trimmed;
}

export function normalizeThemeMode(value: unknown): ThemeMode | null {
  return value === 'system' || value === 'light' || value === 'dark' ? value : null;
}

export function normalizeAccentColor(value: unknown): string | null {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null;
}

export function serializeUiPreferences(prefs: UiPreferencesSnapshot): string {
  const payload: Record<string, unknown> = {
    v: 1,
    t: normalizeThemeMode(prefs.themeMode) ?? 'system',
    a: normalizeAccentColor(prefs.accentColor) ?? DEFAULT_ACCENT_COLOR,
    b: prefs.vpBlockMode ? 1 : 0,
    s: prefs.vpShowTimes ? 1 : 0,
  };
  const username = normalizeUsername(prefs.username);
  if (username) payload.u = username;
  return encodeURIComponent(JSON.stringify(payload));
}

export function parseUiPreferences(raw: string | null | undefined): UiPreferencesSnapshot | null {
  if (!raw) return null;
  let text = raw;
  try {
    text = decodeURIComponent(raw);
  } catch {
    return null;
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  const themeMode = normalizeThemeMode(record.t);
  const accentColor = normalizeAccentColor(record.a);
  if (!themeMode && !accentColor) return null;
  return {
    username: normalizeUsername(record.u),
    themeMode: themeMode ?? 'system',
    accentColor: accentColor ?? DEFAULT_ACCENT_COLOR,
    vpBlockMode: record.b === undefined ? true : record.b === 1 || record.b === true,
    vpShowTimes: record.s === 1 || record.s === true,
  };
}

export function readUiPreferencesFromCookieHeader(cookieHeader: string | undefined): UiPreferencesSnapshot | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== UI_PREFS_COOKIE_NAME) continue;
    return parseUiPreferences(part.slice(index + 1).trim());
  }
  return null;
}

export function readUiPreferencesCookie(): UiPreferencesSnapshot | null {
  if (typeof document === 'undefined') return null;
  return readUiPreferencesFromCookieHeader(document.cookie);
}

function cookieSuffix(): string {
  const secure = typeof window !== 'undefined' && window.location.protocol === 'https:' ? '; Secure' : '';
  return `; Path=/; SameSite=Lax${secure}`;
}

export function writeUiPreferencesCookie(prefs: UiPreferencesSnapshot): void {
  if (typeof document === 'undefined') return;
  const value = serializeUiPreferences(prefs);
  document.cookie = `${UI_PREFS_COOKIE_NAME}=${value}; Max-Age=${MAX_AGE_SECONDS}${cookieSuffix()}`;
}

export function clearUiPreferencesCookie(): void {
  if (typeof document === 'undefined') return;
  document.cookie = `${UI_PREFS_COOKIE_NAME}=; Max-Age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT${cookieSuffix()}`;
}

function firstPathSegment(pathname: string): string {
  const raw = pathname.split('/').filter(Boolean)[0] ?? '';
  try {
    return decodeURIComponent(raw).toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
}

export function uiPreferencesAllowedForPath(prefs: UiPreferencesSnapshot, pathname: string): boolean {
  const segment = firstPathSegment(pathname);
  if (!segment || PUBLIC_UI_SEGMENTS.has(segment)) return true;
  return !prefs.username || prefs.username.toLowerCase() === segment;
}

export function readUiPreferencesForRoute(pathname: string): UiPreferencesSnapshot | null {
  const prefs = readUiPreferencesCookie();
  return prefs && uiPreferencesAllowedForPath(prefs, pathname) ? prefs : null;
}

export function readUiPreferencesForUser(username: string): UiPreferencesSnapshot | null {
  const prefs = readUiPreferencesCookie();
  if (!prefs || !prefs.username) return null;
  return prefs.username.toLowerCase() === username.toLowerCase() ? prefs : null;
}

export function applyUiPreferencesToDocument(prefs: UiPreferencesSnapshot | null): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const cssVars = ['--accent', '--accent-h', '--edge', '--cal-pink'];
  if (!prefs) {
    root.removeAttribute('data-theme');
    for (const name of cssVars) root.style.removeProperty(name);
    return;
  }
  const themeMode = normalizeThemeMode(prefs.themeMode);
  if (themeMode === 'light' || themeMode === 'dark') root.dataset.theme = themeMode;
  else root.removeAttribute('data-theme');
  const accent = normalizeAccentColor(prefs.accentColor);
  if (accent) {
    for (const name of cssVars) root.style.setProperty(name, accent);
  }
}

export function buildHtmlUiAttributes(prefs: UiPreferencesSnapshot | null): string {
  if (!prefs) return '';
  const themeMode = normalizeThemeMode(prefs.themeMode);
  const accent = normalizeAccentColor(prefs.accentColor);
  let attributes = '';
  if (themeMode === 'dark' || themeMode === 'light') attributes += ` data-theme="${themeMode}"`;
  if (accent) {
    attributes += ` style="--accent:${accent};--accent-h:${accent};--edge:${accent};--cal-pink:${accent}"`;
  }
  return attributes;
}
