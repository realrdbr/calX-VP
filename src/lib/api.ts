import { normalizeUsernameRoute } from '../../server/usernameRoute';

const calendarEventsCache = new Map<string, { value?: unknown; savedAt: number; pending?: Promise<unknown> }>();
const CALENDAR_EVENTS_CACHE_MS = 20_000;

export function getApiUrl(pathname = typeof window === 'undefined' ? '/' : window.location.pathname): string {
  const calendarRoute = normalizeUsernameRoute(pathname, 'calendar');
  if (calendarRoute) return calendarRoute.prefix;
  const vpRoute = normalizeUsernameRoute(pathname, 'vp');
  if (vpRoute) return `/${encodeURIComponent(vpRoute.username)}/calendar`;
  const accountRoute = /^\/([^/]+)\/(?:settings|admin)(?:\/|$)/.exec(pathname);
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
  const res = await fetch(`${getApiUrl()}/api/session`, { headers: getHeaders(), credentials: 'same-origin' });
  if (!res.ok) return null;
  return res.json();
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
  await fetch(`${getApiUrl()}/api/logout`, { method: 'POST', headers: getHeaders(), credentials: 'same-origin' });
}

export async function acknowledgeInfo() {
  const res = await fetch(`${getApiUrl()}/api/info/acknowledge`, { method: 'POST', headers: getHeaders(), credentials: 'same-origin' });
  if (!res.ok) throw new Error(await readError(res, 'Info-Bestätigung konnte nicht gespeichert werden.'));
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
  return res.json() as Promise<{ user: { username: string }; sessionToken?: string }>;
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

export async function fetchEvents() {
  const url = `${getApiUrl()}/api/events`;
  const cached = calendarEventsCache.get(url);
  if (cached?.value !== undefined && Date.now() - cached.savedAt < CALENDAR_EVENTS_CACHE_MS) return cached.value;
  if (cached?.pending) return cached.pending;
  const entry = cached ?? { savedAt: 0 };
  const pending = (async () => {
    const res = await fetch(url, { headers: getHeaders() });
    if (!res.ok) throw new Error((await res.json()).error || 'Termine konnten nicht geladen werden.');
    return res.json();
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
  calendarEventsCache.delete(`${getApiUrl()}/api/events`);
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

export async function submitFeedback(username: string, text: string) {
  const res = await fetch(`${getApiUrl()}/api/feedback`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({ username, text }),
  });
  if (!res.ok) throw new Error('Failed to submit feedback');
  return res.json();
}

export async function fetchCourses() {
  const res = await fetch(`${getApiUrl()}/api/courses`, { headers: getHeaders() });
  return res.json();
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
    return res.json();
  }
  const res = await fetch(`${getApiUrl()}/api/courses`, {
    method: 'POST',
    headers: getHeaders(adminToken),
    credentials: adminToken ? 'same-origin' : undefined,
    body: JSON.stringify(courseData),
  });
  if (!res.ok) throw new Error(await readError(res, 'Kurs konnte nicht gespeichert werden.'));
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
  return res.json();
}

export async function deleteCourse(id: string, adminToken?: string) {
  const res = await fetch(`${getApiUrl()}/api/courses/${id}`, {
    method: 'DELETE',
    headers: getHeaders(adminToken),
    credentials: adminToken ? 'same-origin' : undefined,
  });
  if (!res.ok) throw new Error(await readError(res, 'Kurs konnte nicht gelöscht werden.'));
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
  return res.json();
}

export async function fetchAdmins() {
  const res = await fetch(`${getApiUrl()}/api/admins`, { headers: getHeaders() });
  return res.json();
}

export async function addAdmin(username: string) {
  const res = await fetch(`${getApiUrl()}/api/admins`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({ username }),
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error || 'Fehler beim Hinzufügen des Admins');
  }
  return res.json();
}

export async function removeAdmin(username: string) {
  const res = await fetch(`${getApiUrl()}/api/admins/${username}`, {
    method: 'DELETE',
    headers: getHeaders(),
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

export async function adminAddUser(username: string, pin?: string, adminToken?: string, vpOnly = false, className?: string) {
  const res = await fetch(`${getApiUrl()}/api/admin/users`, {
    method: 'POST',
    headers: getHeaders(adminToken),
    credentials: 'same-origin',
    body: JSON.stringify({ username, pin, vpOnly, className })
  });
  if (!res.ok) throw new Error(await readError(res, 'Benutzer konnte nicht angelegt werden.'));
  return res.json();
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
  const res = await fetch(`${getApiUrl()}/api/categories`, { headers: getHeaders() });
  return res.json();
}

export async function createPrivateCategory(name: string, color: string) {
  const res = await fetch(`${getApiUrl()}/api/private-categories`, {
    method: 'POST', headers: getHeaders(), body: JSON.stringify({ name, color })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Kategorie konnte nicht erstellt werden.');
  return data;
}

export async function deletePrivateCategory(id: string) {
  const res = await fetch(`${getApiUrl()}/api/private-categories/${encodeURIComponent(id)}`, {
    method: 'DELETE', headers: getHeaders()
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Kategorie konnte nicht gelöscht werden.');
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
    return res.json();
  }
  const res = await fetch(`${getApiUrl()}/api/categories`, {
    method: 'POST',
    headers: getHeaders(adminToken),
    credentials: adminToken ? 'same-origin' : undefined,
    body: JSON.stringify(category),
  });
  if (!res.ok) throw new Error(await readError(res, 'Kategorie konnte nicht gespeichert werden.'));
  return res.json();
}

export async function deleteCategory(id: string, adminToken?: string) {
  const res = await fetch(`${getApiUrl()}/api/categories/${id}`, {
    method: 'DELETE',
    headers: getHeaders(adminToken),
    credentials: adminToken ? 'same-origin' : undefined,
  });
  if (!res.ok) throw new Error(await readError(res, 'Kategorie konnte nicht gelöscht werden.'));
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
