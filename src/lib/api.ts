import { normalizeUsernameRoute } from '../../server/usernameRoute';
import type { UserFeatureKey, UserFeatures } from '../types';

const calendarEventsCache = new Map<string, { value?: unknown; savedAt: number; pending?: Promise<unknown> }>();
const calendarCategoriesCache = new Map<string, { value?: unknown; savedAt: number; pending?: Promise<unknown> }>();
const coursesCache = new Map<string, { value?: unknown; savedAt: number; pending?: Promise<unknown> }>();
const CALENDAR_EVENTS_CACHE_MS = 20_000;
const CALENDAR_CATEGORIES_CACHE_MS = 60_000;
const COURSES_CACHE_MS = 60_000;
const CALENDAR_EVENTS_STORAGE_PREFIX = 'calle.calendar.events.v1:';
const CALENDAR_EVENTS_STORED_DISPLAY_MS = 30 * 60 * 1000;
const CURRENT_SESSION_CACHE_MS = 5000;
let currentSessionCache: { at: number; value: unknown } | null = null;

export function invalidateCurrentSessionCache(): void {
  currentSessionCache = null;
}

function readStoredCalendarEvents(url: string): { at: number; etag?: string; value: unknown } | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(CALENDAR_EVENTS_STORAGE_PREFIX + url);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const entry = parsed as Record<string, unknown>;
    if (typeof entry.at !== 'number' || !Array.isArray(entry.value)) return null;
    if (Date.now() - entry.at > CALENDAR_EVENTS_STORED_DISPLAY_MS) {
      window.sessionStorage.removeItem(CALENDAR_EVENTS_STORAGE_PREFIX + url);
      return null;
    }
    return { at: entry.at, etag: typeof entry.etag === 'string' ? entry.etag : undefined, value: entry.value };
  } catch {
    return null;
  }
}

function writeStoredCalendarEvents(url: string, entry: { at: number; etag?: string; value: unknown }): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(CALENDAR_EVENTS_STORAGE_PREFIX + url, JSON.stringify(entry));
  } catch {
    // Storage unavailable or full: the in-memory cache still works.
  }
}

function removeStoredCalendarEvents(url: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(CALENDAR_EVENTS_STORAGE_PREFIX + url);
  } catch {
    // Storage unavailable.
  }
}

export function getApiUrl(pathname = typeof window === 'undefined' ? '/' : window.location.pathname): string {
  const calendarRoute = normalizeUsernameRoute(pathname, 'calendar');
  if (calendarRoute) return calendarRoute.prefix;
  const vpRoute = normalizeUsernameRoute(pathname, 'vp');
  if (vpRoute) return `/${encodeURIComponent(vpRoute.username)}/calendar`;
  const accountRoute = /^\/([^/]+)\/(?:settings|admin|notes|converter|background|background-remover|hintergrund)(?:\/|$)/.exec(pathname);
  if (accountRoute) {
    return normalizeUsernameRoute(`/${accountRoute[1]}/calendar`, 'calendar')?.prefix ?? '';
  }
  return '';
}

export class ApiError extends Error {
  retryAfter?: number;
  constructor(message: string, retryAfter?: number) {
    super(message);
    this.name = 'ApiError';
    this.retryAfter = retryAfter;
  }
}

function getHeaders(adminToken?: string) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (adminToken) headers['X-Admin-Token'] = adminToken;
  return headers;
}

async function readError(res: Response, fallback: string) {
  const text = await res.text();
  if (!text) return fallback;
  try {
    const parsed = JSON.parse(text);
    return parsed.error || fallback;
  } catch {
    return text;
  }
}

