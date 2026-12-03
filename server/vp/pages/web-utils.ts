import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export type QueryValues = Record<string, readonly string[] | undefined>;

export const CALENDAR_PUBLIC_URL = (process.env.CALENDAR_PUBLIC_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
export const VERTRETUNGSPLAN_PUBLIC_URL = (process.env.VERTRETUNGSPLAN_PUBLIC_URL ?? 'http://127.0.0.1:8000').replace(/\/+$/, '');

export function safeHttpUrl(value: string): string {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : '#';
  } catch {
    return '#';
  }
}

export interface HtmlResponse {
  status: number;
  headers: Record<string, string | readonly string[]>;
  body: string;
}

export interface RedirectResponse {
  status: 303;
  headers: Record<string, string | readonly string[]>;
  body: '';
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

export function renderLegalLinks(): string {
  return '<nav class="legal-links" aria-label="Informationen und Rechtliches"><button type="button" class="legal-link" data-info-open>Info</button><a class="legal-link" href="/datenschutz">Datenschutzerklärung</a><a class="legal-link" href="/impressum">Impressum</a></nav>';
}

export function renderInfoPopup(options: {
  supportMail?: string;
  info?: { paragraphs: readonly string[]; supportPrefix: string; repository: string; license?: string };
  nonce?: string;
} = {}): string {
  const info = options.info ?? JSON.parse(readFileSync(resolve(process.cwd(), 'public/info.json'), 'utf8')) as {
    paragraphs: string[]; supportPrefix: string; repository: string; license?: string;
  };
  const nonce = options.nonce ?? createScriptNonce();
  const paragraphs = info.paragraphs.map(text => `<p>${escapeHtml(text)}</p>`).join('');
  const supportMail = options.supportMail ?? process.env.SUPPORT_MAIL ?? 'support@cal11.de';
  return `<dialog class="info-dialog" data-info-dialog aria-label="Info"><div class="info-head"><h2>Info</h2><button type="button" class="info-close" data-info-close aria-label="Schließen">✕</button></div><div class="info-content">${paragraphs}<p>${escapeHtml(info.supportPrefix)} ${escapeHtml(supportMail)}.</p><p><a href="${escapeHtml(info.repository)}" target="_blank" rel="noopener noreferrer">Quellcode auf GitHub</a></p><p>${escapeHtml(info.license ?? '')}</p><nav class="legal-links" aria-label="Rechtliches"><a class="legal-link" href="/datenschutz">Datenschutz</a><a class="legal-link" href="/impressum">Impressum</a></nav></div><button type="button" class="info-submit" data-info-close>Schließen</button></dialog><script nonce="${escapeHtml(nonce)}">(()=>{const dialog=document.querySelector('[data-info-dialog]');if(!dialog)return;document.querySelectorAll('[data-info-open]').forEach(button=>button.addEventListener('click',()=>{if(!dialog.open)dialog.showModal()}));dialog.querySelectorAll('[data-info-close]').forEach(button=>button.addEventListener('click',()=>dialog.close()));dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close()})})();</script>`;
}

export function renderThemeToggleButton(): string {
  return '<label class="theme-toggle"><input type="checkbox" data-theme-toggle aria-label="Dunkelmodus umschalten"><span class="theme-slider" aria-hidden="true"><svg class="theme-icon theme-icon--sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.42"></path></svg><svg class="theme-icon theme-icon--moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.99 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 20.99 12.79z"></path></svg></span></label>';
}

export const createScriptNonce = (): string => randomBytes(18).toString('base64url');

export const renderThemeScript = (nonce = createScriptNonce()): string => `<script nonce="${escapeHtml(nonce)}">
(() => {
 const name='vp_theme', root=document.documentElement;
 const toggles=document.querySelectorAll('[data-theme-toggle]');
 const preference=window.matchMedia('(prefers-color-scheme: dark)');
 const read=()=>{const match=document.cookie.split('; ').find(item=>item.startsWith(name+'='));return match?decodeURIComponent(match.split('=',2)[1]||''):''};
 const write=value=>{document.cookie=name+'='+encodeURIComponent(value)+'; Max-Age=31536000; Path=/; SameSite=Lax'};
 const apply=dark=>{root.setAttribute('data-theme',dark?'dark':'light');toggles.forEach(toggle=>toggle.checked=dark)};
 const saved=read();apply(saved==='dark'||(saved===''&&preference.matches));
 toggles.forEach(toggle=>toggle.addEventListener('change',()=>{write(toggle.checked?'dark':'light');apply(toggle.checked)}));
})();</script>`;

export const renderTodayMarkerScript = (nonce = createScriptNonce()): string => `<script nonce="${escapeHtml(nonce)}">(() => {
 const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'}).format(new Date());
 const update=()=>{const weekday=new Intl.DateTimeFormat('en-US',{timeZone:'Europe/Berlin',weekday:'short'}).format(new Date());document.querySelectorAll('[data-plan-date]').forEach(cell=>cell.classList.toggle('day-head--today',weekday!=='Sat'&&weekday!=='Sun'&&cell.dataset.planDate===today()))};
 update();window.setInterval(update,60000);document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')update()});window.addEventListener('focus',update);
})();</script>`;

export const SESSION_WATCH_SCRIPT = (nonce = createScriptNonce()) => `<script nonce="${escapeHtml(nonce)}">(() => {
 let checking=false;
 const check=async()=>{if(checking)return;checking=true;try{const response=await fetch('/api/session-status',{credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'}});const login=location.pathname==='/login';if(login&&response.ok)location.replace('/');else if(!login&&(response.status===401||response.status===403))location.replace('/login');else if(!login&&response.ok){const current=document.querySelector('.nav')?.dataset.sessionUser||'';const payload=await response.json().catch(()=>null);if(current&&payload?.username&&current.toLowerCase()!==String(payload.username).toLowerCase())location.reload()}}catch{}finally{checking=false}};
 const timer=window.setInterval(check,3000);window.addEventListener('focus',check);document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')check()});window.addEventListener('pagehide',()=>window.clearInterval(timer),{once:true});
})();</script>`;

export const COMMON_CSS = `
*,*::before,*::after{box-sizing:border-box}
:root{--background:#fff;--surface:#fff;--surface-muted:#f8f9fa;--primary:#e91e63;--primary-dark:#d81b60;--text:#0f172a;--muted:#64748b;--border:#cbd5e1;--changed-bg:#fee2e2;--changed-border:#fca5a5;--error-bg:#fff1f1;--error-text:#a40000;--good-bg:#dcfce7;--good-border:#86efac;--good-text:#166534;--medium-bg:#fef3c7;--medium-border:#fcd34d;--medium-text:#92400e;--bad-bg:#fee2e2;--bad-border:#fca5a5;--bad-text:#991b1b;--unknown-bg:#f1f5f9;--unknown-border:#cbd5e1;--unknown-text:#334155}
html[data-theme=dark]{color-scheme:dark;--background:#121212;--surface:#1e1e1e;--surface-muted:#181818;--text:#eee;--muted:#aaa;--border:#333}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;background:var(--background);color:var(--text);font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{width:min(1380px,calc(100% - 32px));flex:1 0 auto;margin:0 auto;padding:20px 0 32px}
.topbar{display:flex;flex-wrap:wrap;gap:14px;align-items:center;justify-content:space-between;margin-bottom:16px;position:sticky;top:0;z-index:30;background:var(--background);padding:12px 0}
.brand h1{margin:0 0 6px;font-size:clamp(1.25rem,2vw,1.65rem)}.brand p,.meta{color:var(--muted)}
.nav-wrap,.nav,.nav-group,.week-navigation,.class-message,.choice-grid,.room-grid,.legend{display:flex;gap:10px;align-items:center}
.nav{gap:12px}.nav-group{padding:4px;border:1px solid var(--border);border-radius:8px}.nav a,.nav button{padding:8px;color:var(--text);text-decoration:none}
.panel,.message,.result,.filter-card{margin:12px 0;padding:16px;background:var(--surface);border:1px solid var(--border);border-radius:8px}
.message--error,.notice{background:var(--error-bg);color:var(--error-text)}.empty,.muted{color:var(--muted)}
.choice-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr))}.choice-card{padding:14px;border:1px solid var(--border);border-radius:8px;color:var(--text);text-decoration:none}
.week-navigation{justify-content:space-between}.week-nav-button{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:46px;padding:8px;border:1px solid var(--border);border-radius:7px;background:var(--surface-muted);color:var(--text);text-decoration:none;font-weight:800}.week-nav-button--current{background:var(--primary);color:white}
.week-table-wrap{overflow:auto;background:var(--surface);border:1px solid var(--border);border-radius:8px}.week-table{width:100%;min-width:760px;border-collapse:collapse;table-layout:fixed}.week-table th,.week-table td{border:1px solid var(--border);padding:6px;vertical-align:top}.week-table thead th{background:var(--surface-muted)}.period-head{text-align:center;width:44px;background:var(--surface-muted)}.day-head-marker{display:flex;flex-direction:column;align-items:center}.day-head-marker small,.week-lesson span{color:var(--muted)}.week-empty{min-height:58px;display:grid;place-items:center;color:var(--muted)}.week-lesson{position:relative;margin-bottom:6px}.week-lesson summary{display:grid;gap:3px;min-height:58px;padding:7px;cursor:pointer;list-style:none}.week-lesson--changed summary{background:var(--changed-bg)}.popup-content{position:absolute;z-index:20;left:0;top:calc(100% + 6px);width:min(310px,calc(100vw - 32px));padding:14px;background:var(--surface);border:1px solid var(--border);border-radius:8px;box-shadow:0 8px 24px #0003}.popup-row{display:grid;grid-template-columns:78px 1fr;gap:10px;padding:7px 0;border-bottom:1px solid var(--border)}
.day-info-marker{position:absolute;top:4px;right:4px;z-index:3}.day-info-marker summary{width:16px;height:16px;padding:0;border:1px solid var(--border);border-radius:50%;text-align:center}.day-info-popup{max-height:320px;overflow:auto}.plan-placeholder--hidden{visibility:hidden}
.room-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(86px,1fr))}.room-card{padding:14px;text-align:center;border-radius:6px;font-weight:900}.room-card--good{background:var(--good-bg);color:var(--good-text)}.room-card--medium{background:var(--medium-bg);color:var(--medium-text)}.room-card--bad{background:var(--bad-bg);color:var(--bad-text)}.room-card--unknown{background:var(--unknown-bg)}
.theme-toggle{display:inline-flex}.legal-links{display:flex;gap:12px}.selected-week-label{margin-bottom:12px;color:var(--muted)}button,input,select{font:inherit}
@media(max-width:620px){main{width:calc(100% - 8px);padding:10px 0}.week-table{min-width:0}.week-table th,.week-table td{padding:3px}.period-head{width:26px}.week-navigation{gap:5px}.week-nav-button{min-height:42px;padding:5px;font-size:.75rem}.week-lesson summary{min-height:42px;padding:4px}}
`;

export function defaultSchoolDate(now = new Date()): Date {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekday = date.getDay();
  if (weekday === 0) date.setDate(date.getDate() + 1);
  else if (weekday === 6) date.setDate(date.getDate() + 2);
  return date;
}

export function defaultSchoolWeekStart(now = new Date()): Date {
  const date = defaultSchoolDate(now);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return date;
}

export function parseDate(value?: string | null, now = new Date()): Date {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return defaultSchoolDate(now);
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date : defaultSchoolDate(now);
}

function isoWeekMonday(year: number, week: number): Date | null {
  if (!Number.isInteger(week) || week < 1 || week > 53) return null;
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const monday = new Date(jan4);
  monday.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7) + (week - 1) * 7);
  const check = isoWeek(monday);
  return check.year === year && check.week === week
    ? new Date(monday.getUTCFullYear(), monday.getUTCMonth(), monday.getUTCDate()) : null;
}

