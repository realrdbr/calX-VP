import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export type QueryValues = Record<string, readonly string[] | undefined>;

export const CALENDAR_PUBLIC_URL = (process.env.CALENDAR_PUBLIC_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
export const VERTRETUNGSPLAN_PUBLIC_URL = (process.env.VERTRETUNGSPLAN_PUBLIC_URL ?? `${CALENDAR_PUBLIC_URL}/vp`).replace(/\/+$/, '');

export function calendarUserUrl(username: string): string {
  try {
    const origin = new URL(CALENDAR_PUBLIC_URL).origin;
    return `${origin}/${encodeURIComponent(username)}/calendar`;
  } catch {
    return CALENDAR_PUBLIC_URL;
  }
}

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
  const supportMail = options.supportMail ?? process.env.SUPPORT_MAIL ?? 'support@calle.de';
  return `<dialog class="info-dialog" data-info-dialog aria-label="Info"><div class="info-head"><h2>Info</h2><button type="button" class="info-close" data-info-close aria-label="Schließen">✕</button></div><div class="info-content">${paragraphs}<p>${escapeHtml(info.supportPrefix)} ${escapeHtml(supportMail)}.</p><p><a href="${escapeHtml(info.repository)}" target="_blank" rel="noopener noreferrer">Quellcode auf GitHub</a></p><p>${escapeHtml(info.license ?? '')}</p><nav class="legal-links" aria-label="Rechtliches"><a class="legal-link" href="/datenschutz">Datenschutz</a><a class="legal-link" href="/impressum">Impressum</a></nav></div><button type="button" class="info-submit" data-info-close>Schließen</button></dialog><script nonce="${escapeHtml(nonce)}">(()=>{const dialog=document.querySelector('[data-info-dialog]');if(!dialog)return;document.querySelectorAll('[data-info-open]').forEach(button=>button.addEventListener('click',()=>{if(!dialog.open)dialog.showModal()}));dialog.querySelectorAll('[data-info-close]').forEach(button=>button.addEventListener('click',()=>dialog.close()));dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close()})})();</script>`;
}

export function renderThemeToggleButton(): string {
  return '<label class="theme-toggle"><input type="checkbox" data-theme-toggle aria-label="Dunkelmodus umschalten"><span class="theme-slider" aria-hidden="true"><svg class="theme-icon theme-icon--sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.42"></path></svg><svg class="theme-icon theme-icon--moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.99 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 20.99 12.79z"></path></svg></span></label>';
}

export interface VpNavigationOptions {
  active: 'classes' | 'teachers' | 'rooms' | 'notifications';
  sessionUsername?: string | null;
  csrfToken?: string | null;
  canChangePin?: boolean;
  isAdmin?: boolean;
  adminMode?: boolean;
  adminModeExpiresAt?: number | null;
  calendarUrl?: string;
  showCalendarLink?: boolean;
  pinModal?: string;
}