export async function checkUser(username?: string) {
  const accountPath = getApiUrl();
  const base = `${accountPath}/api`;
  const url = username ? `${base}/check?username=${encodeURIComponent(username)}` : `${base}/check`;
  const res = await fetch(url, { headers: getHeaders() });
  if (!res.ok) {
    const error = await res.json().catch(() => ({}));
    const retryAfter = Number(error.retryAfter || res.headers.get('Retry-After')) || undefined;
    throw new ApiError(error.error || 'Benutzerprüfung fehlgeschlagen', retryAfter);
  }
  return res.json();
}

export async function fetchLoginLockSeconds(): Promise<number> {
  const res = await fetch(`${getApiUrl()}/api/login-lock`, { headers: getHeaders(), cache: 'no-store' });
  if (!res.ok) return 0;
  const data = await res.json().catch(() => ({}));
  return Math.max(0, Number(data.retryAfter) || 0);
}

export async function fetchCurrentSession() {
  if (currentSessionCache && Date.now() - currentSessionCache.at < CURRENT_SESSION_CACHE_MS) {
    return currentSessionCache.value;
  }
  const res = await fetch(`${getApiUrl()}/api/session`, { headers: getHeaders(), credentials: 'same-origin' });
  if (!res.ok) return null;
  const value = await res.json();
  currentSessionCache = { at: Date.now(), value };
  return value;
}

export async function hasActiveSession(): Promise<boolean> {
  const res = await fetch(`${getApiUrl()}/api/session`, {
    headers: getHeaders(), credentials: 'same-origin', cache: 'no-store'
  });
  if (res.ok) return true;
  if (res.status === 401 || res.status === 403) return false;
  throw new Error(`Sessionstatus vorübergehend nicht verfügbar (${res.status})`);
}

export async function logoutSession() {
  invalidateCurrentSessionCache();
  clearCalendarDataCaches();
  await fetch(`${getApiUrl()}/api/logout`, { method: 'POST', headers: getHeaders(), credentials: 'same-origin' });
}

export async function acknowledgeInfo() {
  const res = await fetch(`${getApiUrl()}/api/info/acknowledge`, { method: 'POST', headers: getHeaders(), credentials: 'same-origin' });
  if (!res.ok) throw new Error(await readError(res, 'Info-Bestätigung konnte nicht gespeichert werden.'));
  return res.json();
}

export async function markOnboardingDone() {
  const res = await fetch(`${getApiUrl()}/api/onboarding/done`, { method: 'POST', headers: getHeaders(), credentials: 'same-origin' });
  if (!res.ok) throw new Error(await readError(res, 'Einführung konnte nicht gespeichert werden.'));
  return res.json();
}

export async function registerUser(username: string, pin?: string) {
  const res = await fetch(`${getApiUrl()}/api/register`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({ username, pin }),
  });
  if (!res.ok) {
    const error = await res.json();
    throw new Error(error.error || 'Register failed');
  }
  const data = await res.json();
  return data;
}

export async function loginUser(username: string, pin?: string) {
  const res = await fetch(`${getApiUrl()}/api/login`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({ username, pin }),
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({}));
    const retryAfter = Number(error.retryAfter || res.headers.get('Retry-After')) || undefined;
    throw new ApiError(error.error || 'Login failed', retryAfter);
  }
  const data = await res.json();
  invalidateCurrentSessionCache();
  clearCalendarDataCaches();
  return data;
}