function isoWeek(date: Date): { year: number; week: number } {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const year = d.getUTCFullYear();
  const yearStart = new Date(Date.UTC(year, 0, 1));
  return { year, week: Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7) };
}

export function parseWeek(value?: string | null, now = new Date()): Date {
  const match = value?.match(/^(\d{4})-W(\d{2})$/);
  if (!match) return defaultSchoolWeekStart(now);
  return isoWeekMonday(Number(match[1]), Number(match[2])) ?? defaultSchoolWeekStart(now);
}

export function formatWeekValue(date: Date): string {
  const { year, week } = isoWeek(date);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

export function getAbWeekLabel(date: Date): string {
  return isoWeek(date).week % 2 === 0 ? '(A)' : '(B)';
}

export function parseHour(value?: string | null): number {
  const hour = Number.parseInt(value || '1', 10);
  return Number.isInteger(hour) && hour >= 1 && hour <= 8 ? hour : 1;
}

export function queryValue(query: QueryValues, name: string, fallback?: string): string | undefined {
  return query[name]?.[0] ?? fallback;
}

export function queryValues(query: QueryValues, name: string): string[] {
  return [...(query[name] ?? [])];
}

export function parseCookieHeader(header?: string | null): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    let value = part.slice(index + 1).trim();
    if (!name) continue;
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).replace(/\\"/g, '"');
    try { result[name] = decodeURIComponent(value); } catch { result[name] = value; }
  }
  return result;
}

