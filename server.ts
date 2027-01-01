import { configureProxyTrust } from './server/proxyTrust';
import { renderLegalText } from './server/legalText';
import { permitsPinSetupRequest, requiresPersonalPin } from './server/pinPolicy';
import legalDefaults from './public/legal-defaults.json';
import privacySections from './public/privacy.json';
import { setVisibleEventCompletion } from "./server/eventCompletion";
import { generateNtfyPassword } from './server/ntfyPassword';
import { isAccountReactPageRoute, isSharedVpBootstrapRoute, isVpReactPageRequest, isVpReactPageRoute, normalizeNtfyRoute, normalizeUsernameRoute, prefixRootRelativeUrls } from './server/usernameRoute';
import { attachLocalProxyUpgrades, createLocalServiceProxy } from './server/localServiceProxy';
import { registerNotesPadNonOwnerSocket } from './server/notesPadConnections';
import { registerNotesRoutes, cleanupNotesForDeletedUser, notesGuestTokenFromCookieHeader, notesGuestTokenHash } from './server/notesRoutes';
import { registerConverterRuntimeRoutes } from './server/converterRuntime';
import { initNotesSchema, notesGetByPadId, notesGetGuestByTokenHash, notesGetGuestSessionContext, notesGetSessionIdsForUser } from './server/notesStore';
import { getEtherpadReadOnlyPadId, injectEtherpadSessionCookie, transformEtherpadPadHtml } from './server/etherpad';
import { CALENDAR_SESSION_COOKIE, VP_SESSION_COOKIE, clearCookieFor, sessionTokensFromCookieHeader } from './server/sessionCookies';
import {
  adminModeCookie,
  adminModeTokenFromCookie,
  clearAdminModeCookie,
  clearAdminPlanPresetCookie,
  createAdminModeToken,
  verifyAdminModeToken,
} from './server/adminMode';
import express from 'express';
import { uploadDownloads } from './server/uploadDownloads';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { spawn } from 'node:child_process';
import { createServer as createViteServer } from 'vite';
import { v4 as uuidv4 } from 'uuid';
import {
  initDatabase,
  isDbConnected,
  dbGetUser,
  dbAcknowledgeInfo,
  dbSetInfoAcknowledged,
  dbSetVpOnlyInfoAcknowledged,
  dbGetUsers,
  dbGetVpSubjectKeys,
  dbGetVpSubjectColors,
  dbSaveUser,
  dbSetRequiredPin,
  dbAdminSetUserPin,
  dbPromoteVpOnlyUser,
  dbSetVpOnlyAccountActive,
  dbResetVpOnlyPin,
  dbResetUserPin,
  dbCreateVpOnlyUser,
  dbDeleteUser,
  dbSetUserFeatureOverrides,
  dbGetEvents,
  dbGetCompletedEventIds,
  dbGetPrivateCalendar,
  dbCreatePrivateCategory,
  dbUpdatePrivateCategoryColor,
  dbDeletePrivateCategory,
  dbCreatePrivateEvent,
  dbUpdatePrivateEvent,
  dbDeletePrivateEvent,
  dbCleanupExpiredEvents,
  dbCreateEvent,
  dbUpdateEvent,
  dbDeleteEvent,
  dbRecordCalendarLoginAttempt,
  dbGetCalendarIpLoginLockRemaining,
  dbCleanupExpiredLoginAttempts,
  dbGetEventById,
  dbGetCourses,
  dbGetUserCourseIds,
  dbSaveVpOnlyCourses,
  dbSaveCourse,
  dbDeleteCourse,
  dbReorderCourses,
  dbResetCoursesToDefaults,
  dbGetCategories,
  dbSaveCategory,
  dbDeleteCategory,
  dbReorderCategories,
  verifyPin,
  generateSessionToken,
  verifySessionToken,
  getSessionUsername,
  getVpOnlySessionUsername,
  deleteSessionToken,
  deleteUserSessions,
  dbGetAdmins,
  dbIsAdmin,
  dbAddAdmin,
  dbRemoveAdmin
} from './server/db';
import {
  get_free_rooms_cached,
  get_free_rooms_for_date,
  get_free_rooms_from_cache,
  get_room_plan_for_page,
  get_week_plans_for_page,
  warm_free_room_caches_from_disk,
} from './server/vp/data';
import { buildFreeRoomDetails, findClassLessonRoomsInPlan, roomCategorySetsFromEnv } from './server/vp/roomCategories';
import { responseCompression } from './server/responseCompression';
import { buildHtmlUiAttributes, readUiPreferencesFromCookieHeader, uiPreferencesAllowedForPath } from './src/lib/uiPreferences';
import { precompressedStatic } from './server/precompressedStatic';
import { lessonMatchesCourseIds, lessonMatchesSubjectKeys } from './server/vp/subjectFilter';
import { monday } from './server/vp/date';
import {
  allFeaturesEnabled,
  defaultUserFeatures,
  featureOverridesFromResolved,
  parseUserFeaturePatch,
  resolveUserFeatures,
  type UserFeatureKey,
} from './server/userFeatures';

function sanitizeUser(user: any) {
  if (!user) return null;
  const { pin, ...rest } = user;
  return {
    ...rest,
    hasPin: !!pin
  };
}

function validCalendarDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function requestCookieValue(header: string | undefined, name: string): string {
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    const raw = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return '';
}

function eventRetentionCutoff(): string {
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - 18);
  return cutoff.toISOString().slice(0, 10);
}

function safeEventUpdate(body: any) {
  const allowed = ['title', 'date', 'endDate', 'startTime', 'endTime', 'courseId', 'type', 'description', 'attachments'];
  return Object.fromEntries(allowed.filter(key => body[key] !== undefined).map(key => [key, body[key]]));
}

function isOptionalCalendarDate(value: unknown): value is string | null | '' {
  return value === null || value === '' || validCalendarDate(value);
}

function normalizeCourseId(value: unknown): string {
  const id = String(value ?? '').trim();
  return id === 'Chor' || id === 'Cho' ? 'CHO' : id;
}

function canUseEventCourse(user: { courses?: unknown } | null | undefined, courseId: unknown): boolean {
  const id = normalizeCourseId(courseId);
  if (!id || id === 'ALLGEMEIN') return true;
  if (!Array.isArray(user?.courses)) return false;
  return user.courses.some(course => normalizeCourseId(course) === id);
}

function sanitizeAttachmentFilename(value: string): string {
  const base = value.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 180);
  return cleaned || 'file';
}

function sanitizeAttachmentMimeType(value: unknown): string {
  if (typeof value !== 'string') return 'application/octet-stream';
  const normalized = value.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/.test(normalized)
    ? normalized
    : 'application/octet-stream';
}

const PRIVATE_ATTACHMENT_MIME_TYPES = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf',
  'text/plain', 'text/csv', 'application/zip', 'application/msword',
  'application/vnd.ms-excel', 'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

const adminElevations = new Map<string, { tokenHash: string; expiresAt: number }>();
const adminPasswordAttempts = new Map<string, { count: number; lockUntil: number; lastFailedAt: number }>();
const ADMIN_ELEVATION_MS = 15 * 60 * 1000;
const ADMIN_PASSWORD_WINDOW_MS = 15 * 60 * 1000;
const ADMIN_PASSWORD_LOCK_MS = 30 * 60 * 1000;
const ADMIN_PASSWORD_MAX_FAILURES = 5;
type CalendarRequest = express.Request & { calendarPathUsername?: string };

function matchNotesPadRoute(requestUrl: string): { username: string; prefix: string; targetPath: string } | null {
  const queryIndex = requestUrl.indexOf('?');
  const pathname = queryIndex < 0 ? requestUrl : requestUrl.slice(0, queryIndex);
  const query = queryIndex < 0 ? '' : requestUrl.slice(queryIndex);
  const match = /^\/([^/]+)\/notes\/pad(?=\/|$)/.exec(pathname);
  if (!match) return null;
  let username: string;
  try {
    username = decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]{2,63}$/u.test(username)) return null;
  const prefix = pathname.slice(0, match[0].length);
  const remainder = pathname.slice(match[0].length);
  return { username, prefix, targetPath: `${remainder || '/'}${query}` };
}

function notesPadIdFromTargetPath(targetPath: string): string | null {
  const pathOnly = targetPath.split('?', 1)[0] || '';
  const match = /^\/p\/([^/]+)(?:\/timeslider)?\/?$/.exec(pathOnly);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
}

function adminSecretHash(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function verifyAdminPanelPassword(candidate: unknown): { ok: boolean; error?: string } {
  const configured = process.env.ADMIN_PANEL_PASSWORD || '';
  if (configured.length < 12) return { ok: false, error: 'ADMIN_PANEL_PASSWORD ist nicht sicher konfiguriert.' };
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > 256) return { ok: false };
  return {
    ok: crypto.timingSafeEqual(Buffer.from(adminSecretHash(candidate), 'hex'), Buffer.from(adminSecretHash(configured), 'hex'))
  };
}

function stableJson(value: Record<string, unknown>): string {
  const sorted = Object.keys(value).sort().reduce<Record<string, unknown>>((acc, key) => {
    acc[key] = value[key];
    return acc;
  }, {});
  return JSON.stringify(sorted);
}