export function renderVpNavigation(options: VpNavigationOptions): string {
  const showCalendarLink = options.showCalendarLink ?? process.env.CALENDAR_APP_ENABLED !== 'false';
  const canChangePin = Boolean(options.canChangePin && options.csrfToken);
  const calendarUrl = options.calendarUrl
    ?? (options.sessionUsername ? calendarUserUrl(options.sessionUsername) : CALENDAR_PUBLIC_URL);
  const logout = options.csrfToken
    ? `<form class="logout-form" method="post" action="/logout"><input type="hidden" name="csrf_token" value="${escapeHtml(options.csrfToken)}"><button type="submit">Abmelden</button></form>`
    : '';
  const pinAction = canChangePin
    ? '<button type="button" data-pin-modal-open>PIN ändern</button>'
    : '';
  const admin = options.isAdmin && options.csrfToken
    ? options.adminMode
      ? {
        action: `<form class="admin-mode-form" method="post" action="/admin-mode/exit" data-admin-mode-exit><input type="hidden" name="csrf_token" value="${escapeHtml(options.csrfToken)}"><button class="nav-button nav-button--admin-active" type="submit"><span data-admin-countdown data-admin-expires-at="${Number.isSafeInteger(options.adminModeExpiresAt) ? options.adminModeExpiresAt : ''}">Admin: --:--</span></button></form>`,
        settings: showCalendarLink
          ? `<a class="nav-button" href="${escapeHtml(safeHttpUrl(`${calendarUrl}?admin=1`))}">Admin-Einstellungen</a>`
          : '',
      }
      : {
        action: '<button class="nav-button" type="button" data-admin-open>Admin</button>',
        settings: '',
      }
    : undefined;
  const adminDialog = options.isAdmin && options.csrfToken && !options.adminMode
    ? `<dialog class="admin-mode-dialog" data-admin-dialog><form method="post" action="/admin-mode/unlock"><div class="admin-mode-dialog-head"><h2>Adminmodus</h2><button class="admin-mode-dialog-close" type="button" data-admin-close aria-label="Schließen">×</button></div><p>Bestätige deine Administratorberechtigung.</p><input type="hidden" name="csrf_token" value="${escapeHtml(options.csrfToken)}"><label>Admin-Passwort<input name="admin_password" type="password" autocomplete="current-password" maxlength="256" required autofocus></label><button type="submit">Anmelden</button></form></dialog>`
    : '';
  const accountAction = canChangePin
    ? pinAction
    : showCalendarLink ? `<a class="nav-link nav-link--calendar" href="${escapeHtml(safeHttpUrl(calendarUrl))}">Kalender</a>` : '';
  const adminActions = admin ? `${admin.action}${admin.settings}` : '';
  return `<nav class="nav" data-session-user="${escapeHtml(options.sessionUsername ?? '')}"><div class="nav-group nav-group--actions">${adminActions}${accountAction}${logout}${renderThemeToggleButton()}</div></nav>${options.pinModal ?? ''}${adminDialog}`;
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
 document.querySelectorAll('details.mobile-nav,details.vp-nav-more').forEach(menu=>document.addEventListener('click',event=>{if(menu.open&&!menu.contains(event.target))menu.open=false}));
 const adminDialog=document.querySelector('[data-admin-dialog]');
 document.querySelectorAll('[data-admin-open]').forEach(button=>button.addEventListener('click',()=>adminDialog?.showModal()));
 document.querySelectorAll('[data-admin-close]').forEach(button=>button.addEventListener('click',()=>adminDialog?.close()));
 adminDialog?.addEventListener('click',event=>{if(event.target===adminDialog)adminDialog.close()});
 let adminExpiryReloaded=false;
 const updateAdminCountdown=()=>document.querySelectorAll('[data-admin-countdown]').forEach(label=>{const expiresAt=Number(label.dataset.adminExpiresAt);if(!Number.isFinite(expiresAt)||expiresAt<=0)return;const seconds=Math.max(0,Math.ceil((expiresAt-Date.now())/1000));label.textContent='Admin: '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');if(seconds===0&&!adminExpiryReloaded){adminExpiryReloaded=true;location.reload()}});
 updateAdminCountdown();const adminTimer=window.setInterval(updateAdminCountdown,1000);window.addEventListener('pagehide',()=>window.clearInterval(adminTimer),{once:true});
 const endAdminMode=async form=>{const csrf=form.querySelector('[name="csrf_token"]')?.value||'';const body='csrf_token='+encodeURIComponent(csrf);const response=await fetch(form.action,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/x-www-form-urlencoded'},body,keepalive:true});if(!response.ok)throw new Error('Adminmodus konnte nicht beendet werden')};
 document.querySelectorAll('form[data-admin-mode-exit]').forEach(form=>form.addEventListener('submit',event=>{event.preventDefault();endAdminMode(form).then(()=>location.reload()).catch(error=>{console.error(error);alert('Adminmodus konnte nicht beendet werden. Bitte erneut versuchen.')})}));
 document.addEventListener('click',event=>{const clicked=event.target instanceof Element?event.target:event.target?.parentElement;const link=clicked?.closest('a[href]');if(!link||link.target==='_blank'||link.hasAttribute('download'))return;const target=new URL(link.href,location.href);if(!/^https?:$/.test(target.protocol)||target.origin===location.origin)return;const form=document.querySelector('form[data-admin-mode-exit]');if(!form)return;event.preventDefault();endAdminMode(form).then(()=>location.assign(target.href)).catch(()=>alert('Adminmodus konnte nicht beendet werden. Bitte erneut versuchen.'))});
})();</script>`;

export const renderTodayMarkerScript = (nonce = createScriptNonce()): string => `<script nonce="${escapeHtml(nonce)}">(() => {
 const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'}).format(new Date());
 const update=()=>{const weekday=new Intl.DateTimeFormat('en-US',{timeZone:'Europe/Berlin',weekday:'short'}).format(new Date());document.querySelectorAll('[data-plan-date]').forEach(cell=>cell.classList.toggle('day-head--today',weekday!=='Sat'&&weekday!=='Sun'&&cell.dataset.planDate===today()))};
 update();window.setInterval(update,60000);document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')update()});window.addEventListener('focus',update);
})();</script>`;

export const SESSION_WATCH_SCRIPT = (nonce = createScriptNonce(), basePath = '') => `<script nonce="${escapeHtml(nonce)}">(() => {
 let checking=false;
 const check=async()=>{if(checking)return;checking=true;try{const response=await fetch('${basePath}/api/session-status',{credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'}});const login=location.pathname==='${basePath}/login';if(login&&response.ok)location.replace('${basePath}/');else if(!login&&(response.status===401||response.status===403))location.replace('${basePath}/login');else if(!login&&response.ok){const current=document.querySelector('.nav')?.dataset.sessionUser||'';const payload=await response.json().catch(()=>null);if(current&&payload?.username&&current.toLowerCase()!==String(payload.username).toLowerCase())location.reload()}}catch{}finally{checking=false}};
 const timer=window.setInterval(check,3000);window.addEventListener('focus',check);document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')check()});window.addEventListener('pagehide',()=>window.clearInterval(timer),{once:true});
})();</script>`;

export const COMMON_CSS = `
*, *::before, *::after { box-sizing: border-box; }
@view-transition { navigation: auto; }
::view-transition-old(page-dock) { animation: dock-page-exit .18s ease both; }
::view-transition-new(page-dock) { animation: dock-page-enter .34s cubic-bezier(.22, 1, .36, 1) both; }
@keyframes dock-page-exit { to { opacity: .7; transform: scale(.97); } }
@keyframes dock-page-enter { from { opacity: .65; transform: scale(.94); } to { opacity: 1; transform: scale(1); } }
:root {
    --background: #ffffff;
    --surface: #ffffff;
    --surface-muted: #f8f9fa;
    --primary: #e91e63;
    --primary-dark: #d81b60;
    --text: #0f172a;
    --muted: #64748b;
    --border: #cbd5e1;
    --changed-bg: #fee2e2;
    --changed-border: #fca5a5;
    --cancelled-bg: #fef2f2;
    --error-bg: #fff1f1;
    --error-text: #a40000;
    --sss-bg: #ede9fe;
    --sss-border: #c4b5fd;
    --sss-text: #5b21b6;
    --good-bg: #dcfce7;
    --good-border: #86efac;
    --good-text: #166534;
    --medium-bg: #fef3c7;
    --medium-border: #fcd34d;
    --medium-text: #92400e;
    --bad-bg: #fee2e2;
    --bad-border: #fca5a5;
    --bad-text: #991b1b;
    --unknown-bg: #f1f5f9;
    --unknown-border: #cbd5e1;
    --unknown-text: #334155;
}

html[data-theme="system"] {
    color-scheme: light dark;
}

@media (prefers-color-scheme: dark) {
    html:not([data-theme="light"]) {
        --background: #121212;
        --surface: #1e1e1e;
        --surface-muted: #181818;
        --text: #eeeeee;
        --muted: #aaaaaa;
        --border: #333333;
        --error-bg: #3f1d1d;
        --error-text: #fecaca;
        --changed-bg: #4b1d1d;
        --changed-border: #7f1d1d;
        --sss-bg: #2e1065;
        --sss-border: #6d28d9;
        --sss-text: #ddd6fe;
        --good-bg: #052e16;
        --good-border: #14532d;
        --good-text: #bbf7d0;
        --medium-bg: #422006;
        --medium-border: #78350f;
        --medium-text: #fde68a;
        --bad-bg: #450a0a;
        --bad-border: #7f1d1d;
        --bad-text: #fecaca;
        --unknown-bg: #1f2937;
        --unknown-border: #4b5563;
        --unknown-text: #d1d5db;
    }
}

html[data-theme="dark"] {
    color-scheme: dark;
    --background: #121212;
    --surface: #1e1e1e;
    --surface-muted: #181818;
    --text: #eeeeee;
    --muted: #aaaaaa;
    --border: #333333;
    --error-bg: #3f1d1d;
    --error-text: #fecaca;
    --changed-bg: #4b1d1d;
    --changed-border: #7f1d1d;
    --sss-bg: #2e1065;
    --sss-border: #6d28d9;
    --sss-text: #ddd6fe;
    --good-bg: #052e16;
    --good-border: #14532d;
    --good-text: #bbf7d0;
    --medium-bg: #422006;
    --medium-border: #78350f;
    --medium-text: #fde68a;
    --bad-bg: #450a0a;
    --bad-border: #7f1d1d;
    --bad-text: #fecaca;
    --unknown-bg: #1f2937;
    --unknown-border: #4b5563;
    --unknown-text: #d1d5db;
}

html[data-theme="light"] {
    color-scheme: light;
}

* {
    box-sizing: border-box;
}

body {
    margin: 0;
    padding-bottom: 96px;
    min-height: 100vh;
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
    background: var(--background);
    color: var(--text);
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}

main {
    width: min(1380px, calc(100% - 32px));
    flex: 1 0 auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
    margin: 0 auto;
    padding: 20px 0 32px;
}

.topbar {
    display: flex;
    flex-wrap: nowrap;
    gap: 14px;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 0;
    position: sticky;
    top: 0;
    z-index: 30;
    background: var(--surface);
    padding: 12px 16px;
    border: 1px solid var(--border);
    border-radius: 12px;
    box-shadow: 0 4px 14px rgba(15, 23, 42, .06);
}

.brand {
    min-width: 0;
    flex: 1 1 auto;
}

.brand h1 {
    margin: 0 0 3px;
    color: var(--text);
    font-size: clamp(1.3rem, 2.2vw, 1.75rem);
    font-weight: 850;
    line-height: 1.2;
    letter-spacing: -0.02em;
}

.brand p {
    margin: 0;
    color: var(--muted);
}

.selected-week-label {
    margin: 0;
    color: var(--muted);
    font-size: .88rem;
}

.selected-week-label strong {
    color: var(--text);
}

.nav-wrap {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 6px;
    min-width: 0;
}

.nav-group {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--surface-muted);
}

.nav-group--actions {
    gap: 6px;
    background: var(--surface);
}

.admin-mode-form {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
}

.admin-mode-form { margin: 0; }
.nav .nav-button--admin-active,
.mobile-nav-actions .nav-button--admin-active {
border: 2px solid #e91e63 !important;
background: color-mix(in srgb, #e91e63 13%, var(--surface)) !important;
color: #ad1457 !important;
box-shadow: 0 0 0 2px color-mix(in srgb, #e91e63 20%, transparent) !important;
font-weight: 800 !important;
}
.admin-mode-dialog {
width: min(420px, calc(100% - 32px));
border: 1px solid var(--border);
border-radius: 16px;
padding: 22px;
background: var(--surface);
color: var(--text);
box-shadow: 0 24px 80px rgba(0,0,0,.3);
}
.admin-mode-dialog::backdrop { background: rgba(15,23,42,.58); backdrop-filter: blur(3px); }
.admin-mode-dialog form { display: grid; gap: 14px; }
.admin-mode-dialog-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.admin-mode-dialog h2, .admin-mode-dialog p { margin: 0; }
.admin-mode-dialog p { color: var(--muted); line-height: 1.5; }
.admin-mode-dialog-close { min-height: 36px !important; padding: 4px 10px !important; background: transparent !important; color: var(--text) !important; box-shadow: none !important; }

.nav-group > a,
.nav-group > .logout-form > .logout-button,
.nav-group > .nav-button {
    border-color: transparent !important;
}

.session-user-badge {
    display: inline-flex;
    align-items: center;
    min-height: 24px;
    max-width: min(100%, 280px);
    padding: 2px 8px;
    border: 0;
    border-radius: 999px;
    background: var(--surface-muted);
    color: var(--muted);
    font-size: .74rem;
    font-weight: 750;
    line-height: 1.15;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.session-user-identity {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    margin-top: 2px;
    color: var(--muted);
    font-size: .82rem;
    font-weight: 700;
}

.session-user-icon {
    display: block;
    width: 24px;
    height: 24px;
    fill: none;
    stroke: var(--text);
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
}

.nav {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    justify-content: flex-end;
}

.desktop-nav {
    flex-wrap: nowrap;
    align-items: center;
    gap: 4px;
    padding: 4px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--surface);
}

.desktop-nav .nav-group {
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
}

.mobile-nav {
    display: none;
    position: relative;
}

.mobile-header-theme-toggle {
    display: none;
}

.mobile-nav-trigger {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 48px;
    height: 48px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface);
    color: var(--text);
    cursor: pointer;
    list-style: none;
}

.mobile-nav-trigger::-webkit-details-marker {
    display: none;
}

.mobile-nav-trigger svg {
    width: 21px;
    height: 21px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
}

.mobile-nav-panel {
    position: absolute;
    z-index: 20;
    top: calc(100% + 8px);
    right: 0;
    width: min(280px, calc(100vw - 28px));
    padding: 8px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--surface);
    box-shadow: 0 12px 30px rgba(15, 23, 42, .18);
}

.mobile-nav-links,
.mobile-nav-actions {
    display: grid;
    gap: 4px;
}

.mobile-nav-links {
    grid-template-columns: 1fr;
}

.mobile-nav-actions {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    align-items: center;
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--border);
}

.mobile-nav-links a,
.mobile-nav-actions a,
.mobile-nav-actions button,
.mobile-nav-actions .logout-button {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 8px;
    width: 100%;
    min-height: 42px;
    padding: 8px 10px;
    border: 0 !important;
    border-radius: 6px;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: .92rem;
    font-weight: 700;
    text-decoration: none;
    white-space: nowrap;
}

.mobile-nav-links a.active {
    background: var(--primary);
    color: white;
}

.nav-link-icon {
    width: 16px;
    height: 16px;
    flex: 0 0 auto;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
}

.nav a,
.nav-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 36px;
    padding: 0 12px;
    border-radius: 7px;
    background: transparent;
    border: 1px solid var(--border);
    color: var(--text);
    text-decoration: none;
    font-size: .875rem;
    font-weight: 650;
    font-family: inherit;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
}

.theme-toggle {
    display: inline-flex;
    align-items: center;
    min-height: 36px;
    padding: 0;
    border-radius: 0;
    background: transparent;
    border: 0;
    color: var(--text);
    cursor: pointer;
    width: fit-content;
    max-width: fit-content;
    flex: 0 0 auto;
}

.theme-toggle input {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
}

.theme-slider {
    width: 56px;
    height: 28px;
    background: color-mix(in srgb, var(--primary) 10%, var(--surface));
    border: 0;
    border-radius: 999px !important;
    position: relative;
    display: grid;
    grid-template-columns: 1fr 1fr;
    place-items: center;
    overflow: hidden;
    transition: background 0.3s ease, border-color 0.3s ease;
}

.theme-slider::after {
    content: "";
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--primary);
    position: absolute;
    top: 4px;
    left: 5px;
    box-shadow: 0 3px 9px color-mix(in srgb, var(--primary) 35%, transparent);
    transition: transform 0.32s cubic-bezier(.22, 1, .36, 1);
}

.theme-toggle input:checked + .theme-slider {
    background: color-mix(in srgb, var(--primary) 18%, var(--surface));
    border-color: color-mix(in srgb, var(--primary) 45%, var(--border));
}

.theme-toggle input:checked + .theme-slider::after {
    transform: translateX(28px);
}

.theme-icon {
    width: 15px;
    height: 15px;
    z-index: 1;
    color: var(--muted);
    transition: color .25s ease, transform .32s cubic-bezier(.22, 1, .36, 1);
}

.theme-icon--sun {
    color: white;
}

.theme-toggle input:checked + .theme-slider .theme-icon--sun {
    color: var(--muted);
    transform: rotate(90deg);
}

.theme-toggle input:checked + .theme-slider .theme-icon--moon {
    color: white;
    transform: rotate(-12deg);
}

.theme-toggle:has(input:focus-visible) {
    outline: 3px solid color-mix(in srgb, var(--primary) 25%, transparent);
    outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
    .theme-slider,
    .theme-slider::after,
    .theme-icon {
        transition: none;
    }
}

.nav a.active {
    background: var(--primary);
    border-color: var(--primary);
    color: white;
}
.vp-bottom-nav,
.calendar-bottom-nav {
    view-transition-name: page-dock;
    position: fixed;
    z-index: 100;
    left: 50%;
    right: auto;
    bottom: calc(14px + env(safe-area-inset-bottom));
    transform: translateX(-50%);
    display: flex;
    align-items: stretch;
    justify-content: center;
    gap: 3px;
    width: max-content;
    max-width: calc(100vw - 24px);
    padding: 5px 7px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: color-mix(in srgb, var(--surface) 94%, transparent);
    box-shadow: 0 8px 26px rgba(15, 23, 42, .18);
    backdrop-filter: blur(14px);
}
.vp-nav-item,
.calendar-bottom-nav-item,
.vp-nav-more > summary {
    display: flex;
    flex: 0 1 72px;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    min-width: 56px;
    max-width: 92px;
    min-height: 48px;
    padding: 4px 5px;
    border: 1px solid transparent !important;
    border-radius: 999px !important;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: .68rem;
    font-weight: 700;
    line-height: 1.05;
    text-align: center;
    text-decoration: none;
    cursor: pointer;
    list-style: none;
    transition: color .18s ease, background-color .18s ease, border-color .18s ease, transform .18s ease, box-shadow .18s ease;
}
.vp-nav-item:hover,
.calendar-bottom-nav-item:hover,
.vp-nav-more > summary:hover {
    background: var(--surface-muted);
    color: var(--text);
    transform: translateY(-2px);
}
.vp-nav-item.active {
    border-color: var(--primary) !important;
    background: color-mix(in srgb, var(--primary) 12%, var(--surface));
    color: var(--primary-dark);
}
.vp-nav-admin,
.calendar-bottom-nav-admin {
    border-color: #e91e63 !important;
    background: color-mix(in srgb, #e91e63 8%, var(--surface)) !important;
    color: var(--primary-dark) !important;
}
html[data-theme="dark"] .vp-nav-admin { color: var(--primary-dark) !important; }
.calendar-bottom-nav-highlight {
    border-color: var(--primary) !important;
    background: color-mix(in srgb, var(--primary) 12%, var(--surface)) !important;
    color: var(--primary-dark) !important;
}
.vp-nav-item .nav-link-icon,
.calendar-bottom-nav-item svg,
.vp-nav-more > summary .nav-link-icon {
    width: 19px;
    height: 19px;
}
.vp-nav-admin-form {
    display: flex;
    flex: 0 0 82px;
    min-width: 0;
    width: 82px;
    margin: 0;
}
.vp-nav-admin-wrap { display: none; flex: 0 0 82px; width: 82px; }
.vp-nav-admin-wrap > .vp-nav-admin { flex: 0 0 82px; width: 100%; max-width: 82px; }
.nav-admin-more { display: flex; }
.vp-nav-admin-form .vp-nav-item { width: 100% !important; }
.vp-nav-admin-form .nav-button--admin-active {
    border: 1px solid #e91e63 !important;
    background: color-mix(in srgb, #e91e63 8%, var(--surface)) !important;
    color: var(--primary-dark) !important;
    box-shadow: none !important;
}
.vp-nav-admin-form .calendar-bottom-nav-admin { width: 100% !important; }
.vp-nav-admin-form [data-admin-countdown] {
    max-width: 100%;
    white-space: nowrap;
    overflow-wrap: normal;
    font-size: .59rem;
    font-variant-numeric: tabular-nums;
}
.vp-nav-more {
    position: relative;
    display: flex;
    flex: 0 1 72px;
    min-width: 56px;
    max-width: 92px;
}
.calendar-nav-more { position: relative; display: flex; flex: 0 1 72px; min-width: 56px; max-width: 92px; }
.calendar-nav-more > summary { cursor: pointer; }
.vp-nav-more > summary::-webkit-details-marker { display: none; }
.vp-nav-more-panel {
    position: absolute;
    right: 0;
    bottom: calc(100% + 10px);
    display: grid;
    gap: 6px;
    width: min(260px, calc(100vw - 24px));
    max-height: min(70vh, 500px);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 10px;
    border: 1px solid var(--border);
    border-radius: 14px;
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 14px 36px rgba(15, 23, 42, .22);
    backdrop-filter: blur(14px);
}
.vp-nav-more[open] > .vp-nav-more-panel,
.calendar-nav-more[open] > .vp-nav-more-panel {
    animation: nav-menu-enter .18s ease-out both;
}
@keyframes nav-menu-enter {
    from { opacity: 0; transform: translateY(8px) scale(.98); }
    to { opacity: 1; transform: translateY(0) scale(1); }
}
.nav-more-optional { display: flex; }
.nav-optional,
.vp-nav-optional { display: none; }
.nav-admin-more { display: flex; }
.vp-nav-menu-action,
.vp-nav-more-panel .logout-button {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 9px;
    width: 100% !important;
    min-height: 42px;
    padding: 8px 10px;
    border: 0 !important;
    border-radius: 8px;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-weight: 700;
    text-decoration: none;
    cursor: pointer;
}
.vp-nav-menu-action:hover,
.vp-nav-more-panel .logout-button:hover { background: var(--surface-muted) !important; }
.vp-nav-more-panel .nav-admin-more {
    border: 1px solid #e91e63;
    background: color-mix(in srgb, #e91e63 8%, var(--surface));
    color: var(--primary-dark);
}
@media (max-width: 620px) {
    .vp-bottom-nav,
    .calendar-bottom-nav {
        bottom: calc(12px + env(safe-area-inset-bottom));
        gap: 1px;
        padding: 4px 5px;
    }
    .vp-nav-item,
    .calendar-bottom-nav-item,
    .vp-nav-more > summary { min-height: 46px; padding-inline: 3px; font-size: .58rem; }
    .vp-nav-item .nav-link-icon,
    .calendar-bottom-nav-item svg,
    .vp-nav-more > summary .nav-link-icon { width: 18px; height: 18px; }
}
html[data-theme="dark"] .vp-nav-more-panel .nav-admin-more { color: var(--primary-dark); }
.vp-nav-more-panel .logout-form { margin: 0; }
.vp-nav-more-panel .theme-toggle { padding: 4px 8px; }
.calendar-bottom-nav .vp-nav-more-panel {
    right: 0;
    bottom: calc(100% + 10px);
}
.vp-nav-menu-action > svg,
.vp-nav-menu-action svg { width: 19px; height: 19px; flex: 0 0 19px; }

@media (min-width: 680px) {
    .nav-optional--teachers,
    .vp-nav-optional--teachers { display: flex; }
    .nav-more-optional--teachers,
    .vp-nav-menu-optional--teachers { display: none; }
}
@media (min-width: 830px) {
    .nav-optional--rooms,
    .vp-nav-optional--rooms { display: flex; }
    .nav-more-optional--rooms,
    .vp-nav-menu-optional--rooms { display: none; }
}
@media (min-width: 990px) {
    .nav-optional--notifications,
    .vp-nav-optional--notifications { display: flex; }
    .nav-more-optional--notifications,
    .vp-nav-menu-optional--notifications { display: none; }
}
@media (min-width: 760px) {
    .vp-nav-admin-wrap { display: flex; }
    .nav-admin-more { display: none; }
}
@media (prefers-reduced-motion: reduce) {
    .vp-nav-item,
    .calendar-bottom-nav-item,
    .vp-nav-more-panel { transition: none !important; animation: none !important; }
    ::view-transition-old(page-dock),
    ::view-transition-new(page-dock) { animation: none !important; }
}
.nav-link--calendar,
.logout-button {
    gap: 7px;
}

.week-nav-icon {
    display: block;
    width: 22px;
    height: 22px;
    flex: 0 0 22px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
}
.nav-link--calendar {
    color: var(--text) !important;
    font-weight: 800 !important;
}
.nav-link--calendar:hover,
.logout-button:hover {
    background: color-mix(in srgb, var(--primary) 9%, var(--surface)) !important;
    border-color: color-mix(in srgb, var(--primary) 35%, var(--border)) !important;
    color: var(--text) !important;
}
.nav-button:hover,
.nav a:hover {
    border-color: color-mix(in srgb, var(--primary) 35%, var(--border));
}
.pin-modal {
    position: fixed;
    inset: 0;
    margin: auto;
    width: min(420px, calc(100vw - 24px));
    max-height: calc(100dvh - 24px);
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--surface);
    color: var(--text);
    overflow: auto;
}
.pin-modal::backdrop { background: rgba(15, 23, 42, .55); }
.pin-modal-card { display:grid; gap:12px; padding:16px; }
.pin-modal-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; }
.pin-modal-head span { display:block; margin-bottom:3px; color:var(--muted); font-size:.72rem; font-weight:750; text-transform:uppercase; letter-spacing:.04em; }
.pin-modal-head h2 { margin:0; font-size:1.15rem; }
.pin-modal-close { width:32px; height:32px; min-height:32px; padding:0; border:1px solid var(--border); border-radius:6px; background:var(--surface-muted); color:var(--text); font:inherit; font-size:1.15rem; cursor:pointer; }
.pin-modal label { display:grid; gap:6px; font-weight:700; }
.pin-modal input { min-height:40px; border:1px solid var(--border); border-radius:8px; padding:7px 10px; background:var(--background); color:var(--text); font:inherit; }
.pin-modal button[type="submit"] { min-height:40px; border:0; border-radius:8px; padding:8px 14px; background:var(--primary); color:white; font:inherit; font-weight:800; cursor:pointer; }
.pin-modal-notice { margin:0; padding:10px 12px; border-radius:8px; background:var(--error-bg); color:var(--error-text); }
.pin-modal-notice.success { background:var(--good-bg); color:var(--good-text); }
.logout-form { margin:0; }
.logout-button { min-height:36px !important; height:36px !important; padding:0 12px !important; border:1px solid var(--border) !important; border-radius:6px !important; background:var(--surface) !important; color:var(--text) !important; font-size:.875rem !important; font-weight:650 !important; box-shadow:none !important; }
.logout-button { min-width:0; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.logout-button:hover { border-color:var(--bad-border) !important; color:var(--bad-text) !important; }
.class-select-label { display:grid; gap:4px; min-width:180px; color:var(--muted); font-size:.75rem; font-weight:700; }
.class-select { min-height:36px; padding:6px 32px 6px 10px; border:1px solid var(--border); border-radius:6px; background:var(--surface); color:var(--text); font:inherit; font-size:.875rem; font-weight:650; }
.class-select:focus { outline:3px solid color-mix(in srgb, var(--primary) 20%, transparent); border-color:var(--primary); }

.panel {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: end;
    justify-content: space-between;
    padding: 16px;
    margin: 0;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
}

.room-toolbar { margin-bottom: 0; }

.form-row {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: end;
}

label {
    display: grid;
    gap: 7px;
    color: var(--muted);
    font-weight: 700;
}

input,
select,
button {
    height: 38px;
    border-radius: 6px;
    font: inherit;
}

input,
select {
    border: 1px solid var(--border);
    padding: 0 12px;
    background: var(--surface);
    color: var(--text);
}

button:not(.theme-toggle),
.button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 38px;
    border: 0;
    border-radius: 6px;
    padding: 0 18px;
    background: var(--primary);
    color: white;
    cursor: pointer;
    font: inherit;
    font-weight: 650;
    text-decoration: none;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

button:not(.theme-toggle):hover,
.button:hover {
    background: var(--primary-dark);
}

.theme-toggle:hover {
    border-color: var(--primary);
}

.meta {
    color: var(--muted);
    font-size: 0.95rem;
}

.message {
    padding: 14px 16px;
    margin: 0;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
}

.message h2 {
    margin: 0 0 8px;
}

.message p {
    margin: 0;
    color: var(--muted);
}

.message--error {
    background: var(--error-bg);
    color: var(--error-text);
    border-color: #ffc9c9;
}

.empty {
    margin: 0;
    padding: 20px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    color: var(--muted);
}

.choice-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(88px, 1fr));
    gap: 8px;
}

.choice-card {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    padding: 8px 10px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 6px;
    color: var(--text);
    text-decoration: none;
    font-weight: 700;
}

.choice-card:hover {
    border-color: var(--primary);
    color: var(--primary);
}

@media (max-width: 900px) {
    main {
        width: min(100% - 24px, 820px);
        padding: 24px 0;
    }

    .topbar {
        align-items: stretch;
        padding-inline: 8px;
        flex-wrap: nowrap;
        gap: 10px;
    }

    .brand {
        width: auto;
        min-width: 0;
        flex: 1 1 auto;
        order: 2;
    }

    .nav-wrap {
        width: auto;
        align-items: center;
        flex: 0 0 auto;
        flex-direction: row;
        margin: 0;
        order: 1;
        gap: 10px;
    }

    .mobile-header-theme-toggle {
        display: block;
        order: 3;
    }

    .mobile-header-theme-toggle .theme-toggle {
        min-height: 44px;
    }

    .mobile-header-theme-toggle .theme-slider {
        width: 76px;
        height: 38px;
    }

    .mobile-header-theme-toggle .theme-slider::after {
        width: 26px;
        height: 26px;
        top: 6px;
        left: 6px;
    }

    .mobile-header-theme-toggle .theme-toggle input:checked + .theme-slider::after {
        transform: translateX(36px);
    }

    .mobile-header-theme-toggle .theme-icon {
        width: 20px;
        height: 20px;
    }

    .session-user-badge {
        justify-self: start;
        max-width: 100%;
        width: fit-content;
    }

    .desktop-nav { display: none; }
    .mobile-nav {
        display: block;
        width: 48px;
    }

    .mobile-nav-panel {
        left: 0;
        right: auto;
        transform: none;
    }

    .panel {
        align-items: stretch;
    }

    .form-row {
        width: 100%;
        display: grid;
        grid-template-columns: 1fr 1fr auto;
    }
}

@media (max-width: 620px) {
    body { padding-bottom: calc(82px + env(safe-area-inset-bottom)); }
    .vp-nav-admin-form [data-admin-countdown] { font-size: .53rem; }
    main {
        width: min(100% - 18px, 520px);
        padding: 18px 0;
    }

    .brand h1 {
        font-size: 2rem;
    }

    .form-row {
        grid-template-columns: 1fr;
    }

    label,
    input,
    select,
    button,
    .button {
        width: 100%;
    }

    label.theme-toggle {
        width: fit-content;
        max-width: fit-content;
    }

    .nav-group--actions > label.theme-toggle {
        width: fit-content;
        max-width: fit-content;
        justify-content: center;
        justify-self: start;
    }

    .panel {
        padding: 16px;
    }

    .panel, .settings-card, .settings-shell, .settings-grid, .field-grid,
    .time-tabs, .calendar-row, .category-schedule, .nav, .nav > * {
        min-width: 0;
        max-width: 100%;
    }

    .day-before-toggle { display:flex; align-items:center; gap:6px; min-width:0; font-size:.72rem; white-space:normal; }
    .day-before-toggle input { flex:0 0 auto; width:16px; height:16px; }

    .choice-grid {
        grid-template-columns: repeat(auto-fill, minmax(76px, 1fr));
        gap: 10px;
    }
}
`;

const CALLE_SHELL_CSS = `
.calle-app-shell{--shell-bg:#f4f4f6;--shell-surface:#fff;--shell-field:#f0f0f3;--shell-line:#dcdce3;--shell-text:#18181b;--shell-muted:#6b6b78;--shell-pink:#f42b6a;display:flex;width:100%;min-height:100vh;background:var(--shell-bg);color:var(--shell-text);font-family:'Space Grotesk',system-ui,sans-serif}
html[data-theme=dark] .calle-app-shell{--shell-bg:#131317;--shell-surface:#1d1d22;--shell-field:#131317;--shell-line:#2c2c35;--shell-text:#fff;--shell-muted:#8a8a96;--shell-pink:#f42b6a}
.calle-sidebar{position:sticky;top:0;display:flex;flex:0 0 236px;flex-direction:column;gap:24px;height:100vh;padding:18px 14px 16px;border-right:1px solid var(--shell-line);background:var(--shell-surface)}
.calle-wordmark{display:flex;align-items:center;padding:2px 8px 20px}
.calle-wordmark svg{width:104px;height:43px;overflow:visible}
.calle-logo-ink{stroke:var(--shell-text)}
.calle-logo-sheet{fill:var(--shell-text);stroke:var(--shell-bg)}
.calle-logo-head{fill:var(--shell-pink);stroke:var(--shell-bg)}
.calle-logo-back{fill:#c81e57;stroke:var(--shell-bg)}
.calle-logo-fold{fill:#b4b4c2}
.calle-logo-mark{stroke:var(--shell-bg)}
.calle-sidebar nav{display:grid;gap:3px}
.calle-nav-link{--cut-c:var(--shell-bg);display:flex;min-height:44px;align-items:center;gap:10px;padding:0 14px;border:0;border-radius:999px;background:transparent;color:var(--shell-muted);text-align:left;text-decoration:none;font:inherit;font-size:14px;font-weight:600;transition:background .15s,color .15s}
.calle-nav-link:hover{--cut-c:var(--shell-field);background:var(--shell-field);color:var(--shell-text)}
.calle-nav-link[aria-current=page]{--cut-c:var(--shell-pink);background:var(--shell-pink);color:#fff}
.calle-nav-link svg{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.calle-nav-link .ink{stroke:currentColor;fill:none}
.calle-nav-link .ink-f{fill:currentColor;stroke:none}
.calle-nav-link .ac{stroke:var(--shell-pink);fill:none}
.calle-nav-link .ac-f{fill:var(--shell-pink);stroke:none}
.calle-nav-link .cut{stroke:var(--cut-c);fill:none}
.calle-nav-link .cut-f{fill:var(--cut-c);stroke:none}
.calle-nav-link[aria-current=page] .ac{stroke:#fff}
.calle-nav-link[aria-current=page] .ac-f{fill:#fff;opacity:.92}
.calle-sidebar .calle-user-bar{display:flex;align-items:center;gap:6px;margin-top:auto;padding:4px;border:1px solid var(--shell-line);border-radius:999px;background:var(--shell-surface)}
.calle-user-name{min-width:0;flex:1;overflow:hidden;padding:7px 10px;color:var(--shell-text);font-size:13px;font-weight:700;text-overflow:ellipsis;white-space:nowrap}
.calle-logout{width:34px;height:34px;display:grid;place-items:center;flex:none;border:0;border-radius:50%;background:var(--shell-field);color:var(--shell-muted);cursor:pointer}
.calle-logout:hover{background:#fde4ec;color:#9d174d}
.calle-logout svg{width:17px;height:17px}
.calle-main{display:flex;min-width:0;flex:1;flex-direction:column}
.calle-main>main{width:min(1380px,100%);min-width:0;margin:0 auto;padding:20px 24px 32px}
.calle-main .topbar{position:static;margin-bottom:16px;padding:0;background:transparent}
.calle-main .topbar .nav-group:first-child{display:none}
.calle-main .topbar .logout-form{display:none}
.calle-main .topbar .nav-group:last-child>form{display:none}
.calle-main .nav-wrap{margin-left:auto}
.calle-section-nav{display:flex;gap:6px;overflow-x:auto;padding:12px 24px 0}
.calle-section-nav .calle-nav-link{min-height:36px;padding:0 14px;font-size:13px}
.calle-app-dock{display:none}
@view-transition{navigation:auto}
::view-transition-old(root){animation:calle-page-out .18s ease both}
::view-transition-new(root){animation:calle-page-in .28s cubic-bezier(.22,1,.36,1) both}
@keyframes calle-page-out{to{opacity:0;transform:translateY(-4px)}}
@keyframes calle-page-in{from{opacity:0;transform:translateY(6px)}}
.calle-app-dock{display:none;view-transition-name:page-dock}
.calle-mobile-subnav{display:none}
@media(max-width:760px){
 .calle-sidebar{display:none}
 .calle-main{padding-bottom:86px}
 .calle-main>main{width:100%;padding:12px 10px 24px}
 .calle-section-nav{gap:4px;padding:10px 12px 0}
 .calle-section-nav .calle-nav-link{min-width:max-content;min-height:34px;padding:0 12px;font-size:12px}
 .calle-app-dock{position:fixed;z-index:35;right:12px;bottom:calc(10px + env(safe-area-inset-bottom));left:12px;display:flex;justify-content:space-around;gap:4px;padding:6px;border:1px solid var(--shell-line);border-radius:999px;background:color-mix(in srgb,var(--shell-surface) 94%,transparent);box-shadow:0 8px 28px #0002;backdrop-filter:blur(16px)}
 .calle-app-dock .calle-nav-link{min-width:54px;min-height:50px;flex:1;flex-direction:column;justify-content:center;gap:4px;padding:3px;border-radius:14px;font-size:10px}
 .calle-app-dock .calle-nav-link svg{width:18px;height:18px}
 .calle-app-dock .calle-nav-link[aria-current=page]{background:transparent;color:var(--shell-pink)}
 .calle-app-dock .calle-nav-link[aria-current=page] .ac{stroke:var(--shell-pink)}
 .calle-app-dock .calle-nav-link[aria-current=page] .ac-f{fill:var(--shell-pink)}
}
`;

export const CALLE_LOGO_SVG = '<svg viewBox="0 0 198 80" fill="none" aria-label="calle" role="img"><path class="calle-logo-ink" d="M44 40.5A13.25 13.25 0 1 0 44 57.5" stroke-width="7.5" stroke-linecap="round"/><circle class="calle-logo-ink" cx="70" cy="49" r="13.25" stroke-width="7.5"/><path class="calle-logo-ink" d="M83.25 35.75v26.5" stroke-width="7.5" stroke-linecap="round"/><rect class="calle-logo-back" x="101.5" y="17.5" width="40" height="53" rx="8.5" stroke-width="2"/><path class="calle-logo-sheet" d="M105.5 13h23a8.5 8.5 0 0 1 8.5 8.5V58l-8 8h-23.5a8.5 8.5 0 0 1-8.5-8.5v-36a8.5 8.5 0 0 1 8.5-8.5Z" stroke-width="2"/><path class="calle-logo-fold" d="M129 66v-5.5a2.5 2.5 0 0 1 2.5-2.5h5.5Z"/><path class="calle-logo-head" d="M97 21.5a8.5 8.5 0 0 1 8.5-8.5h23a8.5 8.5 0 0 1 8.5 8.5v3H97Z" stroke-width="2"/><rect class="calle-logo-sheet" x="105.5" y="7" width="4.8" height="9.5" rx="2.4" stroke-width="1.8"/><rect class="calle-logo-sheet" x="123.5" y="7" width="4.8" height="9.5" rx="2.4" stroke-width="1.8"/><path class="calle-logo-mark" d="M110.5 32.5V57M122.5 32.5V57" stroke-width="6.6" stroke-linecap="round"/><path class="calle-logo-ink" d="M149.5 49h25.75a13.25 13.25 0 1 0-3.25 9" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function renderCalleSidebar(path: string, html: string, basePath: string): string {
  const activeSection = path === '/abos' ? 'notifications'
    : ['/', '/lehrer', '/raeume'].includes(path) ? 'vp' : '';
  const pageLink = (href: string, label: string, icon: string, active = false) =>
    `<a class="calle-nav-link"${active ? ' aria-current="page"' : ''} href="${href}">${icon}<span>${label}</span></a>`;
  const usernamePrefix = basePath.match(/^\/([^/]+)\/vp(?:\/|$)/)?.[1];
  const publicOrigin = (() => {
    try { return new URL(CALENDAR_PUBLIC_URL).origin; } catch { return CALENDAR_PUBLIC_URL; }
  })();
  const calendarUrl = usernamePrefix
    ? `${publicOrigin}/${usernamePrefix}/calendar`
    : safeHttpUrl(CALENDAR_PUBLIC_URL);
  const showCalendarLink = process.env.CALENDAR_APP_ENABLED !== 'false';
  const showVpLink = process.env.VP_APP_ENABLED !== 'false';
  const baseFeatureEnabled = showCalendarLink || showVpLink;
  const showNotifyLink = baseFeatureEnabled && process.env.NOTIFY_APP_ENABLED !== 'false';
  const calendarIcon = '<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><rect class="ink-f" x="3.5" y="4.5" width="17" height="16.5" rx="4"/><path class="ac-f" d="M3.5 8.5a4 4 0 0 1 4-4h9a4 4 0 0 1 4 4V10h-17V8.5Z"/><path class="ink" d="M8.2 2.5v2.8M15.8 2.5v2.8" stroke-width="2.2"/><path class="cut" d="M9.5 13v4M14.5 13v4" stroke-width="2.4"/></svg>';
  const planIcon = '<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><rect class="ink-f" x="3" y="3" width="8" height="8" rx="2.2"/><rect class="ac-f" x="13" y="3" width="8" height="8" rx="2.2"/><rect class="ink-f" x="3" y="13" width="8" height="8" rx="2.2"/><rect class="ink-f" x="13" y="13" width="8" height="8" rx="2.2" opacity=".45"/></svg>';
  const bellIcon = '<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><path class="ink-f" d="M18 10a6 6 0 0 0-12 0c0 5.5-2.5 7.5-2.5 7.5h17S18 15.5 18 10Z"/><path class="ink" d="M10 20.2a2.2 2.2 0 0 0 4 0" stroke-width="2.2"/><circle class="ac-f" cx="18.2" cy="5.8" r="3.4"/></svg>';
  const settingsIcon = '<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><rect class="ink-f" x="3" y="5" width="18" height="6" rx="3"/><circle class="cut-f" cx="8" cy="8" r="2"/><rect class="ac-f" x="3" y="13.5" width="18" height="6" rx="3"/><circle class="cut-f" cx="16" cy="16.5" r="2"/></svg>';
  const topLinks = [
    ...(showCalendarLink ? [pageLink(calendarUrl, 'Kalender', calendarIcon)] : []),
    ...(showVpLink ? [pageLink('/', 'Vertretungsplan', planIcon, activeSection === 'vp')] : []),
    ...(showNotifyLink ? [pageLink('/abos', 'Benachrichtigungen', bellIcon, activeSection === 'notifications')] : []),
    ...(showCalendarLink ? [pageLink(`${calendarUrl}?settings=1`, 'Einstellungen', settingsIcon)] : []),
  ].join('');
  const sectionNav = activeSection === 'vp' && showVpLink
    ? `<nav class="calle-section-nav calle-subnav" aria-label="Vertretungsplan">${pageLink('/', 'Klassen', '', path === '/')}${pageLink('/lehrer', 'Lehrkräfte', '', path === '/lehrer')}${pageLink('/raeume', 'Räume', '', path === '/raeume')}</nav>`
    : '';
  const username = html.match(/data-session-user="([^"]*)"/)?.[1] ?? '';
  const originalLogout = html.match(/<form\b[^>]*action="\/logout"[^>]*>[\s\S]*?<\/form>/i)?.[0] ?? '';
  const logoutToken = originalLogout.match(/name="csrf_token"\s+value="([^"]*)"/i)?.[1];
  const logout = logoutToken
    ? `<form method="post" action="/logout"><input type="hidden" name="csrf_token" value="${logoutToken}"><button type="submit" class="calle-logout" aria-label="Abmelden" title="Abmelden"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect class="ink-f" x="3.5" y="3.5" width="10" height="17" rx="3"/><path class="ac" d="m16.5 16 4-4-4-4M20 12h-9.5" stroke-width="2.4"/></svg></button></form>`
    : '';
  const logo = CALLE_LOGO_SVG;
  const userName = showCalendarLink
    ? `<a class="calle-user-name" href="${calendarUrl}?settings=1" title="Kontoeinstellungen">${username || 'Konto'}</a>`
    : `<span class="calle-user-name">${username || 'Konto'}</span>`;
  return `<div class="calle-app-shell"><aside class="calle-sidebar"><div class="calle-wordmark">${logo}</div><nav aria-label="Hauptnavigation">${topLinks}</nav><div class="calle-user-bar">${userName}${logout}</div></aside><div class="calle-main">${sectionNav}`;
}

function prefixVpUrls(html: string, basePath: string): string {
  if (!basePath) return html;
  const prefixSegment = basePath.replace(/^\/+|\/+$/g, '');
  const rootScriptPath = new RegExp(`(["'])\\/(?!\\/)(?!${prefixSegment}(?:\\/|["']))`, 'g');
  return html
    .replace(/((?:href|src|action|poster|formaction|value|data-[\w-]+)=["'])\/(?!\/)/gi, `$1${basePath}/`)
    .replace(/url\((["']?)\/(?!\/)/gi, `url($1${basePath}/`)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, script => script.replace(rootScriptPath, `$1${basePath}/`));
}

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
  path?: string; cookieHeaders?: readonly string[]; nonce?: string; basePath?: string;
  legalFooter?: string; infoPopup?: string;
} = {}): HtmlResponse {
  const htmlPaths = new Set(['/', '/login', '/abos', '/abos/test', '/lehrer', '/raeume', '/datenschutz', '/impressum', '/info']);
  const normalizedPath = options.path?.split('?', 1)[0];
  if (options.path !== undefined && (!normalizedPath || !htmlPaths.has(normalizedPath) || !isAllowedVpPath(normalizedPath))) {
    return notFoundResponse();
  }
  const nonce = options.nonce ?? randomBytes(18).toString('base64url');
  const basePath = options.basePath?.replace(/\/+$/, '') ?? '';
  let body = html;
  if (body.includes('</body>')) {
    const legalUi = readFileSync(resolve(process.cwd(), 'public/legal-ui.css'), 'utf8');
    const shellStyle = basePath ? `<style>${CALLE_SHELL_CSS}</style>` : '';
    body = body.replace('</head>', `<style>${legalUi}</style>${shellStyle}</head>`);
    const shellPaths = new Set(['/', '/abos', '/lehrer', '/raeume']);
    if (basePath && normalizedPath && shellPaths.has(normalizedPath) && body.includes('class="topbar"')) {
      const shell = renderCalleSidebar(normalizedPath, body, basePath);
      body = body.replace(/<body([^>]*)>/i, `<body$1>${shell}`);
      body = body.replace(/<\/body>/i, '<nav class="calle-app-dock" aria-label="Schnellnavigation">' +
        `${shell.match(/<nav aria-label="Hauptnavigation">([\s\S]*?)<\/nav>/)?.[1] ?? ''}</nav></div></div></body>`);
    }
    const footer = options.legalFooter ?? (body.includes('data-legal-footer')
      ? '' : `<footer class="legal-footer">${renderLegalLinks()}</footer>`);
    body = body.replace('</body>', `${footer}${options.infoPopup ?? renderInfoPopup({ nonce })}</body>`);
  }
  const legalPath = ['/datenschutz', '/info', '/impressum'].includes((options.path ?? '').split('?')[0]);
  if (body.includes('</body>') && !body.includes('/api/session-status') && !legalPath) {
    body = body.replace('</body>', `${SESSION_WATCH_SCRIPT(nonce, basePath)}</body>`);
  }
  body = prefixVpUrls(body, basePath);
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
  cookieHeaders?: readonly string[]; nonce?: string; basePath?: string;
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