export async function loginVpUser(username: string, pin?: string) {
  const body = new URLSearchParams({ username, pin: pin ?? '' });
  const res = await fetch(`/${encodeURIComponent(username)}/vp/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    credentials: 'same-origin',
    body,
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({}));
    const retryAfter = Number(error.retryAfter || res.headers.get('Retry-After')) || undefined;
    throw new ApiError(error.error || 'Anmeldung am Vertretungsplan fehlgeschlagen', retryAfter);
  }
  invalidateCurrentSessionCache();
  clearCalendarDataCaches();
  return res.json() as Promise<{ user: { username: string; features?: UserFeatures }; sessionToken?: string }>;
}

export async function loginWithSessionToken(username: string, sessionToken: string) {
  const res = await fetch(`${getApiUrl()}/api/login`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({ username, sessionToken }),
  });
  if (!res.ok) {
    const error = await res.json();
    throw new Error(error.error || 'Session ungültig');
  }
  const data = await res.json();
  invalidateCurrentSessionCache();
  clearCalendarDataCaches();
  return data;
}

export async function fetchUser(username: string) {
  const res = await fetch(`${getApiUrl()}/api/users/${username}`, { headers: getHeaders() });
  if (!res.ok) throw new Error('User not found');
  return res.json();
}

export async function saveUserSettings(username: string, data: any) {
  const res = await fetch(`${getApiUrl()}/api/users/${username}`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const error = await res.json();
    throw new Error(error.error || 'Speichern fehlgeschlagen');
  }
  return res.json();
}

export async function uploadFile(filename: string, mimeType: string, data: string, privateAttachment = false) {
  const res = await fetch(`${getApiUrl()}/api/upload`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({ filename, mimeType, data, privateAttachment }),
  });
  if (!res.ok) {
    const error = await res.json();
    throw new Error(error.error || 'Upload fehlgeschlagen');
  }
  return res.json();
}

export function getCachedCalendarEvents(): unknown[] | null {
  const url = `${getApiUrl()}/api/events`;
  const memory = calendarEventsCache.get(url);
  if (memory?.value !== undefined) return memory.value as unknown[];
  const stored = readStoredCalendarEvents(url);
  if (!stored) return null;
  calendarEventsCache.set(url, { value: stored.value, savedAt: stored.at });
  return stored.value as unknown[];
}

export async function fetchEvents() {
  const url = `${getApiUrl()}/api/events`;
  const cached = calendarEventsCache.get(url);
  if (cached?.value !== undefined && Date.now() - cached.savedAt < CALENDAR_EVENTS_CACHE_MS) return cached.value;
  if (cached?.pending) return cached.pending;
  const stored = cached?.value === undefined ? readStoredCalendarEvents(url) : null;
  const entry = cached ?? { savedAt: 0 };
  const pending = (async () => {
    try {
      const headers: Record<string, string> = { ...getHeaders() };
      if (stored?.etag) headers['If-None-Match'] = stored.etag;
      const res = await fetch(url, { headers });
      if (res.status === 304 && stored) {
        writeStoredCalendarEvents(url, { at: Date.now(), etag: stored.etag, value: stored.value });
        return stored.value;
      }
      if (!res.ok) {
        const error = await res.json().catch(() => ({}));
        throw new Error(error.error || 'Termine konnten nicht geladen werden.');
      }
      const value = await res.json();
      writeStoredCalendarEvents(url, { at: Date.now(), etag: res.headers.get('ETag') ?? undefined, value });
      return value;
    } catch (error) {
      if (stored) return stored.value;
      throw error;
    }
  })();
  entry.pending = pending;
  calendarEventsCache.set(url, entry);
  try {
    const value = await pending;
    if (entry.pending === pending) {
      entry.value = value;
      entry.savedAt = Date.now();
      delete entry.pending;
    }
    while (calendarEventsCache.size > 8) calendarEventsCache.delete(calendarEventsCache.keys().next().value!);
    return value;
  } catch (error) {
    if (entry.pending === pending) calendarEventsCache.delete(url);
    throw error;
  }
}

export function hasFreshCalendarEventsCache(): boolean {
  const entry = calendarEventsCache.get(`${getApiUrl()}/api/events`);
  return entry?.value !== undefined && Date.now() - entry.savedAt < CALENDAR_EVENTS_CACHE_MS;
}

export function invalidateCalendarEventsCache(): void {
  const url = `${getApiUrl()}/api/events`;
  calendarEventsCache.delete(url);
  removeStoredCalendarEvents(url);
}

export async function createEvent(eventData: any) {
  const res = await fetch(`${getApiUrl()}/api/events`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify(eventData),
  });
  if (!res.ok) throw new Error((await res.json()).error || 'Termin konnte nicht erstellt werden.');
  const result = await res.json();
  invalidateCalendarEventsCache();
  return result;
}

export async function updateEvent(id: string, eventData: any) {
  const res = await fetch(`${getApiUrl()}/api/events/${id}`, {
    method: 'PUT',
    headers: getHeaders(),
    body: JSON.stringify(eventData),
  });
  if (!res.ok) {
    const error = new Error((await res.json()).error || 'Termin konnte nicht geändert werden.') as Error & { status: number };
    error.status = res.status;
    throw error;
  }
  const result = await res.json();
  invalidateCalendarEventsCache();
  return result;
}

export async function deleteEvent(id: string) {
  const res = await fetch(`${getApiUrl()}/api/events/${id}`, {
    method: 'DELETE',
    headers: getHeaders(),
  });
  if (!res.ok) throw new Error((await res.json()).error || 'Termin konnte nicht gelöscht werden.');
  const result = await res.json();
  invalidateCalendarEventsCache();
  return result;
}

export async function fetchCourses() {
  const url = `${getApiUrl()}/api/courses`;
  const cached = coursesCache.get(url);
  if (cached?.value !== undefined && Date.now() - cached.savedAt < COURSES_CACHE_MS) return cached.value;
  if (cached?.pending) return cached.pending;
  const entry = cached ?? { savedAt: 0 };
  const pending = (async () => {
    const res = await fetch(url, { headers: getHeaders(), credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) throw new Error(await readError(res, 'Kurse konnten nicht geladen werden.'));
    return res.json();
  })();
  entry.pending = pending;
  coursesCache.set(url, entry);
  try {
    const value = await pending;
    if (entry.pending === pending) {
      entry.value = value;
      entry.savedAt = Date.now();
      delete entry.pending;
    }
    while (coursesCache.size > 8) coursesCache.delete(coursesCache.keys().next().value!);
    return value;
  } catch (error) {
    if (entry.pending === pending) coursesCache.delete(url);
    throw error;
  }
}

function invalidateCoursesCache(): void {
  coursesCache.delete(`${getApiUrl()}/api/courses`);
}

export async function saveCourse(courseData: { id?: string; name: string; teacher: string; type: 'LK' | 'GK' | 'AG' }, adminToken?: string) {
  if (courseData.id) {
    const res = await fetch(`${getApiUrl()}/api/courses/${courseData.id}`, {
      method: 'PUT',
      headers: getHeaders(adminToken),
      credentials: adminToken ? 'same-origin' : undefined,
      body: JSON.stringify(courseData),
    });
    if (!res.ok) throw new Error(await readError(res, 'Kurs konnte nicht gespeichert werden.'));
    invalidateCoursesCache();
    return res.json();
  }
  const res = await fetch(`${getApiUrl()}/api/courses`, {
    method: 'POST',
    headers: getHeaders(adminToken),
    credentials: adminToken ? 'same-origin' : undefined,
    body: JSON.stringify(courseData),
  });
  if (!res.ok) throw new Error(await readError(res, 'Kurs konnte nicht gespeichert werden.'));
  invalidateCoursesCache();
  return res.json();
}

export async function reorderCourses(courseIds: string[], adminToken?: string) {
  const res = await fetch(`${getApiUrl()}/api/courses/reorder`, {
    method: 'PUT',
    headers: getHeaders(adminToken),
    credentials: adminToken ? 'same-origin' : undefined,
    body: JSON.stringify({ courseIds }),
  });
  if (!res.ok) throw new Error(await readError(res, 'Kurs-Reihenfolge konnte nicht gespeichert werden.'));
  invalidateCoursesCache();
  return res.json();
}

export async function deleteCourse(id: string, adminToken?: string) {
  const res = await fetch(`${getApiUrl()}/api/courses/${id}`, {
    method: 'DELETE',
    headers: getHeaders(adminToken),
    credentials: adminToken ? 'same-origin' : undefined,
  });
  if (!res.ok) throw new Error(await readError(res, 'Kurs konnte nicht gelöscht werden.'));
  invalidateCoursesCache();
  return res.json();
}

export async function resetCoursesToDefaults() {
  const res = await fetch(`${getApiUrl()}/api/courses/reset-defaults`, {
    method: 'POST',
    headers: getHeaders(),
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error || 'Fehler beim Zurücksetzen der Kurse');
  }
  invalidateCoursesCache();
  return res.json();
}

export async function fetchAdmins() {
  const res = await fetch(`${getApiUrl()}/api/admins`, { headers: getHeaders() });
  return res.json();
}

export async function addAdmin(username: string, adminToken?: string) {
  const res = await fetch(`${getApiUrl()}/api/admins`, {
    method: 'POST',
    headers: getHeaders(adminToken),
    credentials: adminToken ? 'same-origin' : undefined,
    body: JSON.stringify({ username }),
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error || 'Fehler beim Hinzufügen des Admins');
  }
  return res.json();
}

export async function removeAdmin(username: string, adminToken?: string) {
  const res = await fetch(`${getApiUrl()}/api/admins/${encodeURIComponent(username)}`, {
    method: 'DELETE',
    headers: getHeaders(adminToken),
    credentials: adminToken ? 'same-origin' : undefined,
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error || 'Fehler beim Entfernen des Admins');
  }
  return res.json();
}

export async function adminElevate(password: string) {
  const res = await fetch(`${getApiUrl()}/api/admin/elevate`, {
    method: 'POST',
    headers: getHeaders(),
    credentials: 'same-origin',
    body: JSON.stringify({ password })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Admin-Passwort wurde abgelehnt.');
  return data as { adminToken: string; expiresIn: number; expiresAt: number };
}

export async function fetchAdminMode() {
  const res = await fetch(`${getApiUrl()}/api/admin/mode`, {
    credentials: 'same-origin',
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(await readError(res, 'Adminstatus konnte nicht geladen werden.'));
  return res.json() as Promise<{ active: boolean; expiresAt: number | null }>;
}

export async function exitAdminMode() {
  const res = await fetch(`${getApiUrl()}/api/admin/exit`, {
    method: 'POST',
    headers: getHeaders(),
    credentials: 'same-origin',
  });
  if (!res.ok) throw new Error(await readError(res, 'Adminmodus konnte nicht beendet werden.'));
}

export async function adminFetchUsers(adminToken?: string) {
  const res = await fetch(`${getApiUrl()}/api/admin/users`, {
    headers: getHeaders(adminToken),
    credentials: 'same-origin',
  });
  if (!res.ok) throw new Error(await readError(res, 'Benutzer konnten nicht geladen werden.'));
  return res.json();
}

export async function adminUpdateUserStatus(username: string, status: 'ACTIVE' | 'READ_ONLY' | 'BLOCKED' | 'VP_ONLY', adminToken?: string, pin?: string) {
  const res = await fetch(`${getApiUrl()}/api/admin/users/${username}/status`, {
    method: 'PUT',
    headers: getHeaders(adminToken),
    credentials: 'same-origin',
    body: JSON.stringify({ status, pin })
  });
  if (!res.ok) throw new Error(await readError(res, 'Benutzerstatus konnte nicht geändert werden.'));
  return res.json();
}

export async function adminAddUser(
  username: string,
  pin?: string,
  adminToken?: string,
  status: 'ACTIVE' | 'READ_ONLY' | 'BLOCKED' | 'VP_ONLY' = 'ACTIVE',
  className?: string,
  features?: Partial<UserFeatures>,
) {
  const res = await fetch(`${getApiUrl()}/api/admin/users`, {
    method: 'POST',
    headers: getHeaders(adminToken),
    credentials: 'same-origin',
    body: JSON.stringify({ username, pin, status, vpOnly: status === 'VP_ONLY', className, ...(features ? { features } : {}) })
  });
  if (!res.ok) throw new Error(await readError(res, 'Benutzer konnte nicht angelegt werden.'));
  return res.json() as Promise<{ success: boolean; username: string; isTeacher?: boolean; status?: string; features?: UserFeatures }>;
}

export async function adminUpdateUserFeatures(
  username: string,
  features: Partial<Record<UserFeatureKey, boolean>>,
  adminToken?: string,
) {
  const res = await fetch(`${getApiUrl()}/api/admin/users/${encodeURIComponent(username)}/features`, {
    method: 'PUT',
    headers: getHeaders(adminToken),
    credentials: 'same-origin',
    body: JSON.stringify({ features }),
  });
  if (!res.ok) throw new Error(await readError(res, 'Features konnten nicht gespeichert werden.'));
  return res.json() as Promise<{
    success: boolean;
    username: string;
    features: UserFeatures;
    status?: 'ACTIVE' | 'READ_ONLY' | 'BLOCKED' | 'VP_ONLY';
    vpOnly?: boolean;
  }>;
}

export async function adminDeleteUser(username: string, adminToken?: string) {
  const res = await fetch(`${getApiUrl()}/api/admin/users/${username}`, {
    method: 'DELETE',
    headers: getHeaders(adminToken),
    credentials: 'same-origin',
  });
  if (!res.ok) throw new Error(await readError(res, 'Benutzer konnte nicht gelöscht werden.'));
  return res.json();
}

export async function adminResetUserPin(username: string, adminToken?: string) {
  const res = await fetch(`${getApiUrl()}/api/admin/users/${username}/reset-pin`, {
    method: 'PUT',
    headers: getHeaders(adminToken),
    credentials: 'same-origin',
  });
  if (!res.ok) throw new Error(await readError(res, 'PIN konnte nicht zurückgesetzt werden.'));
  return res.json();
}

export async function adminSetUserPin(username: string, pin: string, adminToken?: string) {
  const res = await fetch(`${getApiUrl()}/api/admin/users/${username}/pin`, {
    method: 'PUT',
    headers: getHeaders(adminToken),
    credentials: 'same-origin',
    body: JSON.stringify({ pin })
  });
  if (!res.ok) throw new Error(await readError(res, 'PIN konnte nicht gesetzt werden.'));
  return res.json();
}

export async function fetchCategories() {
  const url = `${getApiUrl()}/api/categories`;
  const cached = calendarCategoriesCache.get(url);
  if (cached?.value !== undefined && Date.now() - cached.savedAt < CALENDAR_CATEGORIES_CACHE_MS) return cached.value;
  if (cached?.pending) return cached.pending;
  const entry = cached ?? { savedAt: 0 };
  const pending = (async () => {
    const res = await fetch(url, { headers: getHeaders(), credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(error.error || 'Kategorien konnten nicht geladen werden.');
    }
    return res.json();
  })();
  entry.pending = pending;
  calendarCategoriesCache.set(url, entry);
  try {
    const value = await pending;
    if (entry.pending === pending) {
      entry.value = value;
      entry.savedAt = Date.now();
      delete entry.pending;
    }
    while (calendarCategoriesCache.size > 8) calendarCategoriesCache.delete(calendarCategoriesCache.keys().next().value!);
    return value;
  } catch (error) {
    if (entry.pending === pending) calendarCategoriesCache.delete(url);
    throw error;
  }
}

export function invalidateCalendarCategoriesCache(): void {
  calendarCategoriesCache.delete(`${getApiUrl()}/api/categories`);
}

export function clearCalendarDataCaches(): void {
  calendarCategoriesCache.clear();
  calendarEventsCache.clear();
  coursesCache.clear();
  if (typeof window === 'undefined') return;
  try {
    const prefix = CALENDAR_EVENTS_STORAGE_PREFIX;
    for (let index = window.sessionStorage.length - 1; index >= 0; index -= 1) {
      const key = window.sessionStorage.key(index);
      if (key?.startsWith(prefix)) window.sessionStorage.removeItem(key);
    }
  } catch {
    // Storage unavailable.
  }
}

export async function createPrivateCategory(name: string, color: string) {
  const res = await fetch(`${getApiUrl()}/api/private-categories`, {
    method: 'POST', headers: getHeaders(), body: JSON.stringify({ name, color })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Kategorie konnte nicht erstellt werden.');
  invalidateCalendarCategoriesCache();
  return data;
}

export async function updatePrivateCategoryColor(id: string, color: string) {
  const res = await fetch(`${getApiUrl()}/api/private-categories/${encodeURIComponent(id)}`, {
    method: 'PUT', headers: getHeaders(), body: JSON.stringify({ color })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Farbe konnte nicht gespeichert werden.');
  invalidateCalendarCategoriesCache();
  return data;
}

export async function deletePrivateCategory(id: string) {
  const res = await fetch(`${getApiUrl()}/api/private-categories/${encodeURIComponent(id)}`, {
    method: 'DELETE', headers: getHeaders()
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Kategorie konnte nicht gelöscht werden.');
  invalidateCalendarCategoriesCache();
  return data;
}

export async function saveCategory(category: { id?: string; name: string; color: string; sort_order?: number; locked?: boolean }, adminToken?: string) {
  if (category.id) {
    const res = await fetch(`${getApiUrl()}/api/categories/${category.id}`, {
      method: 'PUT',
      headers: getHeaders(adminToken),
      credentials: adminToken ? 'same-origin' : undefined,
      body: JSON.stringify(category),
    });
    if (!res.ok) throw new Error(await readError(res, 'Kategorie konnte nicht gespeichert werden.'));
    invalidateCalendarCategoriesCache();
    return res.json();
  }
  const res = await fetch(`${getApiUrl()}/api/categories`, {
    method: 'POST',
    headers: getHeaders(adminToken),
    credentials: adminToken ? 'same-origin' : undefined,
    body: JSON.stringify(category),
  });
  if (!res.ok) throw new Error(await readError(res, 'Kategorie konnte nicht gespeichert werden.'));
  invalidateCalendarCategoriesCache();
  return res.json();
}

export async function deleteCategory(id: string, adminToken?: string) {
  const res = await fetch(`${getApiUrl()}/api/categories/${id}`, {
    method: 'DELETE',
    headers: getHeaders(adminToken),
    credentials: adminToken ? 'same-origin' : undefined,
  });
  if (!res.ok) throw new Error(await readError(res, 'Kategorie konnte nicht gelöscht werden.'));
  invalidateCalendarCategoriesCache();
  return res.json();
}

export async function reorderCategories(categoryIds: string[], adminToken?: string) {
  const res = await fetch(`${getApiUrl()}/api/categories/reorder`, {
    method: 'PUT',
    headers: getHeaders(adminToken),
    credentials: adminToken ? 'same-origin' : undefined,
    body: JSON.stringify({ categoryIds }),
  });
  if (!res.ok) throw new Error(await readError(res, 'Kategorie-Reihenfolge konnte nicht gespeichert werden.'));
  invalidateCalendarCategoriesCache();
  return res.json();
}


export async function setEventCompleted(id: string, completed: boolean): Promise<{ id: string; completed: boolean }> {
  const res = await fetch(`${getApiUrl()}/api/events/${encodeURIComponent(id)}/completion`, {
    method: 'PUT', headers: getHeaders(), body: JSON.stringify({ completed }),
  });
  if (!res.ok) throw new Error((await res.json()).error || 'Erledigt-Status konnte nicht gespeichert werden.');
  const result = await res.json();
  invalidateCalendarEventsCache();
  return result;
}