async function callNtfyProvisioner(operation: 'ensure' | 'delete', payload: Record<string, unknown>) {
  const baseUrl = (process.env.NTFY_PROVISIONER_URL || '').replace(/\/$/, '');
  const secret = process.env.NTFY_PROVISIONER_SECRET || process.env.APP_ENCRYPTION_KEY || '';
  if (!baseUrl || !secret) throw new Error('ntfy-Provisionierung ist nicht konfiguriert.');
  const body = stableJson({ ...payload, timestamp: Math.floor(Date.now() / 1000) });
  const signature = crypto.createHmac('sha256', secret).update(body).digest('hex');
  const response = await fetch(`${baseUrl}/${operation}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Provisioner-Signature': signature },
    body,
  });
  if (!response.ok) throw new Error(`ntfy-Provisionierung wurde abgelehnt (${response.status}).`);
}

async function provisionNtfyReader(topic: string, username: string, password: string) {
  await callNtfyProvisioner('ensure', { password, topic, username });
}

async function deleteNtfyReader(username: string) {
  await callNtfyProvisioner('delete', { username });
}

let backgroundRemoverPromise: Promise<any> | null = null;

function createRateLimiter(windowMs: number, max: number, keyFn: (req: express.Request) => string) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }, Math.min(windowMs, 60000));
  timer.unref();
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const key = keyFn(req);
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (entry.count >= max) {
      res.status(429).set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      return res.json({ error: 'Zu viele Anfragen. Bitte später erneut versuchen.' });
    }
    entry.count += 1;
    next();
  };
}

async function startServer() {
  // ONNX Runtime (bgcut) liest diese Variable beim Erstellen der Laufzeit.
  // Telemetrie ist hier nicht gewuenscht und wuerde ohne CA-Bundle nur warnen.
  if (!process.env.ORT_DISABLE_TELEMETRY) process.env.ORT_DISABLE_TELEMETRY = '1';
  process.on('unhandledRejection', (reason) => {
    console.error('[Server] Unbehandelte Promise-Ablehnung:', reason);
  });
  const app = express();
  await configureProxyTrust(app);
  app.disable('x-powered-by');
  const runningInDocker = fs.existsSync('/.dockerenv');
  const vpEnabled = process.env.VP_APP_ENABLED !== 'false';
  const calendarEnabled = process.env.CALENDAR_APP_ENABLED !== 'false';
  const baseFeatureEnabled = vpEnabled || calendarEnabled;
  const notifyEnabled = baseFeatureEnabled && process.env.NOTIFY_APP_ENABLED !== 'false';
  const notesEnabled = baseFeatureEnabled && process.env.NOTES_APP_ENABLED !== 'false';
  const converterEnabled = baseFeatureEnabled && process.env.CONVERTER_APP_ENABLED !== 'false';
  const backgroundEnabled = baseFeatureEnabled && process.env.BACKGROUND_APP_ENABLED !== 'false';
  const publicPort = (process.env.CALLE_PORT || '3000').trim();
  const vpProxy = createLocalServiceProxy(
    `http://${runningInDocker ? 'vp' : '127.0.0.1'}:${runningInDocker ? publicPort : '8000'}`,
    (requestUrl, method) => {
      const route = normalizeUsernameRoute(requestUrl, 'vp');
      if (!route) return null;
      if (isVpReactPageRequest(method ?? '', requestUrl)) return null;
      return requestUrl;
    },
  );
  const vpBootstrapProxy = createLocalServiceProxy(
    `http://${runningInDocker ? 'vp' : '127.0.0.1'}:${runningInDocker ? publicPort : '8000'}`,
    (requestUrl, method) => {
      if (calendarEnabled || !vpEnabled || (method !== 'GET' && method !== 'HEAD')) return null;
      const pathname = requestUrl.split('?', 1)[0]!;
      return ['/api/check', '/api/login-lock', '/api/session'].includes(pathname) ? requestUrl : null;
    },
  );
  const etherpadBase = (process.env.ETHERPAD_INTERNAL_URL || (runningInDocker ? 'http://etherpad:9001' : 'http://127.0.0.1:9001')).trim().replace(/\/+$/, '');
  const etherpadProxy = createLocalServiceProxy(
    etherpadBase,
    (requestUrl) => {
      if (!notesEnabled) return null;
      const route = matchNotesPadRoute(requestUrl);
      return route ? route.targetPath : null;
    },
    (request, targetPath, contentType, body) => {
      if (!/text\/html/i.test(contentType)) return null;
      const pathOnly = targetPath.split('?', 1)[0]!;
      if (!/^\/p\/[^/]+\/?$/.test(pathOnly) && !/^\/p\/[^/]+\/timeslider\/?$/.test(pathOnly)) return null;
      const query = new URLSearchParams(targetPath.includes('?') ? targetPath.slice(targetPath.indexOf('?') + 1) : '');
      const theme = query.get('calleTheme') === 'dark' ? 'dark' : 'light';
      const accent = query.get('calleAccent') || '';
      const readOnly = (request as any).calleNotesReadOnly === true;
      return Buffer.from(transformEtherpadPadHtml(body.toString('utf8'), { theme, accent, readOnly }));
    },
  );
  const ntfyProxy = createLocalServiceProxy(
    process.env.NTFY_PROXY_URL || 'http://127.0.0.1:8090',
    normalizeNtfyRoute,
    (request, targetPath, contentType, body) => {
      const match = /^\/([^/]+)\/ntfy(?=\/|$)/.exec(request.url.split('?', 1)[0]!);
      if (!match) return null;
      let username: string;
      try { username = decodeURIComponent(match[1]!); } catch { return null; }
      const prefix = `/${encodeURIComponent(username)}/ntfy`;
      const source = body.toString('utf8');
      // ntfy serves the same SPA shell for both its root and topic URLs. The
      // topic route is what "Website öffnen" uses, so rewrite every HTML
      // shell response or its config.js/assets escape the username prefix.
      if (/text\/html/i.test(contentType)) {
        return Buffer.from(prefixRootRelativeUrls(source, prefix));
      }
      if (/javascript/i.test(contentType) && targetPath.split('?', 1)[0] === '/config.js') {
        const baseUrl = `${request.protocol}://${request.get('host')}${prefix}`;
        return Buffer.from(source
          .replace(/("base_url"\s*:\s*)"[^"]*"/, `$1${JSON.stringify(baseUrl)}`)
          .replace(/("app_root"\s*:\s*)"\/"/, `$1"${prefix}/"`));
      }
      if (/javascript/i.test(contentType) && targetPath.startsWith('/static/media/index-')) {
        let rewritten = source
          .replaceAll('`/static/', `\`${prefix}/static/`)
          .replaceAll('"/static/', `"${prefix}/static/`)
          .replaceAll("'/static/", `'${prefix}/static/`)
          .replace('login:`/login`', `login:\`${prefix}/login\``)
          .replace('signup:`/signup`', `signup:\`${prefix}/signup\``)
          .replace('account:`/account`', `account:\`${prefix}/account\``)
          .replace('settings:`/settings`', `settings:\`${prefix}/settings\``)
          .replace('passwordResetRequest:`/reset-password`', `passwordResetRequest:\`${prefix}/reset-password\``)
          .replace('subscription:`/:topic`', `subscription:\`${prefix}/:topic\``)
          .replace('subscriptionExternal:`/:baseUrl/:topic`', `subscriptionExternal:\`${prefix}/:baseUrl/:topic\``)
          .replace('passwordReset:`/account/password/reset/:token`', `passwordReset:\`${prefix}/account/password/reset/:token\``)
          .replace('emailVerify:`/account/email/verify/:token`', `emailVerify:\`${prefix}/account/email/verify/:token\``)
          .replace('e.baseUrl===tE.base_url?`/${e.topic}`', `e.baseUrl===tE.base_url?\`${prefix}/\${e.topic}\``)
          .replace('`/sw.js`', `\`${prefix}/sw.js\``)
          .replace('scope:`/`', `scope:\`${prefix}/\``);
        return Buffer.from(rewritten);
      }
      if (/javascript/i.test(contentType) && targetPath === '/sw.js') {
        return Buffer.from(source
          .replace('importScripts(`/config.js`)', `importScripts(\`${prefix}/config.js\`)`)
          .replace('xe(`/app.html`)', `xe(\`${prefix}/app.html\`)`));
      }
      return null;
    },
  );
  app.use((req, res, next) => {
    const scriptNonce = crypto.randomBytes(16).toString('base64');
    res.locals.scriptNonce = scriptNonce;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      res.setHeader('Content-Security-Policy', `default-src 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; script-src 'self' 'nonce-${scriptNonce}' 'wasm-unsafe-eval'; worker-src 'self'`);
    }
    next();
  });
  app.use(responseCompression());
  const resolveNotesPadSession = async (cookieHeader: string | undefined, routeUsername: string): Promise<
    | { kind: 'user'; username: string; vpOnly: boolean }
    | { kind: 'guest'; sessionId: string }
    | null
  > => {
    for (const token of sessionTokensFromCookieHeader(cookieHeader)) {
      const calendarUser = await getSessionUsername(token);
      if (calendarUser && calendarUser.toLowerCase() === routeUsername.toLowerCase()) {
        return { kind: 'user', username: calendarUser, vpOnly: false };
      }
      const vpOnlyUser = await getVpOnlySessionUsername(token);
      if (vpOnlyUser && vpOnlyUser.toLowerCase() === routeUsername.toLowerCase()) {
        return { kind: 'user', username: vpOnlyUser, vpOnly: true };
      }
    }
    const guestToken = notesGuestTokenFromCookieHeader(cookieHeader);
    if (guestToken) {
      const context = await notesGetGuestSessionContext(notesGuestTokenHash(guestToken));
      if (context?.guest.etherpadSessionId && context.note.owner.toLowerCase() === routeUsername.toLowerCase()) {
        return { kind: 'guest', sessionId: context.guest.etherpadSessionId };
      }
    }
    return null;
  };
  const resolveNotesPadSessionIds = async (
    session: { kind: 'user'; username: string; vpOnly: boolean } | { kind: 'guest'; sessionId: string },
  ): Promise<string[] | null> => {
    if (session.kind === 'guest') return [session.sessionId];
    const user = await dbGetUser(session.username);
    const isVpOnly = session.vpOnly || user?.status === 'VP_ONLY' || user?.vpOnly === true;
    if (!user || user.status === 'BLOCKED' || user.status === 'READ_ONLY' || (!isVpOnly && requiresPersonalPin(user))) {
      return null;
    }
    const features = user.features ?? resolveUserFeatures(null, { vpOnly: isVpOnly });
    if (!features.notes) return null;
    return notesGetSessionIdsForUser(session.username);
  };
  if (notesEnabled) {
    // Embedded Etherpad documents use their own scripts and styles, so CALLE's
    // strict page CSP must not apply to the proxied pad responses. The pad is
    // only framed by the same origin.
    app.use(async (req, res, next) => {
      const route = matchNotesPadRoute(req.url);
      if (!route) return next();
      res.removeHeader('Content-Security-Policy');
      res.removeHeader('X-Frame-Options');
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.setHeader('Cache-Control', 'no-store');
      try {
        const access = await resolveNotesPadSession(req.headers.cookie, route.username);
        if (!access) {
          return res.status(401).type('text/plain').send('Anmeldung erforderlich.');
        }
        const sessionIds = await resolveNotesPadSessionIds(access);
        if (!sessionIds || sessionIds.length === 0) {
          return res.status(403).type('text/plain').send('Kein Zugriff auf Notizen.');
        }
        const pathOnly = route.targetPath.split('?', 1)[0] || '';
        const queryIndex = route.targetPath.indexOf('?');
        const rawQuery = queryIndex >= 0 ? route.targetPath.slice(queryIndex + 1) : '';
        const isSocketIoRequest = pathOnly === '/socket.io' || pathOnly === '/socket.io/' || pathOnly.startsWith('/socket.io/');
        let padId = notesPadIdFromTargetPath(route.targetPath);
        if (!padId && isSocketIoRequest) padId = (new URLSearchParams(rawQuery).get('padId') || '').trim() || null;
        const note = padId ? await notesGetByPadId(padId) : null;
        if (access.kind === 'guest' && note) {
          const owner = await dbGetUser(note.owner);
          const ownerFeatures = owner?.features ?? resolveUserFeatures(null, { vpOnly: Boolean(owner && (owner.vpOnly === true || owner.status === 'VP_ONLY')) });
          if (!owner || owner.status === 'BLOCKED' || !ownerFeatures.notes) {
            return res.status(403).type('text/plain').send('Kein Zugriff auf Notizen.');
          }
        }
        const isReadOnlyPad = Boolean(padId && padId.startsWith('r.'));
        const isOwner = access.kind === 'user' && Boolean(note && note.owner.toLowerCase() === access.username.toLowerCase());
        const lockedForUser = Boolean(note?.editLocked) && !isOwner;
        if (isSocketIoRequest && padId && !isReadOnlyPad && lockedForUser) {
          return res.status(403).type('text/plain').send('Bearbeitung gesperrt.');
        }
        if (lockedForUser && padId && !isReadOnlyPad && /^\/p\/[^/]+(?:\/timeslider)?\/?$/.test(pathOnly)
          && (req.method === 'GET' || req.method === 'HEAD')) {
          try {
            const readOnlyId = await getEtherpadReadOnlyPadId(padId);
            const query = queryIndex >= 0 ? route.targetPath.slice(queryIndex) : '';
            const suffix = /\/timeslider\/?$/.test(pathOnly) ? '/timeslider' : '';
            return res.redirect(302, `${route.prefix}/p/${encodeURIComponent(readOnlyId)}${suffix}${query}`);
          } catch (error) {
            console.warn('[NotesProxy] Lese-ID nicht verfügbar, nutze Lese-Ansicht:', (error as Error).message);
          }
        }
        (req as any).calleNotesReadOnly = isReadOnlyPad || lockedForUser;
        req.headers.cookie = injectEtherpadSessionCookie(req.headers.cookie, sessionIds);
        req.headers['x-proxy-path'] = route.prefix;
        next();
      } catch (error) {
        console.error('[NotesProxy]', error);
        res.status(502).type('text/plain').send('Notizen sind gerade nicht erreichbar.');
      }
    });
    app.use(etherpadProxy.middleware);
  }
  if (vpEnabled || notifyEnabled) app.use(vpProxy.middleware);
  app.use(vpBootstrapProxy.middleware);
  if (notifyEnabled) app.use(ntfyProxy.middleware);
  app.use((req, res, next) => {
    if (!vpEnabled && !notifyEnabled && normalizeUsernameRoute(req.url, 'vp')) {
      return res.status(404).type('text/plain').send('Nicht gefunden');
    }
    if (!calendarEnabled) {
      const pathname = req.path;
      const accountPage = isAccountReactPageRoute(req.url);
      const vpRoute = normalizeUsernameRoute(req.url, 'vp');
      if (pathname === '/icons' || pathname.startsWith('/icons/')) return next();
      if (((vpEnabled || notifyEnabled) && vpRoute) || (notifyEnabled && normalizeNtfyRoute(req.url))) return next();
      if (baseFeatureEnabled && (pathname.startsWith('/assets/')
        || (process.env.NODE_ENV !== 'production' && (
          pathname === '/@vite/client'
          || pathname === '/@react-refresh'
          || pathname.startsWith('/src/')
          || pathname.startsWith('/node_modules/.vite/')
        )))) return next();
      if ((vpEnabled || notifyEnabled) && isSharedVpBootstrapRoute(req.method, pathname)) return next();
      // Extras and account settings stay reachable when the calendar is off,
      // as long as at least one main feature keeps the account shell alive.
      if (accountPage && notesEnabled
        && (pathname === '/notes' || pathname.startsWith('/notes/') || /^\/[^/]+\/notes(?:\/|$)/.test(pathname))) return next();
      if (accountPage && converterEnabled && /^\/[^/]+\/converter\/?$/.test(pathname)) return next();
      if (accountPage && backgroundEnabled && /^\/[^/]+\/(background|background-remover|hintergrund)(?:\/.*)?$/.test(pathname)) return next();
      if (accountPage && baseFeatureEnabled && /^\/[^/]+\/settings\/?$/.test(pathname)) return next();
      if (accountPage && baseFeatureEnabled && /^\/[^/]+\/?$/.test(pathname)) return next();
      if (notesEnabled && (pathname === '/api/notes' || pathname.startsWith('/api/notes/') || pathname === '/api/vp-only/courses')) return next();
      if (converterEnabled && (pathname === '/api/converter' || pathname.startsWith('/api/converter/'))) return next();
      if (backgroundEnabled && (pathname === '/api/background' || pathname.startsWith('/api/background/'))) return next();
      // The browser resolves converter API calls through the calendar username
      // prefix; the rewrite middleware below maps this to /api/converter.
      if (converterEnabled && /^\/[^/]+\/calendar\/api\/converter(?:\/|$)/.test(pathname)) return next();
      if (backgroundEnabled && /^\/[^/]+\/calendar\/api\/background(?:\/|$)/.test(pathname)) return next();
      if (pathname.startsWith('/api/')) {
        return res.status(404).json({ code: 'FEATURE_DISABLED', error: 'Diese Funktion ist deaktiviert.' });
      }
      return res.status(404).type('text/plain').send('Nicht gefunden');
    }
    next();
  });
  app.use('/api', (req, res, next) => {
    if (!notesEnabled && (req.path === '/notes' || req.path.startsWith('/notes/') || req.path === '/vp-only/courses')) {
      return res.status(404).json({ code: 'FEATURE_DISABLED', error: 'Diese Funktion ist deaktiviert.' });
    }
    if (!converterEnabled && (req.path === '/converter' || req.path.startsWith('/converter/'))) {
      return res.status(404).json({ code: 'FEATURE_DISABLED', error: 'Diese Funktion ist deaktiviert.' });
    }
    if (!backgroundEnabled && (req.path === '/background' || req.path.startsWith('/background/') || req.path === '/background-remover' || req.path.startsWith('/background-remover/'))) {
      return res.status(404).json({ code: 'FEATURE_DISABLED', error: 'Diese Funktion ist deaktiviert.' });
    }
    next();
  });
  app.use((req, _res, next) => {
    const route = normalizeUsernameRoute(req.url, 'calendar');
    if (route) {
      (req as CalendarRequest).calendarPathUsername = route.username;
      req.url = route.rewrittenUrl;
    }
    next();
  });
  const PORT = Number.parseInt(process.env.CALLE_PORT || '3000', 10);
  const requestedHost = process.env.BIND_HOST || process.env.HOST || '127.0.0.1';
  const HOST = runningInDocker && (requestedHost === '127.0.0.1' || requestedHost === 'localhost')
    ? '0.0.0.0'
    : requestedHost;

  // Initialize DB or in-memory fallback
  await initDatabase();
  await initNotesSchema();
  await dbCleanupExpiredEvents();
  await dbCleanupExpiredLoginAttempts();
  setInterval(() => { void dbCleanupExpiredLoginAttempts().catch(error => console.error('[Cleanup] Anmeldeprotokolle:', error)); }, 3600000).unref();
  const scheduleCalendarCleanup = () => {
    const now = new Date();
    const next = new Date(now);
    next.setHours(24, 0, 5, 0);
    setTimeout(async () => {
      try { await dbCleanupExpiredEvents(); } catch (error) { console.error('[Cleanup] Kalender:', error); }
      scheduleCalendarCleanup();
    }, next.getTime() - now.getTime());
  };
  scheduleCalendarCleanup();

  const uploadsDir = path.join(process.cwd(), 'uploads');
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }

  const largeJsonBody = express.json({ limit: '16mb' });
  app.use('/api/upload', largeJsonBody);
  app.use('/api/background/remove', largeJsonBody);
  app.use('/api/events', largeJsonBody);
  app.use(express.json({ limit: '512kb' }));
  app.use(express.urlencoded({ limit: '256kb', extended: true }));
  app.use('/uploads', uploadDownloads(uploadsDir));
  app.use('/icons', express.static(path.join(process.cwd(), 'icons')));

  app.get('/api/legal', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ controller: process.env.PRIVACY_CONTROLLER || legalDefaults.PRIVACY_CONTROLLER, address: process.env.PRIVACY_ADDRESS || legalDefaults.PRIVACY_ADDRESS, supportMail: process.env.SUPPORT_MAIL || 'support@calle.de', sections: privacySections.map(([title, body]) =>
      [title, renderLegalText(body, Object.fromEntries(Object.entries(legalDefaults).map(([key, fallback]) => [key, process.env[key]?.trim() || fallback])))]) });
  });

  // Require active DB connection for all API routes
  app.use('/api', (req, res, next) => {
    if (req.path === '/health') return next();
    if (!isDbConnected()) {
      return res.status(503).json({ error: 'Keine Verbindung zur Datenbank. Zugriff verweigert.' });
    }
    next();
  });
  app.use('/api', (req, res, next) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
    const origin = req.get('Origin');
    if (!origin) return next();
    try {
      const allowed = new Set([process.env.CALENDAR_PUBLIC_URL, process.env.VERTRETUNGSPLAN_PUBLIC_URL]
        .filter(Boolean).map(value => new URL(String(value)).origin));
      const requestHost = req.get('host')?.toLowerCase();
      const parsedOrigin = new URL(origin);
      const sameHostOrigin = ['http:', 'https:'].includes(parsedOrigin.protocol)
        && parsedOrigin.host.toLowerCase() === requestHost;
      if (!allowed.has(parsedOrigin.origin) && !sameHostOrigin) return res.status(403).json({ error: 'Ungültige Herkunft der Anfrage.' });
    } catch { return res.status(403).json({ error: 'Ungültige Herkunft der Anfrage.' }); }
    next();
  });

  // API Routes

  app.get('/api/login-lock', async (req, res) => {
    const ipAddress = req.ip || req.socket.remoteAddress || 'unknown';
    const retryAfter = await dbGetCalendarIpLoginLockRemaining(ipAddress);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ retryAfter });
  });
  
  app.get('/api/check', async (req, res) => {
    const username = (req.query.username as string || '').toLowerCase();
    const routeUsername = (req as CalendarRequest).calendarPathUsername;
    if (routeUsername && username !== routeUsername.toLowerCase()) return res.status(404).json({ error: 'Not Found' });
    if (!username) return res.json({ exists: false });
    const ipAddress = req.ip || req.socket.remoteAddress || 'unknown';
    const ipLockRemaining = await dbGetCalendarIpLoginLockRemaining(ipAddress);
    if (ipLockRemaining > 0) {
      res.setHeader('Retry-After', String(ipLockRemaining));
      return res.status(429).json({ error: 'Zu viele Fehlversuche', retryAfter: ipLockRemaining });
    }
    const user = await dbGetUser(username);
    if (!user) {
      await dbRecordCalendarLoginAttempt(username, ipAddress, false);
      const retryAfter = await dbGetCalendarIpLoginLockRemaining(ipAddress);
      if (retryAfter > 0) {
        res.setHeader('Retry-After', String(retryAfter));
        return res.status(429).json({ error: 'Zu viele Fehlversuche', retryAfter });
      }
      return res.json({ exists: false, available: true, requiresPin: false });
    }
    if (user.status === 'BLOCKED' || user.status === 'VP_ONLY') {
      const blocked = user.status === 'BLOCKED';
      return res.json({
        exists: true,
        available: false,
        requiresPin: user.status === 'VP_ONLY' && Boolean(user.pin),
        blocked,
        status: user.status,
        error: blocked ? 'Dieses Konto wurde gesperrt.' : 'Dieses Konto ist nur für den Vertretungsplan freigeschaltet.',
      });
    }
    return res.json({ exists: true, available: false, requiresPin: !!user.pin, status: user.status || 'ACTIVE' });
  });

  app.post('/api/register', async (req, res) => {
    return res.status(403).json({ error: 'Registrierung zur Zeit deaktiviert.' });
  });

  app.post('/api/login', async (req, res) => {
    const { username, pin, sessionToken } = req.body;
    const uname = (username || '').toLowerCase();
    const routeUsername = (req as CalendarRequest).calendarPathUsername;
    if (routeUsername && uname !== routeUsername.toLowerCase()) return res.status(404).json({ error: 'Not Found' });
    const ipAddress = req.ip || req.socket.remoteAddress || 'unknown';
    const recordLoginAttempt = (successful: boolean) => dbRecordCalendarLoginAttempt(uname, ipAddress, successful);
    const remainingSeconds = await dbGetCalendarIpLoginLockRemaining(ipAddress);
    if (remainingSeconds > 0) {
      res.setHeader('Retry-After', String(remainingSeconds));
      return res.status(429).json({ error: 'Zu viele Fehlversuche', retryAfter: remainingSeconds });
    }

    const user = await dbGetUser(uname);
    if (!user) {
      await recordLoginAttempt(false);
      const updatedLock = await dbGetCalendarIpLoginLockRemaining(ipAddress);
      if (updatedLock > 0) {
        res.setHeader('Retry-After', String(updatedLock));
        return res.status(429).json({ error: 'Zu viele Fehlversuche', retryAfter: updatedLock });
      }
      return res.status(404).json({ error: 'Benutzer nicht gefunden' });
    }

    if (user.status === 'BLOCKED' || user.status === 'VP_ONLY') {
      await recordLoginAttempt(false);
      return res.status(403).json({ error: user.status === 'BLOCKED' ? 'Dein Konto wurde gesperrt.' : 'Dieses Konto ist nur für den Vertretungsplan freigeschaltet.' });
    }

    if (user.pin) {
      if (sessionToken) {
        if (!(await verifySessionToken(uname, sessionToken))) {
          await recordLoginAttempt(false);
          return res.status(401).json({ error: 'Sitzung abgelaufen oder ungültig. Bitte erneut anmelden.' });
        }
      } else {
        if (!verifyPin(pin, user.pin)) {
          await recordLoginAttempt(false);
          const updatedLock = await dbGetCalendarIpLoginLockRemaining(ipAddress);
          if (updatedLock > 0) {
            res.setHeader('Retry-After', String(updatedLock));
            return res.status(429).json({ error: 'Zu viele Fehlversuche', retryAfter: updatedLock });
          }
          return res.status(401).json({ error: 'Falscher PIN' });
        }
        if (typeof user.pin === 'string' && !user.pin.startsWith('scrypt$')) {
          await dbSaveUser(uname, { pin });
        }
      }
    }

    await recordLoginAttempt(true);
    const token = await generateSessionToken(uname);
    res.setHeader('Set-Cookie', sessionCookies(token));
    res.json({ user: sanitizeUser(user) });
  });

  // Authentication middleware
  const requireAuth = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const authHeader = req.headers.authorization;
    let headerToken = '';
    if (authHeader && authHeader.startsWith('Bearer ')) {
      headerToken = authHeader.substring(7).trim();
    } else if (req.headers['x-session-token']) {
      headerToken = String(req.headers['x-session-token']).trim();
    }
    let username: string | null = null;
    let hadCandidate = Boolean(headerToken);
    if (headerToken) {
      username = await getSessionUsername(headerToken);
    } else {
      for (const candidate of cookieTokens(req)) {
        hadCandidate = true;
        const resolved = await getSessionUsername(candidate);
        if (resolved) {
          username = resolved;
          break;
        }
      }
    }

    if (!username) {
      return res.status(401).json({
        error: hadCandidate ? 'Ungültige oder abgelaufene Sitzung. Bitte erneut anmelden.' : 'Nicht authentifiziert (Session-Token fehlt).',
      });
    }
    const routeUsername = (req as CalendarRequest).calendarPathUsername;
    if (routeUsername && username.toLowerCase() !== routeUsername.toLowerCase()) {
      return res.status(404).json({ error: 'Not Found' });
    }

    const user = await dbGetUser(username);
    if (user && (user.status === 'BLOCKED' || user.status === 'VP_ONLY')) {
      return res.status(403).json({ error: user.status === 'BLOCKED' ? 'Dein Konto wurde gesperrt.' : 'Dieses Konto ist nur für den Vertretungsplan freigeschaltet.' });
    }

    if (!user) return res.status(401).json({ error: 'Konto nicht gefunden.' });
    const needsPin = requiresPersonalPin(user);
    const setupAllowed = permitsPinSetupRequest(req.method, req.path, username);
    if (needsPin && !setupAllowed) return res.status(403).json({ code: 'PIN_REQUIRED', error: 'Bitte lege zuerst deine persönliche PIN fest.' });
    (req as any).authenticatedUser = username;
    (req as any).authUserStatus = user?.status || 'ACTIVE';
    (req as any).authUserRecord = user;
    next();
  };

  const requireWriteAuth = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    requireAuth(req, res, () => {
      if ((req as any).authUserStatus === 'READ_ONLY') {
        return res.status(403).json({ error: 'Dein Konto hat aufgrund unangemessener Aktivitäten nur Leserechte.' });
      }
      next();
    });
  };

  const notesSessionTokens = (req: express.Request): string[] => {
    const tokens = sessionTokensFromCookieHeader(req.headers.cookie);
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) tokens.push(authHeader.substring(7));
    const headerToken = req.headers['x-session-token'];
    if (typeof headerToken === 'string' && headerToken) tokens.push(headerToken);
    return tokens;
  };

  const resolveNotesSessionUser = async (req: express.Request): Promise<{ username: string; vpOnly: boolean } | null> => {
    for (const token of notesSessionTokens(req)) {
      const calendarUser = await getSessionUsername(token);
      if (calendarUser) return { username: calendarUser, vpOnly: false };
      const vpOnlyUser = await getVpOnlySessionUsername(token);
      if (vpOnlyUser) return { username: vpOnlyUser, vpOnly: true };
    }
    return null;
  };

  const featureDisabledMessage = (feature: UserFeatureKey): string => {
    if (feature === 'notes') return 'Notizen sind für dieses Konto deaktiviert.';
    if (feature === 'converter') return 'Der Dateikonverter ist für dieses Konto deaktiviert.';
    if (feature === 'background') return 'Der Hintergrundentferner ist für dieses Konto deaktiviert.';
    if (feature === 'vp') return 'Der Vertretungsplan ist für dieses Konto deaktiviert.';
    if (feature === 'notify') return 'Notify ist für dieses Konto deaktiviert.';
    return 'Der Kalender ist für dieses Konto deaktiviert.';
  };

  const requireAccountFeature = (feature: UserFeatureKey | null, options: { write?: boolean } = {}) =>
    async (req: express.Request, res: express.Response, next: express.NextFunction) => {
      const session = await resolveNotesSessionUser(req);
      if (!session) {
        return res.status(401).json({ error: 'Nicht authentifiziert (Session-Token fehlt).' });
      }
      const routeUsername = (req as CalendarRequest).calendarPathUsername;
      if (routeUsername && session.username.toLowerCase() !== routeUsername.toLowerCase()) {
        return res.status(404).json({ error: 'Not Found' });
      }
      const user = await dbGetUser(session.username);
      if (!user) return res.status(401).json({ error: 'Konto nicht gefunden.' });
      const isVpOnly = session.vpOnly || user.status === 'VP_ONLY' || user.vpOnly === true;
      if (user.status === 'BLOCKED') {
        return res.status(403).json({ error: 'Dein Konto wurde gesperrt.' });
      }
      if (user.status === 'VP_ONLY' && !session.vpOnly) {
        return res.status(403).json({ error: 'Dieses Konto ist nur für den Vertretungsplan freigeschaltet.' });
      }
      const isAdmin = user.status === 'ADMIN' || await dbIsAdmin(session.username);
      if (feature) {
        const features = isAdmin
          ? allFeaturesEnabled()
          : (user.features ?? resolveUserFeatures(null, { vpOnly: isVpOnly }));
        if (!features[feature] || (feature === 'calendar' && isVpOnly)) {
          return res.status(403).json({ code: 'FEATURE_DISABLED', error: featureDisabledMessage(feature) });
        }
      }
      if (options.write && user.status === 'READ_ONLY') {
        return res.status(403).json({ error: 'Dein Konto hat aufgrund unangemessener Aktivitäten nur Leserechte.' });
      }
      if (!isVpOnly && requiresPersonalPin(user) && !permitsPinSetupRequest(req.method, req.path, session.username)) {
        return res.status(403).json({ code: 'PIN_REQUIRED', error: 'Bitte lege zuerst deine persönliche PIN fest.' });
      }
      (req as any).authenticatedUser = session.username;
      (req as any).authUserStatus = user.status;
      (req as any).authUserRecord = user;
      (req as any).authUserIsAdmin = isAdmin;
      (req as any).notesVpOnly = isVpOnly;
      next();
    };

  const requireFeatureAuth = (feature: UserFeatureKey | null) => requireAccountFeature(feature);
  const requireFeatureWriteAuth = (feature: UserFeatureKey) => requireAccountFeature(feature, { write: true });
  const requireNotesWriteAuth = requireFeatureWriteAuth('notes');
  const requireVpOnlyCoursesAuth = requireFeatureAuth(null);
  const requireVpOnlyCoursesWriteAuth = requireAccountFeature(null, { write: true });
  const requireCalendarAuth = requireFeatureAuth('calendar');
  const requireCalendarWriteAuth = requireFeatureWriteAuth('calendar');

  const requireAdmin = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    requireAuth(req, res, async () => {
      const currentUser = (req as any).authenticatedUser;
      if (!(await dbIsAdmin(currentUser))) {
        return res.status(403).json({ error: 'Nur Administratoren haben Zugriff auf diese Funktion.' });
      }
      next();
    });
  };

  if (notesEnabled) {
    app.get('/api/notes/session', async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const session = await resolveNotesSessionUser(req);
        if (session) {
          const user = await dbGetUser(session.username);
          if (!user) {
            res.status(401).json({ error: 'Konto nicht gefunden.' });
            return;
          }
          const isVpOnly = session.vpOnly || user.status === 'VP_ONLY' || user.vpOnly === true;
          if (user.status === 'BLOCKED') {
            res.status(403).json({ error: 'Dein Konto wurde gesperrt.' });
            return;
          }
          const features = user.features ?? resolveUserFeatures(null, { vpOnly: isVpOnly });
          if (!features.notes) {
            res.status(403).json({ code: 'FEATURE_DISABLED', error: 'Notizen sind für dieses Konto deaktiviert.' });
            return;
          }
          res.json({ actor: isVpOnly ? 'vp' : 'user', username: user.username, vpOnly: isVpOnly, status: user.status, features });
          return;
        }
        const guestToken = notesGuestTokenFromCookieHeader(req.headers.cookie);
        if (guestToken) {
          const guest = await notesGetGuestByTokenHash(notesGuestTokenHash(guestToken));
          if (guest) {
            res.json({ actor: 'guest', guest: { displayName: guest.displayName, noteId: guest.noteId } });
            return;
          }
        }
        res.status(401).json({ error: 'Nicht angemeldet.' });
      } catch (error) {
        console.error('[NotesSession]', error);
        res.status(500).json({ error: 'Sitzung konnte nicht geprüft werden.' });
      }
    });
    app.get('/api/vp-only/courses', requireVpOnlyCoursesAuth, async (req, res) => {
      try {
        if (!(req as any).notesVpOnly) return res.status(403).json({ error: 'Nur für VP-only-Konten verfügbar.' });
        const username = String((req as any).authenticatedUser || '');
        const [courses, selected] = await Promise.all([dbGetCourses(), dbGetUserCourseIds(username)]);
        res.setHeader('Cache-Control', 'no-store');
        res.json({ courses, selected });
      } catch (error) {
        console.error('[VpOnlyCourses]', error);
        res.status(500).json({ error: 'Kurse konnten nicht geladen werden.' });
      }
    });
    app.put('/api/vp-only/courses', requireVpOnlyCoursesWriteAuth, async (req, res) => {
      try {
        if (!(req as any).notesVpOnly) return res.status(403).json({ error: 'Nur für VP-only-Konten verfügbar.' });
        const username = String((req as any).authenticatedUser || '');
        const requested = Array.isArray(req.body?.courses)
          ? req.body.courses.filter((value: unknown): value is string => typeof value === 'string')
          : [];
        if (!requested.length) return res.status(400).json({ error: 'Bitte wähle Kurse aus.' });
        const selected = await dbSaveVpOnlyCourses(username, requested);
        res.json({ success: true, selected });
      } catch (error) {
        console.error('[VpOnlyCourses]', error);
        if (error instanceof Error && error.message === 'Bitte wähle Kurse aus.') {
          return res.status(400).json({ error: error.message });
        }
        res.status(500).json({ error: 'Kurse konnten nicht gespeichert werden.' });
      }
    });
    registerNotesRoutes(app, requireNotesWriteAuth);
  }

  const requireElevatedAdmin = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    requireAdmin(req, res, () => {
      const currentUser = String((req as any).authenticatedUser || '').toLowerCase();
      const provided = String(req.get('X-Admin-Token') || '');
      const elevation = adminElevations.get(currentUser);
      if (elevation && elevation.expiresAt <= Date.now()) {
        adminElevations.delete(currentUser);
      }
      const providedHash = adminSecretHash(provided);
      const tokenMatches = Boolean(
        provided
        && elevation
        && elevation.expiresAt > Date.now()
        && crypto.timingSafeEqual(Buffer.from(providedHash, 'hex'), Buffer.from(elevation.tokenHash, 'hex')),
      );
      const adminModeToken = adminModeTokenFromCookie(req.headers.cookie);
      const adminModeExpiresAt = adminModeToken
        ? verifyAdminModeToken(adminModeToken, currentUser, process.env.APP_ENCRYPTION_KEY || '')
        : null;
      if (!adminModeExpiresAt || (provided && !tokenMatches)) {
        return res.status(403).json({ error: 'Adminbereich nicht entsperrt oder abgelaufen.' });
      }
      next();
    });
  };

  if (converterEnabled) registerConverterRuntimeRoutes(app, requireFeatureAuth('converter'));
  if (backgroundEnabled) {
    const { bgcut } = await import('bgcut');
    // Modell schon beim Start laden, damit die erste Anfrage nicht darauf wartet.
    if (!backgroundRemoverPromise) {
      backgroundRemoverPromise = bgcut({ engine: 'cpu' }).catch((error) => {
        console.error('[Background] Vorwärmung fehlgeschlagen:', error);
        backgroundRemoverPromise = null;
        throw error;
      });
    }
    app.post('/api/background/remove', createRateLimiter(5 * 60 * 1000, 30, (req) => `bg:${req.ip || req.socket.remoteAddress || 'unknown'}`), requireFeatureAuth('background'), async (req, res) => {
      try {
        const image = typeof req.body?.image === 'string' ? req.body.image : '';
        if (!image) return res.status(400).json({ error: 'Kein Bild übergeben.' });
        if (image.length > 14 * 1024 * 1024) return res.status(413).json({ error: 'Das Bild ist zu groß (maximal 10 MB).' });
        const match = /^data:([^;]+);base64,(.+)$/s.exec(image);
        if (match && !/^image\//i.test(match[1])) return res.status(400).json({ error: 'Nur Bilddateien sind erlaubt.' });
        const base64 = match?.[2] || image;
        const input = Buffer.from(base64, 'base64');
        if (!input.length) return res.status(400).json({ error: 'Das Bild ist leer.' });
        if (input.length > 10 * 1024 * 1024) return res.status(413).json({ error: 'Das Bild ist zu groß (maximal 10 MB).' });
        // Reusable BiRefNet-Lite runtime: one warm instance serves every request.
        if (!backgroundRemoverPromise) {
          backgroundRemoverPromise = bgcut({ engine: 'cpu' });
        }
        const remover = await backgroundRemoverPromise;
        const output = await remover.removeBackground(input, { format: 'png' });
        const result = Buffer.from(output.data);
        res.json({ image: `data:image/png;base64,${result.toString('base64')}` });
      } catch (error) {
        console.error('[Background]', error);
        res.status(500).json({ error: error instanceof Error ? error.message : 'Hintergrund konnte nicht entfernt werden.' });
      }
    });

    let cachedBackgroundRelease: { data: unknown; expiresAt: number } | null = null;
    app.get('/api/background/release', requireFeatureAuth('background'), async (_req, res) => {
      try {
        const now = Date.now();
        if (cachedBackgroundRelease && cachedBackgroundRelease.expiresAt > now) {
          res.setHeader('Cache-Control', 'no-store');
          return res.json(cachedBackgroundRelease.data);
        }
        const response = await fetch('https://api.github.com/repos/zidniryi/unbagrnd/releases/latest', {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'calle-background-remover' },
          signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) throw new Error(`GitHub antwortet mit HTTP ${response.status}.`);
        const release = await response.json() as {
          tag_name?: string;
          name?: string;
          html_url?: string;
          body?: string;
          published_at?: string;
          assets?: Array<{ name: string; browser_download_url: string; size: number; content_type?: string }>;
        };
        const data = {
          version: release.tag_name || release.name || '',
          url: release.html_url || 'https://github.com/zidniryi/unbagrnd/releases/latest',
          publishedAt: release.published_at || '',
          notes: typeof release.body === 'string' ? release.body.slice(0, 4000) : '',
          assets: Array.isArray(release.assets) ? release.assets.map(asset => ({
            name: asset.name,
            url: asset.browser_download_url,
            size: asset.size,
            contentType: asset.content_type || '',
          })) : [],
        };
        cachedBackgroundRelease = { data, expiresAt: now + 60 * 60 * 1000 };
        res.setHeader('Cache-Control', 'no-store');
        res.json(data);
      } catch (error) {
        res.status(502).json({ error: error instanceof Error ? error.message : 'Release konnte nicht geladen werden.' });
      }
    });
  }

  const calendarStreams = new Map<express.Response, string>();
  const calendarEventsResponseCache = new Map<string, { body: string; etag: string; expiresAt: number }>();
  const CALENDAR_EVENTS_RESPONSE_TTL_MS = 15_000;
  const invalidateCalendarEventsResponseCache = (owner?: string) => {
    if (owner) {
      const prefix = owner.toLowerCase();
      for (const key of [...calendarEventsResponseCache.keys()]) {
        if (key === prefix || key.startsWith(`${prefix}:`)) calendarEventsResponseCache.delete(key);
      }
    } else calendarEventsResponseCache.clear();
  };
  const broadcastCalendarChange = (privateOwner?: string) => {
    invalidateCalendarEventsResponseCache(privateOwner);
    const payload = `event: calendar-change\ndata: ${JSON.stringify({ changedAt: Date.now() })}\n\n`;
    for (const [stream, username] of calendarStreams) {
      if (!privateOwner || username === privateOwner.toLowerCase()) stream.write(payload);
    }
  };

  app.get('/api/events/stream', requireCalendarAuth, (req, res) => {
    const username = String((req as any).authenticatedUser).toLowerCase();
    const openStreams = Array.from(calendarStreams.values()).filter(value => value === username).length;
    if (openStreams >= 4) return res.status(429).json({ error: 'Zu viele Live-Verbindungen für dieses Konto.' });
    res.status(200).set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    calendarStreams.set(res, username);
    res.write(`event: connected\ndata: {}\n\n`);
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 25000);
    req.on('close', () => {
      clearInterval(heartbeat);
      calendarStreams.delete(res);
    });
  });

  app.get('/api/users/:username', requireAuth, async (req, res) => {
    const username = (req.params.username as string || '').toLowerCase();
    const requester = String((req as any).authenticatedUser).toLowerCase();
    if (requester !== username && !(await dbIsAdmin(requester))) {
      return res.status(403).json({ error: 'Sie dürfen nur Ihr eigenes Profil abrufen.' });
    }
    const user = await dbGetUser(username);
    if (user) {
      res.json(sanitizeUser(user));
    } else {
      res.status(404).json({ error: 'User not found' });
    }
  });

  app.post('/api/users/:username', requireAuth, async (req, res) => {
    try {
      const username = (req.params.username as string || '').toLowerCase();
      const authUser = (req as any).authenticatedUser;

      if (authUser !== username) {
        return res.status(403).json({ error: 'Sie dürfen nur Ihr eigenes Profil bearbeiten.' });
      }

      const existing = await dbGetUser(username);
      if (!existing) {
        return res.status(404).json({ error: 'Benutzer nicht gefunden' });
      }

      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const { preferences, courses, oldPin, newPin } = body;

      let pinToSave: string | undefined = undefined;
      if (newPin !== undefined) {
        if (existing.pin && !existing.preferences?.forcePinChange) {
          if (typeof oldPin !== 'string' || !oldPin || !verifyPin(oldPin, existing.pin)) {
            return res.status(400).json({ error: 'Der aktuelle PIN ist falsch.' });
          }
        }
        if (typeof newPin !== 'string' || !/^\d{4}$/.test(newPin)) {
          return res.status(400).json({ error: 'Die neue PIN muss exakt vier Ziffern enthalten.' });
        }
        pinToSave = newPin;
      }

      let normalizedCourses: string[] | undefined;
      if (courses !== undefined) {
        if (!Array.isArray(courses) || courses.length > 200
          || courses.some((value: unknown) => typeof value !== 'string' || !value.trim() || value.length > 64)) {
          return res.status(400).json({ error: 'Ungültige Kursauswahl.' });
        }
        normalizedCourses = Array.from(new Set(courses.map((value: string) => value.trim())));
      }

      const sanitizedPreferences = preferences && typeof preferences === 'object' && !Array.isArray(preferences)
        ? { ...preferences }
        : undefined;
      if (sanitizedPreferences && 'courseColors' in sanitizedPreferences) {
        const rawCourseColors = (sanitizedPreferences as { courseColors?: unknown }).courseColors;
        const courseColors = rawCourseColors && typeof rawCourseColors === 'object' && !Array.isArray(rawCourseColors)
          ? Object.fromEntries(Object.entries(rawCourseColors as Record<string, unknown>).filter(([courseId, color]) =>
            /^[A-Za-z0-9_-]{1,32}$/.test(courseId) && typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)))
          : {};
        (sanitizedPreferences as Record<string, unknown>).courseColors = courseColors;
      }
      const updated = await dbSaveUser(username, {
        preferences: { ...existing.preferences, ...(sanitizedPreferences ?? {}), forcePinChange: pinToSave ? false : !!existing.preferences?.forcePinChange },
        courses: normalizedCourses,
        pin: pinToSave
      });
      if (pinToSave) await deleteUserSessions(username);
      if (Object.prototype.hasOwnProperty.call(body, 'infoAcknowledged')) {
        await dbSetInfoAcknowledged(username, !!body.infoAcknowledged);
      }

      invalidateCalendarEventsResponseCache(username);
      const token = await generateSessionToken(username);
      res.setHeader('Set-Cookie', sessionCookies(token));
      const currentUser = await dbGetUser(username);
      res.json({ user: sanitizeUser(currentUser ?? { ...updated, infoAcknowledged: false }) });
    } catch (error) {
      console.error('[Settings] Speichern fehlgeschlagen:', error);
      if (!res.headersSent) res.status(500).json({ error: 'Einstellungen konnten nicht gespeichert werden.' });
    }
  });

  app.post('/api/pin', requireAuth, async (req, res) => {
    const username = String((req as any).authenticatedUser);
    const user = await dbGetUser(username);
    const { pin, pinConfirm } = req.body || {};
    if (typeof pin !== 'string' || !/^\d{4}$/.test(pin) || pin !== pinConfirm) {
      return res.status(400).json({ error: 'Bitte gib zweimal dieselbe vierstellige PIN ein.' });
    }
    if (!await dbSetRequiredPin(username, user?.pin, pin)) {
      return res.status(409).json({ error: 'Die PIN wurde bereits festgelegt. Bitte melde dich erneut an.' });
    }
    await deleteUserSessions(username);
    const token = await generateSessionToken(username);
    res.setHeader('Set-Cookie', sessionCookies(token));
    res.json({ user: sanitizeUser(await dbGetUser(username)) });
  });

  app.get('/api/session', requireAuth, async (req, res) => {
    const user = await dbGetUser((req as any).authenticatedUser);
    res.json({ user: sanitizeUser(user) });
  });

  app.post('/api/info/acknowledge', requireAuth, async (req, res) => {
    const username = String((req as any).authenticatedUser);
    const user = await dbGetUser(username);
    if (user?.status === 'VP_ONLY') await dbSetVpOnlyInfoAcknowledged(username, true);
    else await dbAcknowledgeInfo(username);
    res.json({ success: true });
  });

  app.post('/api/onboarding/done', requireAuth, async (req, res) => {
    try {
      const username = String((req as any).authenticatedUser);
      const user = await dbGetUser(username);
      if (!user) return res.status(404).json({ error: 'Benutzer nicht gefunden.' });
      await dbSaveUser(username, { preferences: { ...(user.preferences || {}), onboardingDone: true } });
      res.json({ success: true });
    } catch (error) {
      console.error('[Onboarding] Speichern fehlgeschlagen:', error);
      res.status(500).json({ error: 'Einführung konnte nicht gespeichert werden.' });
    }
  });

  app.post('/api/logout', requireAuth, async (req, res) => {
    const tokens = cookieTokens(req);
    if (req.headers.authorization?.startsWith('Bearer ')) {
      tokens.push(req.headers.authorization.substring(7));
    }
    const username = String((req as any).authenticatedUser || '').toLowerCase();
    await Promise.all(Array.from(new Set(tokens.filter(Boolean))).map(deleteSessionToken));
    await deleteUserSessions(username);
    adminElevations.delete(username);
    res.setHeader('Set-Cookie', [...sessionCookies('', 0), clearAdminModeCookie(cookieSecure)]);
    res.json({ success: true });
  });

  app.get('/api/events', requireCalendarAuth, async (req, res) => {
    const username = String((req as any).authenticatedUser).toLowerCase();
    const now = Date.now();
    const user = (req as any).authUserRecord ?? await dbGetUser(username);
    const modeToken = adminModeTokenFromCookie(req.headers.cookie);
    const authIsAdmin = (req as any).authUserIsAdmin === true || user?.status === 'ADMIN';
    const adminModeActive = Boolean(
      modeToken
      && (authIsAdmin || await dbIsAdmin(username))
      && verifyAdminModeToken(modeToken, username, process.env.APP_ENCRYPTION_KEY || '')
    );
    const showAllEvents = user?.status === 'ADMIN' || adminModeActive;
    const cacheKey = `${username}:${showAllEvents ? 'all' : 'own'}`;
    let cached = calendarEventsResponseCache.get(cacheKey);
    if (!cached || cached.expiresAt <= now) {
      const [allEvents, privateData, completed] = await Promise.all([
        dbGetEvents(false),
        dbGetPrivateCalendar(username),
        dbGetCompletedEventIds(username),
      ]);
      const visibleCourses = showAllEvents ? undefined : (user?.courses || []);
      const allowedCourses = visibleCourses ? new Set(visibleCourses.map(String)) : null;
      const visibleEvents = allowedCourses
        ? allEvents.filter(event => event.courseId === 'ALLGEMEIN' || allowedCourses.has(String(event.courseId)))
        : allEvents;
      const body = JSON.stringify([...visibleEvents, ...privateData.events].map(event => ({ ...event, completed: completed.has(event.id) })));
      cached = {
        body,
        etag: `"${crypto.createHash('sha1').update(body).digest('base64url')}"`,
        expiresAt: now + CALENDAR_EVENTS_RESPONSE_TTL_MS,
      };
      calendarEventsResponseCache.set(cacheKey, cached);
      if (calendarEventsResponseCache.size > 500) {
        const oldest = calendarEventsResponseCache.keys().next().value;
        if (oldest !== undefined) calendarEventsResponseCache.delete(oldest);
      }
    }
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('Vary', 'Cookie');
    res.setHeader('ETag', cached.etag);
    const ifNoneMatch = req.headers['if-none-match'];
    if (typeof ifNoneMatch === 'string' && ifNoneMatch.split(',').some(tag => tag.trim() === cached.etag)) {
      res.status(304).end();
      return;
    }
    res.type('application/json; charset=utf-8').send(cached.body);
  });

  app.put('/api/events/:id/completion', requireCalendarAuth, async (req, res) => {
    if (!req.is('application/json')) return res.status(415).json({ error: 'JSON erforderlich.' });
    try {
      const owner = String((req as any).authenticatedUser).toLowerCase();
      const result = await setVisibleEventCompletion(owner, String(req.params.id), req.body?.completed);
      broadcastCalendarChange(owner);
      res.setHeader('Cache-Control', 'no-store');
      res.json(result);
    } catch (error) {
      const status = (error as { status?: number }).status || 500;
      res.status(status).json({ error: status === 500 ? 'Erledigt-Status konnte nicht gespeichert werden.' : (error as Error).message });
    }
  });

  app.post('/api/events', requireCalendarWriteAuth, async (req, res) => {
    const { title, date, endDate, startTime, endTime, courseId, type, description, author, attachments } = req.body;
    const currentUser = (req as any).authenticatedUser;
    if (typeof title !== 'string' || !title.trim() || title.length > 255 || !validCalendarDate(date)
      || (endDate && (!validCalendarDate(endDate) || endDate < date)) || (endDate || date) < eventRetentionCutoff()
      || typeof description !== 'string' && description !== undefined || String(description || '').length > 10000) {
      return res.status(400).json({ error: 'Ungültiger Titel oder ungültiges Datum.' });
    }
    const privateData = await dbGetPrivateCalendar(currentUser);
    const isPrivateType = privateData.categories.some(category => category.id === type);
    const globalCategories = await dbGetCategories();
    const globalCategory = globalCategories.find(category => category.id === type);
    if (!isPrivateType && !globalCategory) {
      return res.status(400).json({ error: 'Die gewählte Kategorie ist nicht verfügbar.' });
    }
    const requester = (req as any).authUserRecord ?? await dbGetUser(currentUser);
    const isAdmin = (req as any).authUserIsAdmin === true || requester?.status === 'ADMIN' || await dbIsAdmin(currentUser);
    if (globalCategory?.locked && !isAdmin) {
      return res.status(403).json({ error: 'Fehler beim Speichern einer gesperrten Kategorie.' });
    }

    const courses = await dbGetCourses();
    if (!isPrivateType && courseId !== 'ALLGEMEIN' && (!courses.some(course => course.id === courseId)
      || (!isAdmin && !canUseEventCourse(requester, courseId)))) {
      return res.status(403).json({ error: 'Für diesen Kurs besteht keine Berechtigung.' });
    }

    const newEvent = {
      id: uuidv4(),
      title,
      date,
      endDate: endDate || date,
      startTime: startTime || null,
      endTime: endTime || null,
      courseId,
      type,
      description: description || '',
      author: currentUser || author || '',
      attachments: attachments || []
    };
    const saved = isPrivateType ? await dbCreatePrivateEvent(currentUser, newEvent) : await dbCreateEvent(newEvent);
    broadcastCalendarChange(isPrivateType ? currentUser : undefined);
    res.status(201).json(saved);
  });

  app.put('/api/events/:id', requireCalendarWriteAuth, async (req, res) => {
    const id = req.params.id as string;
    const currentUser = (req as any).authenticatedUser;
    const expectedUpdatedAt = typeof req.body?.expectedUpdatedAt === 'string' ? req.body.expectedUpdatedAt : undefined;
    const update = safeEventUpdate(req.body);
    if ((update.date !== undefined && !validCalendarDate(update.date)) || (update.endDate !== undefined && !isOptionalCalendarDate(update.endDate))
      || String(update.description || '').length > 10000 || String(update.title || '').length > 255) {
      return res.status(400).json({ error: 'Ungültige Termindaten.' });
    }
    if (expectedUpdatedAt) {
      const privateCurrent = (await dbGetPrivateCalendar(currentUser)).events.find(event => event.id === id);
      if (privateCurrent?.updatedAt && privateCurrent.updatedAt !== expectedUpdatedAt) return res.status(409).json({ error: 'Dieser Termin wurde inzwischen geändert. Bitte laden Sie die aktuelle Version.' });
    }
    const privateUpdated = await dbUpdatePrivateEvent(currentUser, id, update).catch(error => {
      if (error.message === 'PRIVATE_CATEGORY_FORBIDDEN') return undefined;
      throw error;
    });
    if (privateUpdated) {
      broadcastCalendarChange(currentUser);
      return res.json(privateUpdated);
    }
    const existing = await dbGetEventById(id);
    if (!existing) return res.status(404).json({ error: 'Event not found' });
    const requester = (req as any).authUserRecord ?? await dbGetUser(currentUser);
    const isAdmin = (req as any).authUserIsAdmin === true || requester?.status === 'ADMIN' || await dbIsAdmin(currentUser);
    if (!isAdmin && !canUseEventCourse(requester, existing.courseId)) {
      return res.status(404).json({ error: 'Event not found' });
    }
    if (expectedUpdatedAt && existing.updatedAt && expectedUpdatedAt !== existing.updatedAt) {
      return res.status(409).json({ error: 'Dieser Termin wurde inzwischen geändert. Bitte laden Sie die aktuelle Version.' });
    }
    const globalCategories = await dbGetCategories();
    const existingCategory = globalCategories.find(category => category.id === existing.type);
    if (!existingCategory) {
      return res.status(400).json({ error: 'Die Kategorie dieses Termins ist nicht mehr verfügbar.' });
    }
    if (existingCategory?.locked && !isAdmin) {
      return res.status(403).json({ error: 'Fehler beim Speichern einer gesperrten Kategorie.' });
    }
    if (update.type !== undefined) {
      const category = globalCategories.find(category => category.id === update.type);
      if (!category) {
        return res.status(400).json({ error: 'Globale Termine können nur globale Kategorien verwenden.' });
      }
      if (category.locked && !isAdmin) return res.status(403).json({ error: 'Fehler beim Speichern einer gesperrten Kategorie.' });
    }
    if (update.courseId !== undefined && update.courseId !== 'ALLGEMEIN') {
      const courses = await dbGetCourses();
      if (!courses.some(course => course.id === update.courseId)) {
        return res.status(400).json({ error: 'Der ausgewählte Kurs existiert nicht.' });
      }
      if (!isAdmin && !canUseEventCourse(requester, update.courseId)) {
        return res.status(403).json({ error: 'Für diesen Kurs besteht keine Berechtigung.' });
      }
    }
    const updated = await dbUpdateEvent(id, update, expectedUpdatedAt, currentUser);
    if (!updated) {
      return res.status(expectedUpdatedAt ? 409 : 404).json({
        error: expectedUpdatedAt
          ? 'Dieser Termin wurde inzwischen geändert. Bitte laden Sie die aktuelle Version.'
          : 'Event not found',
      });
    }
    broadcastCalendarChange();
    res.json(updated);
  });

  app.delete('/api/events/:id', requireCalendarWriteAuth, async (req, res) => {
    const id = req.params.id as string;
    const currentUser = (req as any).authenticatedUser;
    if (await dbDeletePrivateEvent(currentUser, id)) {
      broadcastCalendarChange(currentUser);
      return res.json({ success: true });
    }
    const existing = await dbGetEventById(id);
    if (!existing) return res.status(404).json({ error: 'Event not found' });
    const requester = (req as any).authUserRecord ?? await dbGetUser(currentUser);
    const isAdmin = (req as any).authUserIsAdmin === true || requester?.status === 'ADMIN' || await dbIsAdmin(currentUser);
    if (!isAdmin && !canUseEventCourse(requester, existing.courseId)) {
      return res.status(404).json({ error: 'Event not found' });
    }
    const category = (await dbGetCategories()).find(entry => entry.id === existing.type);
    if (category?.locked && !isAdmin) {
      return res.status(403).json({ error: 'Diese Kategorie ist gesperrt.' });
    }
    await dbDeleteEvent(id, currentUser);
    broadcastCalendarChange();
    res.json({ success: true });
  });

  // Admin Management API Routes
  app.post('/api/admin/elevate', requireAdmin, async (req, res) => {
    const currentUser = String((req as any).authenticatedUser || '').toLowerCase();
    const key = `${currentUser}::${req.ip || req.socket.remoteAddress || 'unknown'}`;
    const now = Date.now();
    const attempt = adminPasswordAttempts.get(key);
    if (attempt && now - attempt.lastFailedAt > ADMIN_PASSWORD_WINDOW_MS) {
      adminPasswordAttempts.delete(key);
    } else if (attempt?.lockUntil && attempt.lockUntil > now) {
      return res.status(429).json({ error: `Zu viele Admin-Passwortversuche. Bitte warte ${Math.ceil((attempt.lockUntil - now) / 1000)} Sekunden.` });
    }

    const verification = verifyAdminPanelPassword(req.body?.password);
    if (!verification.ok) {
      const current = adminPasswordAttempts.get(key) || { count: 0, lockUntil: 0, lastFailedAt: now };
      current.count += 1;
      current.lastFailedAt = now;
      if (current.count >= ADMIN_PASSWORD_MAX_FAILURES) current.lockUntil = now + ADMIN_PASSWORD_LOCK_MS;
      adminPasswordAttempts.set(key, current);
      return res.status(401).json({ error: verification.error || 'Admin-Passwort falsch.' });
    }

    adminPasswordAttempts.delete(key);
    const adminToken = crypto.randomBytes(32).toString('base64url');
    let modeToken: string;
    let expiresAt: number;
    try {
      ({ token: modeToken, expiresAt } = createAdminModeToken(currentUser, process.env.APP_ENCRYPTION_KEY || '', now));
    } catch (error) {
      console.error('[AdminMode] Elevation cookie could not be created:', error);
      return res.status(503).json({ error: 'Der Admin-Modus ist nicht korrekt konfiguriert.' });
    }
    adminElevations.set(currentUser, { tokenHash: adminSecretHash(adminToken), expiresAt });
    res.append('Set-Cookie', adminModeCookie(modeToken, cookieSecure));
    res.append('Set-Cookie', clearAdminPlanPresetCookie(currentUser, cookieSecure));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ adminToken, expiresIn: Math.ceil((expiresAt - now) / 1000), expiresAt });
  });

  app.get('/api/admin/mode', requireAuth, async (req, res) => {
    const currentUser = String((req as any).authenticatedUser || '').toLowerCase();
    if (!(await dbIsAdmin(currentUser))) return res.json({ active: false, expiresAt: null });
    const token = adminModeTokenFromCookie(req.headers.cookie);
    const expiresAt = token
      ? verifyAdminModeToken(token, currentUser, process.env.APP_ENCRYPTION_KEY || '')
      : null;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ active: expiresAt !== null, expiresAt });
  });

  app.post('/api/admin/exit', async (req, res, next) => {
    try {
      let currentUser = String((req as any).authenticatedUser || '').toLowerCase();
      if (!currentUser) {
        const pathUsername = (req as CalendarRequest).calendarPathUsername;
        const modeToken = adminModeTokenFromCookie(req.headers.cookie);
        const validUntil = pathUsername && modeToken
          ? verifyAdminModeToken(modeToken, pathUsername, process.env.APP_ENCRYPTION_KEY || '')
          : null;
        if (!pathUsername || validUntil === null) return res.status(401).end();
        currentUser = pathUsername.toLowerCase();
      }
      adminElevations.delete(currentUser);
      res.setHeader('Set-Cookie', [clearAdminModeCookie(cookieSecure), clearAdminPlanPresetCookie(currentUser, cookieSecure)]);
      res.setHeader('Cache-Control', 'no-store');
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/admins', requireAdmin, async (req, res) => {
    const admins = await dbGetAdmins();
    res.json(admins);
  });

  app.post('/api/admins', requireElevatedAdmin, async (req, res) => {
    const { username } = req.body || {};
    if (!username || typeof username !== 'string') {
      return res.status(400).json({ error: 'Benutzername ist erforderlich.' });
    }
    const targetUsername = username.trim().toLowerCase();
    if (!targetUsername) {
      return res.status(400).json({ error: 'Benutzername ist erforderlich.' });
    }
    if (!(await dbGetUser(targetUsername))) {
      return res.status(404).json({ error: 'Benutzer nicht gefunden.' });
    }
    const updated = await dbAddAdmin(targetUsername);
    res.json(updated);
  });

  app.delete('/api/admins/:username', requireElevatedAdmin, async (req, res) => {
    const currentUser = String((req as any).authenticatedUser || '').toLowerCase();
    const targetUsername = String(req.params.username || '').trim().toLowerCase();
    if (!targetUsername) {
      return res.status(400).json({ error: 'Benutzername ist erforderlich.' });
    }
    if (!(await dbIsAdmin(targetUsername))) {
      return res.status(404).json({ error: 'Admin nicht gefunden.' });
    }
    if (targetUsername === currentUser) {
      const remaining = (await dbGetAdmins()).filter(name => name.toLowerCase() !== targetUsername);
      if (remaining.length === 0) {
        return res.status(400).json({ error: 'Der letzte Admin kann nicht entfernt werden.' });
      }
    }
    const updated = await dbRemoveAdmin(targetUsername);
    res.json(updated);
  });

  // File Upload API Route (Saves files to disk instead of DB, max 10MB)
  app.post('/api/upload', createRateLimiter(5 * 60 * 1000, 60, (req) => `upload:${req.ip || req.socket.remoteAddress || 'unknown'}`), requireCalendarWriteAuth, async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const { data, privateAttachment } = body;
      if (typeof data !== 'string' || !data) return res.status(400).json({ error: 'Data is required' });
      const filename = sanitizeAttachmentFilename(typeof body.filename === 'string' ? body.filename : '');
      const mimeType = sanitizeAttachmentMimeType(body.mimeType);

      const matches = data.match(/^data:([^;]*);base64,([\s\S]*)$/);
      let buffer: Buffer;
      if (matches) {
        buffer = Buffer.from(matches[2], 'base64');
      } else {
        buffer = Buffer.from(data, 'base64');
      }

      const MAX_BYTES = 10 * 1024 * 1024; // 10MB
      if (buffer.length > MAX_BYTES) {
        return res.status(400).json({ error: 'Datei ist zu groß (maximal 10MB erlaubt).' });
      }

      const safeExt = path.extname(filename).toLowerCase() || '.bin';
      const allowedExts = new Set(['.bin', '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.txt', '.csv', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.zip']);
      if (!allowedExts.has(safeExt)) return res.status(400).json({ error: 'Dieser Dateityp ist nicht erlaubt.' });
      if (privateAttachment) {
        const PRIVATE_MAX_BYTES = 2 * 1024 * 1024;
        if (buffer.length > PRIVATE_MAX_BYTES) return res.status(400).json({ error: 'Private Anhänge sind auf 2 MB begrenzt.' });
        const safeMimeType = PRIVATE_ATTACHMENT_MIME_TYPES.has(mimeType) ? mimeType : 'application/octet-stream';
        return res.json({
          id: uuidv4(), filename, mimeType: safeMimeType,
          data: `data:${safeMimeType};base64,${buffer.toString('base64')}`
        });
      }
      const uniqueName = `${uuidv4()}${safeExt}`;
      const filePath = path.join(process.cwd(), 'uploads', uniqueName);
      await fs.promises.writeFile(filePath, buffer);

      res.json({
        id: uuidv4(),
        filename,
        mimeType,
        url: `/uploads/${uniqueName}`
      });
    } catch (err: any) {
      console.error('Upload error:', err);
      res.status(500).json({ error: 'File upload failed' });
    }
  });

  // Course API Routes
  app.get('/api/courses', async (req, res) => {
    const courses = await dbGetCourses();
    res.json(courses);
  });

  app.post('/api/courses', requireElevatedAdmin, async (req, res) => {
    const { id, name, teacher, type } = req.body;
    const course = {
      id: id || name,
      name: name || id,
      teacher: teacher || '',
      type: type || 'GK'
    };
    const saved = await dbSaveCourse(course);
    res.status(201).json(saved);
  });

  app.put('/api/courses/reorder', requireElevatedAdmin, async (req, res) => {
    const { courseIds } = req.body;
    if (Array.isArray(courseIds)) {
      await dbReorderCourses(courseIds);
      return res.json({ success: true });
    }
    res.status(400).json({ error: 'courseIds must be an array' });
  });

  app.put('/api/courses/:id', requireElevatedAdmin, async (req, res) => {
    const { name, teacher, type } = req.body;
    const courseId = req.params.id as string;
    const course = {
      id: courseId,
      name: name || courseId,
      teacher: teacher || '',
      type: type || 'GK'
    };
    const saved = await dbSaveCourse(course);
    res.json(saved);
  });

  app.delete('/api/courses/:id', requireElevatedAdmin, async (req, res) => {
    const id = req.params.id as string;
    await dbDeleteCourse(id);
    res.json({ success: true });
  });

  app.post('/api/courses/reset-defaults', requireElevatedAdmin, async (req, res) => {
    const courses = await dbResetCoursesToDefaults();
    res.json(courses);
  });

  // Admin Panel Routes
  app.get('/api/admin/users', requireElevatedAdmin, async (req, res) => {
    const users = await dbGetUsers();
    
    // Add isAdmin flag to each user for the frontend
    const usersWithAdminFlag = await Promise.all(users.map(async (u) => {
      const isAdmin = await dbIsAdmin(u.username);
      return {
        ...u,
        isAdmin,
        features: isAdmin ? allFeaturesEnabled() : u.features,
      };
    }));
    
    res.json(usersWithAdminFlag);
  });

  app.post('/api/admin/users', requireElevatedAdmin, async (req, res) => {
    const { username, pin, vpOnly, className, status: requestedStatus } = req.body;
    const uname = String(username || '').trim();
    if (!uname) return res.status(400).json({ error: 'Username erforderlich' });
    const allowedStatuses = ['ACTIVE', 'READ_ONLY', 'BLOCKED', 'VP_ONLY'];
    if (requestedStatus !== undefined && !allowedStatuses.includes(requestedStatus)) {
      return res.status(400).json({ error: 'Ungültiger Kontostatus.' });
    }
    const status = typeof requestedStatus === 'string' ? requestedStatus : (vpOnly ? 'VP_ONLY' : 'ACTIVE');
    const isVpOnly = status === 'VP_ONLY';
    if (pin !== undefined && pin !== '' && (typeof pin !== 'string' || !/^\d{4}$/.test(pin))) {
      return res.status(400).json({ error: 'Die PIN muss leer sein oder exakt vier Ziffern enthalten.' });
    }
    const featureInput = parseUserFeaturePatch(req.body?.features);
    if ('error' in featureInput) return res.status(400).json({ error: featureInput.error });
    if (isVpOnly && featureInput.patch.calendar === true) {
      return res.status(400).json({ error: 'Der Kalender kann für VP-only-Konten nicht aktiviert werden.' });
    }
    const defaultFeatures = defaultUserFeatures({ vpOnly: isVpOnly });
    const desiredFeatures = resolveUserFeatures({ ...defaultFeatures, ...featureInput.patch }, { vpOnly: isVpOnly });
    const featureOverrides = featureOverridesFromResolved(desiredFeatures, defaultFeatures);
    
    const existing = await dbGetUser(uname);
    if (existing) return res.status(400).json({ error: 'Username bereits vergeben' });
    const allKnownUsers = await dbGetUsers();
    if (allKnownUsers.some((user: any) => String(user.username).toLowerCase() === uname)) {
      return res.status(400).json({ error: 'Name bereits vergeben.' });
    }

    const knownTeachers = new Set((await dbGetCourses()).map(course => course.teacher.trim().toLocaleLowerCase('de')).filter(Boolean));
    const isTeacher = knownTeachers.has(uname.toLocaleLowerCase('de'));
    if (isTeacher && (typeof pin !== 'string' || !/^\d{4}$/.test(pin))) {
      return res.status(400).json({ error: 'Lehreraccounts brauchen eine vierstellige Start-PIN.' });
    }
    if (isVpOnly) {
      if (!pin) return res.status(400).json({ error: 'VP-only-Nutzer brauchen eine vierstellige Start-PIN.' });
      const ntfyUsername = `u_${crypto.randomBytes(12).toString('hex')}`;
      const ntfyPassword = generateNtfyPassword();
      const ntfyTopic = `vpmobil-${crypto.randomBytes(32).toString('base64url').replace(/[_-]/g, 'a')}`;
      try {
        await provisionNtfyReader(ntfyTopic, ntfyUsername, ntfyPassword);
        const created = await dbCreateVpOnlyUser({
          username: uname,
          pin,
          className: String(className || process.env.VP_DEFAULT_CLASS || '11'),
          createdBy: String((req as any).authenticatedUser || ''),
          ntfyTopic,
          ntfyUsername,
          ntfyPassword,
        });
        try {
          await dbSetUserFeatureOverrides(created.username, featureOverrides);
        } catch (featureError) {
          await dbDeleteUser(created.username).catch(() => undefined);
          throw featureError;
        }
        return res.status(201).json({ success: true, username: created.username, vpOnly: true, isTeacher, status: created.status, features: desiredFeatures });
      } catch (error: any) {
        await deleteNtfyReader(ntfyUsername).catch(() => undefined);
        return res.status(400).json({ error: error.message || 'VP-only-Nutzer konnte nicht angelegt werden.' });
      }
    }

    await dbSaveUser(uname.toLowerCase(), {
      courses: [],
      pin: pin || undefined,
      status,
      className: String(className || process.env.VP_DEFAULT_CLASS || '11').trim(),
      preferences: {
        darkMode: false,
        accentColor: '#e91e63',
        colorKlausur: '#e65176',
        colorHausaufgabe: '#59b3cb',
        colorSonstiges: '#3d60c7',
        colorFerien: '#f1c40f'
      }
    });
    if (isTeacher) await dbSetInfoAcknowledged(uname, false);
    try {
      await dbSetUserFeatureOverrides(uname.toLowerCase(), featureOverrides);
    } catch (featureError) {
      await dbDeleteUser(uname).catch(() => undefined);
      throw featureError;
    }
    res.status(201).json({ success: true, username: uname.toLowerCase(), isTeacher, status, features: desiredFeatures });
  });

  app.delete('/api/admin/users/:username', requireElevatedAdmin, async (req, res) => {
    const target = req.params.username as string;
    if (await dbIsAdmin(target)) return res.status(400).json({ error: 'Admins können nicht gelöscht werden.' });
    
    if (notesEnabled) await cleanupNotesForDeletedUser(target);
    await dbDeleteUser(target);
    invalidateCalendarEventsResponseCache(target);
    res.json({ success: true });
  });

  app.put('/api/admin/users/:username/status', requireElevatedAdmin, async (req, res) => {
    const target = (req.params.username as string || '').toLowerCase();
    const { status, pin } = req.body;
    const existing = await dbGetUser(target);
    if (!existing) {
      return res.status(404).json({ error: 'Kalendernutzer nicht gefunden.' });
    }
    if (await dbIsAdmin(target)) {
      return res.status(400).json({ error: 'Admins können nur direkt in der Datenbank geändert werden.' });
    }
    if (!['ACTIVE', 'READ_ONLY', 'BLOCKED', 'VP_ONLY'].includes(status)) {
      return res.status(400).json({ error: 'Ungültiger Kontostatus. Admin-Rechte können nur direkt in der Datenbank vergeben werden.' });
    }
    if (pin !== undefined && pin !== '' && (typeof pin !== 'string' || !/^\d{4}$/.test(pin))) {
      return res.status(400).json({ error: 'Eine Start-PIN muss leer sein oder exakt vier Ziffern enthalten.' });
    }
    const statusChanged = status !== existing.status;
    // Legacy VP-only accounts become regular feature-managed accounts as soon
    // as their admin status is changed. Keep their PIN unless a new one is given.
    if (existing.vpOnly && status === 'VP_ONLY') {
      await dbSetVpOnlyAccountActive(target, true);
      if (statusChanged) await dbResetVpOnlyPin(target);
      await deleteUserSessions(target);
      return res.json({ success: true, status });
    }
    await dbSaveUser(target, {
      status,
      ...(statusChanged && pin ? { pin } : {}),
    });
    if (existing.vpOnly) await dbPromoteVpOnlyUser(target);
    await deleteUserSessions(target);
    invalidateCalendarEventsResponseCache(target);
    res.json({ success: true, status });
  });

  app.put('/api/admin/users/:username/features', requireElevatedAdmin, async (req, res) => {
    const target = String(req.params.username || '').trim().toLowerCase();
    const existing = await dbGetUser(target);
    if (!existing) return res.status(404).json({ error: 'Kalendernutzer nicht gefunden.' });
    if (existing.status === 'ADMIN' || await dbIsAdmin(target)) {
      return res.status(400).json({ error: 'Features von Admins können nicht geändert werden.' });
    }
    const parsed = parseUserFeaturePatch(req.body?.features);
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });
    if (Object.keys(parsed.patch).length === 0) {
      return res.status(400).json({ error: 'Keine Feature-Änderung angegeben.' });
    }
    const wasVpOnly = existing.vpOnly === true || existing.status === 'VP_ONLY';
    const promoteToCalendar = wasVpOnly && parsed.patch.calendar === true;
    const featureOptions = { vpOnly: wasVpOnly && !promoteToCalendar };
    const defaults = defaultUserFeatures(featureOptions);
    const desiredFeatures = resolveUserFeatures({ ...(existing.features ?? defaults), ...parsed.patch }, featureOptions);
    if (wasVpOnly && !promoteToCalendar) desiredFeatures.calendar = false;
    const overrides = featureOverridesFromResolved(desiredFeatures, defaults);
    const promotedStatus = existing.status === 'BLOCKED' ? 'BLOCKED' : 'ACTIVE';
    try {
      await dbSetUserFeatureOverrides(target, overrides);
      if (promoteToCalendar) {
        await dbSaveUser(target, { status: promotedStatus });
        await dbPromoteVpOnlyUser(target);
      }
    } catch (error) {
      console.error('[Admin] Features speichern fehlgeschlagen:', error);
      return res.status(500).json({ error: 'Features konnten nicht gespeichert werden.' });
    }
    invalidateCalendarEventsResponseCache(target);
    res.json({
      success: true,
      username: existing.username || target,
      features: desiredFeatures,
      status: promoteToCalendar ? promotedStatus : existing.status,
      vpOnly: promoteToCalendar ? false : wasVpOnly,
    });
  });

  app.put('/api/admin/users/:username/reset-pin', requireElevatedAdmin, async (req, res) => {
    const target = req.params.username as string;
    const existing = await dbGetUser(target);
    if (!existing) return res.status(404).json({ error: 'Kalendernutzer nicht gefunden.' });
    if (await dbIsAdmin(target)) return res.status(400).json({ error: 'Admin PIN kann nicht zurückgesetzt werden.' });
    await dbResetUserPin(target);
    res.json({ success: true });
  });

  app.put('/api/admin/users/:username/pin', requireElevatedAdmin, async (req, res) => {
    const target = req.params.username as string;
    const { pin } = req.body || {};
    if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) {
      return res.status(400).json({ error: 'Die PIN muss exakt vier Ziffern enthalten.' });
    }
    if (await dbIsAdmin(target)) return res.status(400).json({ error: 'Admin-PINs können nur durch den Benutzer selbst geändert werden.' });
    try {
      await dbAdminSetUserPin(target, pin);
      await deleteUserSessions(target);
      res.json({ success: true });
    } catch (error: any) {
      res.status(400).json({ error: error.message || 'PIN konnte nicht gesetzt werden.' });
    }
  });

  app.get('/api/categories', requireCalendarAuth, async (req, res) => {
    const username = (req as any).authenticatedUser;
    const [categories, privateData] = await Promise.all([dbGetCategories(), dbGetPrivateCalendar(username)]);
    const privateCategories = (Array.isArray(privateData.categories) ? privateData.categories : [])
      .map((category: any) => ({ ...category, isPrivate: true }));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Cookie');
    res.json([...categories, ...privateCategories]);
  });

  app.post('/api/private-categories', requireCalendarWriteAuth, async (req, res) => {
    const username = (req as any).authenticatedUser;
    const name = String(req.body.name || '').trim();
    const color = String(req.body.color || '').trim();
    if (!name || name.length > 64 || !/^#[0-9a-fA-F]{6}$/.test(color)) {
      return res.status(400).json({ error: 'Name oder Farbe ist ungültig.' });
    }
    try {
      const category = await dbCreatePrivateCategory(username, { id: `PRIVATE_${uuidv4()}`, name, color });
      broadcastCalendarChange(username);
      res.status(201).json(category);
    } catch (error: any) {
      if (error.message === 'CATEGORY_LIMIT') return res.status(409).json({ error: 'Maximal fünf private Kategorien sind erlaubt.' });
      if (error.message === 'CATEGORY_DUPLICATE') return res.status(409).json({ error: 'Diese Kategorie existiert bereits.' });
      throw error;
    }
  });

  app.put('/api/private-categories/:id', requireCalendarWriteAuth, async (req, res) => {
    const username = (req as any).authenticatedUser;
    const color = String(req.body?.color || '').trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
      return res.status(400).json({ error: 'Farbe ist ungültig.' });
    }
    const updated = await dbUpdatePrivateCategoryColor(username, req.params.id as string, color.toLowerCase());
    if (!updated) return res.status(404).json({ error: 'Private Kategorie nicht gefunden.' });
    broadcastCalendarChange(username);
    res.json(updated);
  });

  app.delete('/api/private-categories/:id', requireCalendarWriteAuth, async (req, res) => {
    const deleted = await dbDeletePrivateCategory((req as any).authenticatedUser, req.params.id as string);
    if (!deleted) return res.status(404).json({ error: 'Private Kategorie nicht gefunden.' });
    broadcastCalendarChange((req as any).authenticatedUser);
    res.json({ success: true });
  });

  app.post('/api/categories', requireElevatedAdmin, async (req, res) => {
    const saved = await dbSaveCategory(req.body);
    broadcastCalendarChange();
    res.json(saved);
  });

  app.put('/api/categories/:id', requireElevatedAdmin, async (req, res) => {
    const id = req.params.id as string;
    const saved = await dbSaveCategory({ ...req.body, id });
    broadcastCalendarChange();
    res.json(saved);
  });

  app.delete('/api/categories/:id', requireElevatedAdmin, async (req, res) => {
    const id = req.params.id as string;
    await dbDeleteCategory(id);
    broadcastCalendarChange();
    res.json({ success: true });
  });

  app.put('/api/categories/reorder', requireElevatedAdmin, async (req, res) => {
    const { categoryIds } = req.body;
    if (Array.isArray(categoryIds)) {
      await dbReorderCategories(categoryIds);
      broadcastCalendarChange();
      return res.json({ success: true });
    }
    res.status(400).json({ error: 'Invalid payload' });
  });

  // Free rooms API endpoint (calendar sessions and VP-only sessions).
  app.get('/api/vp-free-rooms', async (req, res) => {
    try {
      const date = String(req.query.date || '');
      const hour = parseInt(String(req.query.hour || ''), 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(hour) || hour < 1 || hour > 12) {
        return res.status(400).json({ error: 'Invalid date or hour.' });
      }
      let username = '';
      let accountClass = '';
      let vpOnlySession = false;
      for (const candidate of cookieTokens(req)) {
        const calendarUser = await getSessionUsername(candidate);
        if (calendarUser) {
          const calendarAccount = await dbGetUser(calendarUser);
          if (calendarAccount && calendarAccount.status !== 'BLOCKED' && calendarAccount.status !== 'VP_ONLY') {
            username = calendarUser;
            accountClass = String(calendarAccount.className || '');
            break;
          }
        }
        const vpOnlyUser = await getVpOnlySessionUsername(candidate);
        if (vpOnlyUser) { username = vpOnlyUser; vpOnlySession = true; break; }
      }
      if (!username) return res.status(401).json({ error: 'Nicht authentifiziert.' });
      const routeUsername = (req as CalendarRequest).calendarPathUsername;
      if (routeUsername && routeUsername.toLowerCase() !== username.toLowerCase()) {
        return res.status(404).json({ error: 'Not Found' });
      }
      const account = await dbGetUser(username);
      if (!account || account.status === 'BLOCKED') {
        return res.status(403).json({ error: 'Dein Konto wurde gesperrt.' });
      }
      if (account.status === 'VP_ONLY' && !vpOnlySession) {
        return res.status(403).json({ error: 'Dieses Konto ist nur für den Vertretungsplan freigeschaltet.' });
      }
      const isVpOnly = vpOnlySession || account?.vpOnly === true;
      if (!isVpOnly && requiresPersonalPin(account)) {
        return res.status(403).json({ code: 'PIN_REQUIRED', error: 'Bitte lege zuerst deine persönliche PIN fest.' });
      }
      if (!accountClass) accountClass = String(account?.className || '');
      const accountFeatures = (await dbIsAdmin(username)) ? allFeaturesEnabled() : (account.features ?? resolveUserFeatures(null, { vpOnly: isVpOnly }));
      if (!accountFeatures.vp) {
        return res.status(403).json({ code: 'FEATURE_DISABLED', error: 'Der Vertretungsplan ist für dieses Konto deaktiviert.' });
      }
      const rooms = await get_free_rooms_for_date(date, hour);
      if (!rooms) return res.status(404).json({ error: 'Für dieses Datum sind keine Raumdaten verfügbar.' });
      const roomsByHour: Record<number, number[]> = { [hour]: rooms };
      let plan: unknown = null;
      try {
        plan = await get_room_plan_for_page(date, false);
      } catch {
        plan = null;
      }
      if (plan) {
        for (let period = hour + 1; period <= 8; period += 1) {
          roomsByHour[period] = get_free_rooms_cached(date, period, plan);
        }
      } else {
        for (let period = hour + 1; period <= 8; period += 1) {
          const cached = get_free_rooms_from_cache(date, period);
          if (cached) roomsByHour[period] = cached;
        }
      }
      let nextLessonClass = accountClass;
      let nextLessonFilter: { subjectKeys?: Set<string>; courseIds?: Set<string> } = {};
      if (plan) {
        if (isVpOnly) {
          const userKey = username.toLocaleLowerCase().replace(/[^\p{L}\p{N}_-]/gu, '') || 'user';
          nextLessonClass = requestCookieValue(req.headers.cookie, `selected_class_${userKey}`)
            || requestCookieValue(req.headers.cookie, 'selected_class')
            || accountClass;
          const subjectKeys = await dbGetVpSubjectKeys(username, nextLessonClass);
          nextLessonFilter = { subjectKeys: new Set(subjectKeys ?? []) };
        } else {
          const userCourses = Array.isArray(account?.courses)
            ? account.courses.map((value: unknown) => String(value ?? '').trim()).filter(Boolean)
            : [];
          nextLessonFilter = { courseIds: new Set(userCourses) };
        }
      }
      const details = buildFreeRoomDetails({
        freeRoomsByHour: roomsByHour,
        selectedPeriod: hour,
        categories: roomCategorySetsFromEnv(process.env),
        nextLessonRooms: findClassLessonRoomsInPlan(plan, nextLessonClass, hour + 1, nextLessonFilter),
      });
      res.setHeader('Cache-Control', 'private, max-age=30, stale-while-revalidate=60');
      res.setHeader('Vary', 'Cookie');
      res.json({ rooms: details.map(detail => String(detail.room)), details });
    } catch (err) { console.error('Free rooms fetch failed:', err); res.status(502).json({ error: 'Service unreachable.' }); }
  });

  // Daily VP schedule for the shared daily overview (calendar sessions and VP-only sessions).
  app.get('/api/vp-day', async (req, res) => {
    const date = String(req.query.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ error: 'Ungültiges Datum.' });
    }
    let username = '';
    let vpOnlySession = false;
    for (const candidate of cookieTokens(req)) {
      const calendarUser = await getSessionUsername(candidate);
      if (calendarUser) {
        const calendarAccount = await dbGetUser(calendarUser);
        if (calendarAccount && calendarAccount.status !== 'BLOCKED' && calendarAccount.status !== 'VP_ONLY') { username = calendarUser; break; }
      }
      const vpOnlyUser = await getVpOnlySessionUsername(candidate);
      if (vpOnlyUser) { username = vpOnlyUser; vpOnlySession = true; break; }
    }
    if (!username) return res.status(401).json({ error: 'Nicht authentifiziert (Session-Token fehlt).' });
    try {
      const user = await dbGetUser(username);
      if (!user || user.status === 'BLOCKED') {
        return res.status(403).json({ error: 'Dein Konto wurde gesperrt.' });
      }
      if (user.status === 'VP_ONLY' && !vpOnlySession) {
        return res.status(403).json({ error: 'Dieses Konto ist nur für den Vertretungsplan freigeschaltet.' });
      }
      const isVpOnly = vpOnlySession || user.vpOnly === true;
      if (!isVpOnly && requiresPersonalPin(user)) {
        return res.status(403).json({ code: 'PIN_REQUIRED', error: 'Bitte lege zuerst deine persönliche PIN fest.' });
      }
      const vpFeatures = (await dbIsAdmin(username)) ? allFeaturesEnabled() : (user.features ?? resolveUserFeatures(null, { vpOnly: isVpOnly }));
      if (!vpFeatures.vp) {
        return res.status(403).json({ code: 'FEATURE_DISABLED', error: 'Der Vertretungsplan ist für dieses Konto deaktiviert.' });
      }
      const accountClass = String(user?.className || '').trim();
      const plans = await get_week_plans_for_page(monday(date));
      const plan = (plans.get(date) ?? null) as Record<string, any> | null;
      const classes = Object.keys(plan?.klassen ?? {});
      const normalized = accountClass.toLocaleLowerCase('de');
      let className = classes.find(name => name.toLocaleLowerCase('de') === normalized) ?? null;
      if (!className) {
        const grade = normalized.match(/^\s*(\d+)/)?.[1];
        const gradeClasses = grade ? classes.filter(name => new RegExp(`^${grade}(?:\\D|$)`, 'i').test(name)) : [];
        className = gradeClasses.find(name => name.toLowerCase() === `${grade}a`) ?? gradeClasses[0] ?? classes[0] ?? null;
      }
      const classItem = className ? plan?.klassen?.[className] : null;
      const rawStunden = classItem?.stunden ?? {};
      const userCourses = Array.isArray(user?.courses)
        ? user.courses.map((value: unknown) => String(value ?? '').trim()).filter(Boolean)
        : [];
      const storedSubjectKeys = className ? await dbGetVpSubjectKeys(username, className) : null;
      const subjectKeyFilter = new Set(storedSubjectKeys ?? []);
      const courseFilter = new Set(subjectKeyFilter.size ? [] : userCourses);
      let stunden: Record<string, unknown> = rawStunden;
      if ((subjectKeyFilter.size || courseFilter.size) && rawStunden && typeof rawStunden === 'object') {
        const filtered: Record<string, unknown> = {};
        for (const [period, entries] of Object.entries(rawStunden)) {
          if (!Array.isArray(entries)) continue;
          const matching = entries.filter((lesson: any) => {
            if (!lesson || typeof lesson !== 'object') return false;
            return subjectKeyFilter.size
              ? lessonMatchesSubjectKeys(lesson, subjectKeyFilter, classItem)
              : lessonMatchesCourseIds(lesson, courseFilter, classItem);
          });
          if (matching.length) filtered[period] = matching;
        }
        stunden = filtered;
      }
      const presetCookieName = `selected_plan_preset_${username.toLocaleLowerCase().replace(/[^\p{L}\p{N}_-]/gu, '') || 'user'}`;
      const activePresetName = requestCookieValue(req.headers.cookie, presetCookieName).trim();
      const subjectColors = className ? await dbGetVpSubjectColors(username, className, activePresetName) : {};
      res.json({
        className,
        subjectColors,
        plan: plan ? {
          zeitstempel: plan.zeitstempel ?? null,
          zeitplan: plan.zeitplan ?? null,
          zusatzinfo: plan.zusatzinfo ?? null,
          unterrichtsfrei: Boolean(plan.unterrichtsfrei)
            || (Array.isArray(plan.freieTage) && plan.freieTage.includes(date)),
          stunden,
          kurse: classItem?.kurse ?? {},
        } : null,
      });
    } catch (err) {
      console.error('VP-Tagesplan konnte nicht geladen werden:', err);
      res.status(502).json({ error: 'Der Stundenplan konnte nicht geladen werden.' });
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not Found' });
  });

  const clientRuntimeConfig = () => {
    const publicHostRaw = (process.env.HOST || '127.0.0.1').trim();
    const publicHost = (publicHostRaw === '0.0.0.0' || publicHostRaw === '::') ? '127.0.0.1' : publicHostRaw;
    const calendarPort = (process.env.CALLE_PORT || '3000').trim();
    const calendarFallback = `http://${publicHost}:${calendarPort}`;
    const preferred = (process.env.CALENDAR_PUBLIC_URL || '').trim();
    return {
      kalenderUrl: preferred || calendarFallback,
      vpEnabled,
      calendarEnabled,
      notifyEnabled,
      notesEnabled,
      converterEnabled,
      backgroundEnabled,
    };
  };
  const clientRuntimeConfigJson = () => JSON.stringify(clientRuntimeConfig())
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');

  if (process.env.NODE_ENV !== 'production') {
    if (converterEnabled) {
      const converterStateFile = path.join(process.cwd(), '.local-state', 'converter', 'state.json');
      if (!fs.existsSync(converterStateFile)) {
        try {
          const prepare = spawn(process.execPath, [
            '--import', 'tsx', path.join(process.cwd(), 'ops-ts', 'converter_runtime.ts'), '--prepare',
          ], { cwd: process.cwd(), detached: true, stdio: 'ignore' });
          prepare.on('error', () => undefined);
          prepare.unref();
        } catch (error) {
          console.warn('[Konverter] Vorbereitung im Entwicklungsmodus konnte nicht gestartet werden:', error);
        }
      }
    }
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
      plugins: [{
        name: 'calle-runtime-config',
        transformIndexHtml(html) {
          const script = `<script>window.__CALLE_RUNTIME_CONFIG__=${clientRuntimeConfigJson()};</script>`;
          return html.includes('</head>') ? html.replace('</head>', `${script}</head>`) : `${script}${html}`;
        },
      }],
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(precompressedStatic(distPath));
    app.use(express.static(distPath, {
      index: false,
      setHeaders(response, assetPath) {
        if (assetPath.includes(`${path.sep}assets${path.sep}`) && /-[A-Za-z0-9_-]{8,}\.(?:js|css|svg|png|woff2?)$/i.test(assetPath)) {
          response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          response.setHeader('Cache-Control', 'public, max-age=300');
        }
      },
    }));
    const indexHtmlPath = path.join(distPath, 'index.html');
    const indexHtmlTemplate = fs.readFileSync(indexHtmlPath, 'utf-8');
    app.get('*', (req, res) => {
      const probePath = req.path.toLowerCase();
      const sensitiveProbe = /(^|\/)(\.env|\.git|\.svn|\.htpasswd|\.ds_store)(\/|$)|\.(bak|zip|config|php|phpinfo)$|^\/(actuator|debug|server-status|server-info|phpinfo\.php|web\.config|id_rsa)(\/|$)/i.test(probePath);
      if (sensitiveProbe || probePath.includes('..')) {
        return res.status(404).type('text/plain').send('Nicht gefunden');
      }
      const isVpReactRoute = isVpReactPageRoute(req.path);
      const isAccountReactRoute = isAccountReactPageRoute(req.path);
      if (!['/', '/datenschutz', '/impressum', '/info'].includes(req.path) && !isVpReactRoute && !isAccountReactRoute
        && req.path.split('/').filter(Boolean).length > 1) {
        return res.status(404).type('text/plain').send('Nicht gefunden');
      }
      const parsedUiPrefs = readUiPreferencesFromCookieHeader(req.headers.cookie);
      const uiPrefs = parsedUiPrefs && uiPreferencesAllowedForPath(parsedUiPrefs, req.path) ? parsedUiPrefs : null;
      const uiAttributes = buildHtmlUiAttributes(uiPrefs);
      const themedHtmlTemplate = uiAttributes
        ? indexHtmlTemplate.replace(/<html([^>]*)>/i, `<html$1${uiAttributes}>`)
        : indexHtmlTemplate;
      const runtimeConfigScript = `<script nonce="${res.locals.scriptNonce}">window.__CALLE_RUNTIME_CONFIG__=${clientRuntimeConfigJson()};</script>`;
      const html = themedHtmlTemplate.includes('</head>')
        ? themedHtmlTemplate.replace('</head>', `${runtimeConfigScript}</head>`)
        : `${runtimeConfigScript}${themedHtmlTemplate}`;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    });
  }

  app.use((error: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(error);
    const typed = error as { status?: unknown };
    const status = typeof typed?.status === 'number' && typed.status >= 400 && typed.status < 500 ? typed.status : 500;
    if (status >= 500) console.error('[Server] Anfrage fehlgeschlagen:', error);
    if (req.path === '/api' || req.path.startsWith('/api/')) {
      const message = status === 413 ? 'Anfrage ist zu groß.' : status === 400 ? 'Ungültige Anfrage.' : status === 404 ? 'Not Found' : 'Interner Serverfehler.';
      res.status(status).json({ error: message });
      return;
    }
    res.status(status).type('text/plain').send(status === 500 ? 'Interner Serverfehler.' : 'Ungültige Anfrage.');
  });

  const server = app.listen(PORT, HOST, () => {
    console.log(`Server running on ${HOST}:${PORT}`);
    try {
      warm_free_room_caches_from_disk();
    } catch (error) {
      console.warn('[vp-data] Freie-Räume-Cache konnte nicht vorbereitet werden:', error);
    }
  });
  const notesPadUpgradeProxy = {
    handleUpgrade: (request: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer): boolean => {
      if (!notesEnabled) return false;
      const route = matchNotesPadRoute(request.url || '/');
      if (!route) return false;
      void (async () => {
        try {
          const access = await resolveNotesPadSession(request.headers.cookie, route.username);
          if (!access || socket.destroyed) return void socket.destroy();
          const sessionIds = await resolveNotesPadSessionIds(access);
          if (!sessionIds || socket.destroyed) {
            socket.destroy();
            return;
          }
          const queryIndex = route.targetPath.indexOf('?');
          const query = new URLSearchParams(queryIndex >= 0 ? route.targetPath.slice(queryIndex + 1) : '');
          const padId = (query.get('padId') || '').trim();
          const isReadOnlyPad = padId.startsWith('r.');
          const note = padId && !isReadOnlyPad ? await notesGetByPadId(padId) : null;
          const isOwner = access.kind === 'user' && Boolean(note && note.owner.toLowerCase() === access.username.toLowerCase());
          if (note?.editLocked && !isOwner && !isReadOnlyPad) {
            socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
            socket.destroy();
            return;
          }
          request.headers.cookie = injectEtherpadSessionCookie(request.headers.cookie, sessionIds);
          request.headers['x-proxy-path'] = route.prefix;
          if (note && !isReadOnlyPad && !isOwner) registerNotesPadNonOwnerSocket(note.etherpadPadId, socket);
          etherpadProxy.handleUpgrade(request, socket, head);
        } catch (error) {
          console.error('[NotesProxy] WebSocket:', error);
          socket.destroy();
        }
      })();
      return true;
    },
  };
  const upgradeProxies: Array<{ handleUpgrade: (request: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => boolean }> = [];
  if (vpEnabled || notifyEnabled) upgradeProxies.push(vpProxy);
  if (notifyEnabled) upgradeProxies.push(ntfyProxy);
  if (notesEnabled) upgradeProxies.push(notesPadUpgradeProxy);
  attachLocalProxyUpgrades(server, upgradeProxies, process.env.NODE_ENV === 'production');
}