export function cookieValues(header: string | null | undefined, name: string): string[] {
  const result: string[] = [];
  for (const part of (header ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key !== name || rest.length === 0) continue;
    let value = rest.join('=');
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).replace(/\\"/g, '"');
    try { value = decodeURIComponent(value); } catch { /* retain malformed legacy cookie */ }
    if (value && !result.includes(value)) result.push(value);
  }
  return result;
}

export function makeCookie(name: string, value: string, maxAge = 60 * 60 * 24 * 180, options: {
  httpOnly?: boolean; secure?: boolean; domain?: string;
} = {}): string {
  const safeName = name.replace(/[^!#$%&'*+.^_`|~0-9A-Za-z-]/g, '');
  if (!safeName) throw new Error('Invalid cookie name');
  const encodedValue = encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  const parts = [`${safeName}=${encodedValue}`, 'Path=/', `Max-Age=${Math.trunc(maxAge)}`, 'SameSite=Lax'];
  if (options.httpOnly) parts.push('HttpOnly');
  if (options.secure) parts.push('Secure');
  if (options.domain && /^[A-Za-z0-9.-]+$/.test(options.domain)) parts.push(`Domain=${options.domain}`);
  return parts.join('; ');
}

export function splitCookieList(value?: string | null): string[] {
  return value ? value.split(',').map(item => item.trim()).filter(Boolean) : [];
}

export function joinCookieList(values: readonly string[]): string {
  return values.join(',');
}

export function createCsrfToken(): string {
  return randomBytes(32).toString('base64url');
}

export function renderHtmlResponse(html: string, options: {
  path?: string; cookieHeaders?: readonly string[]; nonce?: string;
  legalFooter?: string; infoPopup?: string;
} = {}): HtmlResponse {
  const htmlPaths = new Set(['/', '/login', '/abos', '/lehrer', '/raeume', '/datenschutz', '/impressum', '/info']);
  const normalizedPath = options.path?.split('?', 1)[0];
  if (options.path !== undefined && (!normalizedPath || !htmlPaths.has(normalizedPath) || !isAllowedVpPath(normalizedPath))) {
    return notFoundResponse();
  }
  const nonce = options.nonce ?? randomBytes(18).toString('base64url');
  let body = html;
  if (body.includes('</body>')) {
    const legalUi = readFileSync(resolve(process.cwd(), 'public/legal-ui.css'), 'utf8');
    body = body.replace('</head>', `<style>${legalUi}</style></head>`);
    const footer = options.legalFooter ?? (body.includes('data-legal-footer')
      ? '' : `<footer class="legal-footer">${renderLegalLinks()}</footer>`);
    body = body.replace('</body>', `${footer}${options.infoPopup ?? renderInfoPopup({ nonce })}</body>`);
  }
  const legalPath = ['/datenschutz', '/info', '/impressum'].includes((options.path ?? '').split('?')[0]);
  if (body.includes('</body>') && !body.includes('/api/session-status') && !legalPath) {
    body = body.replace('</body>', `${SESSION_WATCH_SCRIPT(nonce)}</body>`);
  }
  body = body.replace(/(<script\b[^>]*\bnonce=")[^"]*"/gi, `$1${escapeHtml(nonce)}"`);
  body = body.replace(/<script\b(?![^>]*\bnonce=)/gi, `<script nonce="${escapeHtml(nonce)}"`);
  body = body.replace(/(<style\b[^>]*\bnonce=")[^"]*"/gi, `$1${escapeHtml(nonce)}"`);
  body = body.replace(/<style\b(?![^>]*\bnonce=)/gi, `<style nonce="${escapeHtml(nonce)}"`);
  const headers: Record<string, string | readonly string[]> = {
    'Content-Type': 'text/html; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': `default-src 'self'; style-src 'self' 'nonce-${nonce}'; script-src 'self' 'nonce-${nonce}'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`,
    'Cache-Control': 'no-store',
  };
  if (options.cookieHeaders?.length) headers['Set-Cookie'] = [...options.cookieHeaders];
  return { status: 200, headers, body };
}

export function notFoundResponse(): HtmlResponse {
  return {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Cache-Control': 'no-store',
    },
    body: 'Not Found',
  };
}

const VP_PUBLIC_PATHS = new Set([
  '/', '/login', '/logout', '/pin-aendern', '/abos', '/abos/test', '/lehrer',
  '/raeume', '/datenschutz', '/impressum', '/info', '/info/gelesen',
  '/api/session-status', '/api/plan-version', '/api/room-version',
]);

export function isAllowedVpPath(path: string): boolean {
  const normalized = path.split('?', 1)[0];
  if (normalized.includes('\\') || /%2f|%5c/i.test(normalized)) return false;
  if (normalized.split('/').some(segment => segment === '..' || segment.startsWith('.'))) return false;
  return VP_PUBLIC_PATHS.has(normalized);
}

export function renderVpHtmlResponse(path: string, html: string, options: {
  cookieHeaders?: readonly string[]; nonce?: string;
} = {}): HtmlResponse {
  const normalized = path.split('?', 1)[0];
  return renderHtmlResponse(html, { ...options, path: normalized });
}

export function redirectResponse(location: string, cookieHeaders: readonly string[] = []): RedirectResponse {
  if (/[\r\n]/.test(location)) throw new Error('Invalid redirect location');
  if (location.startsWith('//')) throw new Error('Protocol-relative redirects are not allowed');
  const headers: Record<string, string | readonly string[]> = { Location: location };
  if (cookieHeaders.length) headers['Set-Cookie'] = [...cookieHeaders];
  return { status: 303, headers, body: '' };
}

export function dateIso(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function formatDate(date: Date, withYear = false): string {
  return `${String(date.getDate()).padStart(2, '0')}.${String(date.getMonth() + 1).padStart(2, '0')}.${withYear ? `${date.getFullYear()}` : ''}`;
}

export function formatTimestamp(date: Date | string): string {
  if (typeof date === 'string') date = new Date(date);
  return `${formatDate(date, true)} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  next.setDate(next.getDate() + days);
  return next;
}

export function adjacentSchoolWeek(date: Date, weeks = 1): Date {
  const monday = addDays(date, -((date.getDay() + 6) % 7));
  return addDays(monday, weeks * 7);
}

export function schoolWeek(date: Date): Date {
  return adjacentSchoolWeek(date, 0);
}
