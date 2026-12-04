import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export type QueryValues = Record<string, readonly string[] | undefined>;

export const CALENDAR_PUBLIC_URL = (process.env.CALENDAR_PUBLIC_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
export const VERTRETUNGSPLAN_PUBLIC_URL = `${CALENDAR_PUBLIC_URL}/vp`;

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

export const SESSION_WATCH_SCRIPT = (nonce = createScriptNonce(), basePath = '') => `<script nonce="${escapeHtml(nonce)}">(() => {
 let checking=false;
 const check=async()=>{if(checking)return;checking=true;try{const response=await fetch('${basePath}/api/session-status',{credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'}});const login=location.pathname==='${basePath}/login';if(login&&response.ok)location.replace('${basePath}/');else if(!login&&(response.status===401||response.status===403))location.replace('${basePath}/login');else if(!login&&response.ok){const current=document.querySelector('.nav')?.dataset.sessionUser||'';const payload=await response.json().catch(()=>null);if(current&&payload?.username&&current.toLowerCase()!==String(payload.username).toLowerCase())location.reload()}}catch{}finally{checking=false}};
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

function renderCalleSidebar(path: string, html: string): string {
  const activeSection = path === '/abos' ? 'notifications'
    : ['/', '/lehrer', '/raeume'].includes(path) ? 'vp' : '';
  const pageLink = (href: string, label: string, icon: string, active = false) =>
    `<a class="calle-nav-link"${active ? ' aria-current="page"' : ''} href="${href}">${icon}<span>${label}</span></a>`;
  const calendarIcon = '<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><rect class="ink-f" x="3.5" y="4.5" width="17" height="16.5" rx="4"/><path class="ac-f" d="M3.5 8.5a4 4 0 0 1 4-4h9a4 4 0 0 1 4 4V10h-17V8.5Z"/><path class="ink" d="M8.2 2.5v2.8M15.8 2.5v2.8" stroke-width="2.2"/><path class="cut" d="M9.5 13v4M14.5 13v4" stroke-width="2.4"/></svg>';
  const planIcon = '<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><rect class="ink-f" x="3" y="3" width="8" height="8" rx="2.2"/><rect class="ac-f" x="13" y="3" width="8" height="8" rx="2.2"/><rect class="ink-f" x="3" y="13" width="8" height="8" rx="2.2"/><rect class="ink-f" x="13" y="13" width="8" height="8" rx="2.2" opacity=".45"/></svg>';
  const bellIcon = '<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><path class="ink-f" d="M18 10a6 6 0 0 0-12 0c0 5.5-2.5 7.5-2.5 7.5h17S18 15.5 18 10Z"/><path class="ink" d="M10 20.2a2.2 2.2 0 0 0 4 0" stroke-width="2.2"/><circle class="ac-f" cx="18.2" cy="5.8" r="3.4"/></svg>';
  const settingsIcon = '<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><rect class="ink-f" x="3" y="5" width="18" height="6" rx="3"/><circle class="cut-f" cx="8" cy="8" r="2"/><rect class="ac-f" x="3" y="13.5" width="18" height="6" rx="3"/><circle class="cut-f" cx="16" cy="16.5" r="2"/></svg>';
  const topLinks = [
    pageLink('../', 'Kalender', calendarIcon),
    pageLink('/', 'Vertretungsplan', planIcon, activeSection === 'vp'),
    pageLink('/abos', 'Benachrichtigungen', bellIcon, activeSection === 'notifications'),
    pageLink('../?settings=1', 'Einstellungen', settingsIcon),
  ].join('');
  const sectionNav = activeSection === 'vp'
    ? `<nav class="calle-section-nav" aria-label="Vertretungsplan">${pageLink('/', 'Klassen', '', path === '/')}${pageLink('/lehrer', 'Lehrkräfte', '', path === '/lehrer')}${pageLink('/raeume', 'Räume', '', path === '/raeume')}</nav>`
    : '';
  const username = html.match(/data-session-user="([^"]*)"/)?.[1] ?? '';
  const originalLogout = html.match(/<form\b[^>]*action="\/logout"[^>]*>[\s\S]*?<\/form>/i)?.[0] ?? '';
  const logoutToken = originalLogout.match(/name="csrf_token"\s+value="([^"]*)"/i)?.[1];
  const logout = logoutToken
    ? `<form method="post" action="/logout"><input type="hidden" name="csrf_token" value="${logoutToken}"><button type="submit" class="calle-logout" aria-label="Abmelden" title="Abmelden"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect class="ink-f" x="3.5" y="3.5" width="10" height="17" rx="3"/><path class="ac" d="m16.5 16 4-4-4-4M20 12h-9.5" stroke-width="2.4"/></svg></button></form>`
    : '';
  const logo = CALLE_LOGO_SVG;
  return `<div class="calle-app-shell"><aside class="calle-sidebar"><div class="calle-wordmark">${logo}</div><nav aria-label="Hauptnavigation">${topLinks}</nav><div class="calle-user-bar"><a class="calle-user-name" href="../?settings=1" title="Kontoeinstellungen">${username || 'Konto'}</a>${logout}</div></aside><div class="calle-main">${sectionNav}`;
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
  const htmlPaths = new Set(['/', '/login', '/abos', '/lehrer', '/raeume', '/datenschutz', '/impressum', '/info']);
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
      const shell = renderCalleSidebar(normalizedPath, body);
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