startServer();
  const SESSION_COOKIE = CALENDAR_SESSION_COOKIE;
  const cookieSecure = (process.env.COOKIE_SECURE || 'true').toLowerCase() === 'true'
    || process.env.CALENDAR_PUBLIC_URL?.startsWith('https://');
  function resolveCookieDomain(): string {
    const configured = (process.env.COOKIE_DOMAIN || '').trim().replace(/^\./, '').toLowerCase();
    const hosts = ['CALENDAR_PUBLIC_URL'].map(name => {
      try {
        return new URL(process.env[name] || '').hostname.toLowerCase();
      } catch {
        return '';
      }
    });
    if (configured) {
      if (hosts.some(host => host && host !== configured && !host.endsWith(`.${configured}`))) {
        throw new Error('COOKIE_DOMAIN passt nicht zu den öffentlichen Kalender-/VP-URLs.');
      }
      return configured;
    }
    return '';
  }
  const cookieDomain = resolveCookieDomain();
  function cookieTokens(req: express.Request): string[] {
    return sessionTokensFromCookieHeader(req.headers.cookie);
  }
  function sessionCookie(token: string, maxAgeSeconds = 14 * 86400, domain = cookieDomain): string {
    return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Max-Age=${maxAgeSeconds}; Path=/; HttpOnly; SameSite=Lax${cookieSecure ? '; Secure' : ''}${domain ? `; Domain=${domain}` : ''}`;
  }
  function sessionCookies(token: string, maxAgeSeconds = 14 * 86400): string[] {
    const shared = sessionCookie(token, maxAgeSeconds);
    const cookies = cookieDomain ? [sessionCookie('', 0, ''), shared] : [shared];
    cookies.push(clearCookieFor(VP_SESSION_COOKIE, cookieSecure));
    if (cookieDomain) cookies.push(clearCookieFor(VP_SESSION_COOKIE, cookieSecure, cookieDomain));
    return cookies;
  }
