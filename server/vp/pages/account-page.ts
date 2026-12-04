import type { NotifySettings, User } from '../types.ts';
import {
  CALENDAR_PUBLIC_URL, CALLE_LOGO_SVG, COMMON_CSS, createScriptNonce, escapeHtml,
  renderLegalLinks, renderThemeScript, renderThemeToggleButton, safeHttpUrl,
} from './web-utils.ts';

export interface SubjectOption { key: string; label: string }
export interface CalendarEventTypeOption { id: string; label: string }

export interface LoginOptions {
  username?: string;
  pinStep?: boolean;
  lockedSeconds?: number;
  calendarPublicUrl?: string;
  nonce?: string;
}

export interface SubscriptionOptions {
  saved?: boolean;
  error?: string | null;
  testSent?: boolean;
  canChangePin?: boolean;
  forcePinChange?: boolean;
  pinModalError?: string | null;
  pinModalChanged?: boolean;
  sessionUsername?: string | null;
  teacherOptions?: readonly string[];
  selectedTeachers?: readonly string[];
  calendarPublicUrl?: string;
  nonce?: string;
}

function layout(title: string, body: string, nonce: string): string {
  const mainClass = title.startsWith('Anmelden') || title === 'Vertretungsplan' ? ' class="login-root"' : '';
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="/icons/favicon.png" type="image/png"><title>${escapeHtml(title)}</title><style>${COMMON_CSS}
body{font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{width:min(1320px,calc(100% - 24px));min-height:100vh;margin:0 auto}
.topbar{max-width:none;padding:18px 14px 0}.brand{display:flex;flex-direction:column;gap:3px}.brand h1,.brand p{margin:0}.brand p{font-size:.85rem}
.panel{max-width:1040px;margin:18px auto 0;padding:0 14px 32px;border:0;background:transparent}.auth-card{max-width:440px;margin:8vh auto 0;display:grid;gap:20px;padding:24px;border:1px solid var(--border);border-radius:8px;background:var(--surface)}
.stack,.settings-shell,.settings-grid,.settings-card,.field-grid,.form-grid,.choice-list,.subject-list,.option-list{display:grid;gap:12px}.settings-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.settings-card{align-content:start;padding:16px;border:1px solid var(--border);border-radius:8px;background:var(--surface)}
.settings-card-header{display:flex;justify-content:space-between;align-items:center;gap:12px}.settings-card h2,.settings-card h3{margin:0}.settings-kicker{font-size:.72rem;text-transform:uppercase;color:var(--muted);font-weight:700}
.card-hint,.muted{color:var(--muted)}.form-grid{grid-template-columns:repeat(3,minmax(0,1fr));align-items:end}
.table-wrap{overflow:auto;border:1px solid var(--border)}table{width:100%;border-collapse:collapse;min-width:520px}th,td{padding:10px 12px;border-bottom:1px solid var(--border);text-align:left}
label{font-weight:700;display:grid;gap:6px}input,select{min-height:38px;max-width:100%;border:1px solid var(--border);border-radius:6px;padding:7px 10px;background:var(--background);color:var(--text);font:inherit}
input[type=checkbox]{width:18px;height:18px;min-height:auto;accent-color:var(--primary)}button:not(.theme-toggle){min-height:38px;border:1px solid var(--primary);border-radius:6px;padding:8px 14px;background:var(--primary);color:white;font:inherit;font-weight:650;cursor:pointer}
.notice{padding:12px 14px;border:1px solid transparent;border-radius:6px;background:var(--error-bg);color:var(--error-text)}.success{background:var(--good-bg);color:var(--good-text)}
.choice-pill,.chip{position:relative;display:flex;align-items:center;min-height:42px;border:1px solid var(--border);border-radius:6px;overflow:hidden}.choice-pill input,.chip input{position:absolute;inset:0;opacity:0;width:100%;height:100%;margin:0}.choice-pill span,.chip span{display:flex;align-items:center;width:100%;min-height:42px;padding:8px 12px}.choice-list,.subject-list,.option-list{grid-template-columns:repeat(auto-fit,minmax(140px,1fr))}
.time-tabs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:9px}.time-tab{display:grid;gap:5px;min-width:0;padding:10px;border:1px solid var(--border)}.time-label{font-size:.72rem;color:var(--muted)}.calendar-row{display:grid;grid-template-columns:minmax(125px,.8fr) minmax(240px,1.4fr);gap:10px;align-items:end}.category-schedule{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.subject-card,.section-group{display:grid;gap:12px;padding:14px;border:1px solid var(--border);border-radius:8px}.save-row{position:sticky;bottom:8px;display:flex;justify-content:flex-end;padding:8px;border:1px solid var(--border);background:var(--surface)}
.calendar-login{min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:space-between}.calendar-login-shell{width:calc(100% - 48px);max-width:432px;margin:auto;padding:32px 0;display:flex;flex-direction:column;align-items:center}.calendar-login-header{text-align:center}.login-product-logo{display:block;width:204px;height:84px;margin:0 auto 10px;color:var(--text)}.login-product-logo .calle-logo-ink{stroke:var(--text)}.login-product-logo .calle-logo-back{fill:#c81e57;stroke:var(--background)}.login-product-logo .calle-logo-sheet{fill:var(--text);stroke:var(--background)}.login-product-logo .calle-logo-head{fill:var(--primary);stroke:var(--background)}.login-product-logo .calle-logo-fold{fill:var(--border)}.login-product-logo .calle-logo-mark{stroke:var(--background)}.calendar-login-header h1{font-size:2rem}.calendar-login-form{width:100%;display:grid;gap:12px}.calendar-login-control{width:100%;height:52px;display:flex;align-items:center;padding:6px;border:1px solid var(--border);border-radius:12px}.calendar-login-control svg{width:18px;height:18px;margin:0 10px}.calendar-login-control input{flex:1;min-width:0;border:0;background:transparent}.calendar-login-control button{flex:0 0 auto}.calendar-login-back{background:transparent!important;color:var(--muted)!important}.login-switch,.calendar-login-header a{display:inline-flex;margin-top:12px;padding:8px 12px;border:1px solid var(--border);border-radius:8px;color:var(--text);text-decoration:none}.calendar-login-footer{width:100%;padding:16px 24px;border-top:1px solid var(--border);display:flex;justify-content:space-between;align-items:center}.login-lock-notice{padding:12px;background:var(--error-bg);color:var(--error-text)}
@media(max-width:760px){.settings-grid,.form-grid,.time-tabs{grid-template-columns:1fr}.panel{padding:0 10px 22px}.calendar-row{grid-template-columns:1fr}.calendar-login-footer{padding:16px 8px}}
</style></head><body><main${mainClass}>${body}</main>${renderThemeScript(nonce)}</body></html>`;
}

export function renderLogin(error?: string | null, options: LoginOptions = {}): string {
  const nonce = options.nonce ?? createScriptNonce();
  const username = options.username ?? '';
  const pinStep = options.pinStep ?? false;
  const lockedSeconds = Math.max(0, Math.trunc(options.lockedSeconds ?? 0));
  const notice = error && lockedSeconds <= 0 ? `<p class="notice">${escapeHtml(error)}</p>` : '';
  const disabled = lockedSeconds > 0 ? ' disabled' : '';
  const input = pinStep
    ? `<input type="hidden" name="stage" value="pin"><input type="hidden" name="username" value="${escapeHtml(username)}"><div class="calendar-login-control"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2"></rect><path d="M8 10V7a4 4 0 0 1 8 0v3"></path></svg><input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" autocomplete="current-password" aria-label="Vierstellige PIN für ${escapeHtml(username)}" placeholder="PIN für ${escapeHtml(username)}" required autofocus data-pin-input${disabled}><button type="submit" data-login-submit${disabled}>Entsperren <span aria-hidden="true">→</span></button></div><button class="calendar-login-back" type="submit" name="stage" value="restart" formnovalidate>‹ Anderen Benutzer verwenden</button>`
    : `<input type="hidden" name="stage" value="username"><div class="calendar-login-control"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.5"></circle><path d="M5 20a7 7 0 0 1 14 0"></path></svg><input name="username" value="${escapeHtml(username)}" autocomplete="username" placeholder="z.B. SophiaM" aria-label="Dein Benutzername" required minlength="3" maxlength="64" autofocus spellcheck="false" data-username-input${disabled}><button type="submit" data-login-submit${disabled}>Weiter <span aria-hidden="true">→</span></button></div>`;
  const lock = `<p class="login-lock-notice" data-lock-status role="status" aria-live="polite"${lockedSeconds > 0 ? '' : ' hidden'}>Zu viele Anmeldungen, versuche es in <span class="login-lock-time" data-lock-time></span> erneut</p>`;
  const form = `<form class="calendar-login-form" method="post" action="/login">${input}${lock}</form><script nonce="${escapeHtml(nonce)}">(()=>{const input=document.querySelector('[data-pin-input],[data-username-input]');if(input&&input.matches('[data-pin-input]'))input.addEventListener('input',()=>input.value=input.value.replace(/\\D/g,'').slice(0,4));let lockUntil=Date.now()+${lockedSeconds}*1000;const status=document.querySelector('[data-lock-status]'),time=document.querySelector('[data-lock-time]'),submit=document.querySelector('[data-login-submit]');const tick=()=>{if(!status)return;const remaining=Math.max(0,Math.ceil((lockUntil-Date.now())/1000));if(remaining){status.hidden=false;if(time)time.textContent=Math.floor(remaining/60)+':'+String(remaining%60).padStart(2,'0');if(input)input.disabled=true;if(submit)submit.disabled=true;setTimeout(tick,1000)}else{status.hidden=true;if(input)input.disabled=false;if(submit)submit.disabled=false}};if(lockUntil>Date.now())tick()})();</script>`;
  const url = safeHttpUrl(options.calendarPublicUrl ?? process.env.CALENDAR_PUBLIC_URL ?? CALENDAR_PUBLIC_URL);
  return layout('Vertretungsplan', `<div class="calendar-login"><section class="calendar-login-shell"><header class="calendar-login-header"><div class="login-product-logo">${CALLE_LOGO_SVG}</div><h1>Jahrgangskalender</h1></header>${notice}${form}<a class="login-switch" href="${escapeHtml(url)}">Zum Kalender</a></section><footer class="calendar-login-footer" data-legal-footer>${renderLegalLinks()}<a href="${escapeHtml(url)}">calle</a></footer></div>`, nonce);
}

function choiceCheckbox(name: string, value: string, label: string, checked: boolean): string {
  return `<label class="choice-pill"><input type="checkbox" name="${escapeHtml(name)}" value="${escapeHtml(value)}"${checked ? ' checked' : ''}><span>${escapeHtml(label)}</span></label>`;
}

export function renderSubscriptions(
  user: User,
  classOptions: readonly string[],
  selectedClasses: readonly string[],
  subjectOptionsByClass: Readonly<Record<string, readonly SubjectOption[]>>,
  selectedSubjectsByClass: Readonly<Record<string, ReadonlySet<string>>>,
  notifySettings: NotifySettings,
  calendarEventTypes: readonly CalendarEventTypeOption[],
  csrfToken: string,
  ntfyUrl: string,
  options: SubscriptionOptions = {},
): string {
  const nonce = options.nonce ?? createScriptNonce();
  const teacherOptions = options.teacherOptions ?? [];
  const selectedTeachers = options.selectedTeachers ?? [];
  let message = options.saved ? '<p class="notice success">Deine Auswahl wurde gespeichert.</p>' : '';
  if (options.testSent) message = '<p class="notice success">Die Testbenachrichtigung wurde gesendet.</p>';
  if (options.error) message = `<p class="notice">${escapeHtml(options.error)}</p>`;
  const firstClass = selectedClasses[0] ?? (classOptions.length && !selectedTeachers.length ? classOptions[0] : undefined);
  const hiddenClasses = classOptions.map(name => `<input type="checkbox" name="class_name" value="${escapeHtml(name)}" data-class-input hidden${selectedClasses.includes(name) ? ' checked' : ''}>`).join('');
  const subjectSections = classOptions.map(className => {
    const encoded = encodeURIComponent(className);
    const options = (subjectOptionsByClass[className] ?? []).map(option => choiceCheckbox(
      `subject__${encoded}`, option.key, option.label, selectedSubjectsByClass[className]?.has(option.key) ?? false,
    )).join('') || '<p class="muted">Für diese Klasse sind im aktuellen Plan noch keine Fächer vorhanden.</p>';
    return `<div class="subject-card" role="tabpanel" data-class-panel="${escapeHtml(className)}"${className === firstClass ? '' : ' hidden'}><h3>Unterrichtseinheiten · ${escapeHtml(className)}</h3><div class="subject-list">${options}</div></div>`;
  }).join('');
  const teacherPanel = teacherOptions.length
    ? `<div class="subject-card" role="tabpanel" data-teacher-panel hidden><h3>Unterrichtseinheiten · Lehrer</h3><p class="muted">Wähle aus, für welche Lehrkräfte du Benachrichtigungen erhalten möchtest.</p><div class="subject-list">${teacherOptions.map(teacher => choiceCheckbox('teacher_name', teacher, teacher, selectedTeachers.includes(teacher))).join('')}</div></div>`
    : '<div class="subject-card" role="tabpanel" data-teacher-panel hidden><h3>Unterrichtseinheiten · Lehrer</h3><p class="muted">Im aktuellen Plan sind keine Lehrkräfte verfügbar.</p></div>';
  const eventInputs = calendarEventTypes.map(option => {
    const times = notifySettings.calendar_notification_times ?? {};
    const days = notifySettings.calendar_notification_days_before_by_type ?? {};
    return `<div class="calendar-row">${choiceCheckbox('calendar_event_type', option.id, option.label, notifySettings.calendar_notification_types.includes(option.id))}<div class="category-schedule"><label>Uhrzeit<input type="time" name="calendar_notification_time__${encodeURIComponent(option.id)}" value="${escapeHtml(times[option.id] ?? notifySettings.calendar_notification_time)}" required step="60"></label><label>Tage vorher<input type="number" min="0" max="30" inputmode="numeric" name="calendar_notification_days_before__${encodeURIComponent(option.id)}" value="${days[option.id] ?? notifySettings.calendar_notification_days_before}" required></label></div></div>`;
  }).join('') || '<p class="muted">Im Kalender sind aktuell keine Kategorien verfügbar.</p>';
  const classSelect = classOptions.map(name => `<option value="${escapeHtml(name)}"${name === firstClass && selectedClasses.length ? ' selected' : ''}>${escapeHtml(name)}</option>`).join('')
    + `<option value="__teachers__"${!selectedClasses.length && selectedTeachers.length ? ' selected' : ''}>Lehrer</option>`;
  const times = notifySettings.lesson_notification_times.map((value, index) =>
    `<label class="time-tab"><span class="time-label">${index === 0 ? 'Tagesübersicht' : `Nächste Stunde ${index}`}</span><input type="time" name="lesson_notification_time" value="${escapeHtml(value)}" required step="60">${index === 0 ? `<span class="day-before-toggle"><input type="checkbox" name="daily_summary_day_before"${notifySettings.daily_summary_day_before ? ' checked' : ''}> <span>Vortag</span></span>` : ''}</label>`).join('');
  const calendarCard = user.vp_only ? '' : `<article class="settings-card"><div class="settings-card-header"><div><div class="settings-kicker">Kalender</div><h2>Erinnerungen</h2></div></div><div class="field-grid"><label class="toggle-row"><input type="checkbox" id="calendar_notifications_enabled" name="calendar_notifications_enabled"${notifySettings.calendar_notifications_enabled ? ' checked' : ''}><span>Kalender-Benachrichtigungen aktiv</span></label><div class="category-block"><h3>Kategorien und Uhrzeiten</h3><div class="field-grid">${eventInputs}</div></div></div></article>`;
  const topicUrl = safeHttpUrl(`${ntfyUrl.replace(/\/+$/, '')}/${encodeURIComponent(user.ntfy_topic)}`);
  const body = `<header class="topbar"><div class="brand"><h1>Meine Ankündigungen</h1>${renderIdentity(options.sessionUsername)}</div>${renderNavigation(csrfToken, options)}</header>${message}<section class="panel"><form class="stack" method="post" action="/abos"><input type="hidden" name="csrf_token" value="${escapeHtml(csrfToken)}">${hiddenClasses}<div class="settings-shell"><article class="settings-card"><div class="settings-card-header"><div><div class="settings-kicker">Stunden</div><h2>Benachrichtigungen</h2></div></div><div class="field-grid"><label class="toggle-row"><input type="checkbox" id="lesson_notifications_enabled" name="lesson_notifications_enabled"${notifySettings.lesson_notifications_enabled ? ' checked' : ''}><span>Stundenbenachrichtigungen aktiv</span></label><div class="time-tabs">${times}</div></div></article><div class="settings-grid"><article class="settings-card"><div class="settings-card-header"><div><div class="settings-kicker">Fächer</div><h2>Je Klasse</h2></div></div><label class="class-select-label">Klasse anzeigen<select class="class-select" data-class-select>${classSelect}</select></label>${subjectSections}${teacherPanel}</article>${calendarCard}</div><article class="settings-card"><div class="settings-card-header"><div><div class="settings-kicker">ntfy</div><h2>App verbinden</h2></div></div><div class="field-grid"><p class="card-hint"><strong>Server:</strong> <code>${escapeHtml(ntfyUrl)}</code><br><strong>Topic:</strong> <code>${escapeHtml(user.ntfy_topic)}</code><br><strong>Benutzer:</strong> <code>${escapeHtml(user.ntfy_username)}</code><br><strong>Passwort:</strong> <code>${escapeHtml(user.ntfy_password)}</code></p><p class="card-hint">Abonnement-Adresse: <a href="${escapeHtml(topicUrl)}">${escapeHtml(topicUrl)}</a></p><p class="card-hint">Mit diesen Zugangsdaten kannst du nur dein eigenes Topic lesen und beschreiben. Der Server nutzt einen eigenen Systemzugang für automatische Benachrichtigungen.</p><button class="secondary-button" type="submit" formaction="/abos/test" formmethod="post" formnovalidate>Testbenachrichtigung senden</button></div></article><div class="save-row"><button type="submit">Änderungen speichern</button></div></div></form></section><script nonce="${escapeHtml(nonce)}">(()=>{const classInputs=[...document.querySelectorAll('[data-class-input]')],panels=[...document.querySelectorAll('[data-class-panel]')],teacherPanel=document.querySelector('[data-teacher-panel]'),select=document.querySelector('[data-class-select]');const activate=name=>{panels.forEach(panel=>panel.hidden=panel.dataset.classPanel!==name);if(teacherPanel)teacherPanel.hidden=name!=='__teachers__';if(select)select.value=name};const initial=select?.value||(classInputs.find(item=>item.checked)?.value||'__teachers__');const sync=name=>{const panel=panels.find(item=>item.dataset.classPanel===name),input=classInputs.find(item=>item.value===name);if(panel&&input)input.checked=!!panel.querySelector('input[type="checkbox"]:checked')};panels.forEach(panel=>panel.addEventListener('change',()=>sync(panel.dataset.classPanel)));teacherPanel?.addEventListener('change',()=>{if(select&&[...teacherPanel.querySelectorAll('input[type="checkbox"]')].some(item=>item.checked))select.value='__teachers__'});select?.addEventListener('change',()=>activate(select.value));if(select)activate(initial)})();</script>`;
  return layout('Ankündigungen · VpMobil', body, nonce);
}

export function renderRequiredPin(session: { csrf_token: string; user: { username: string } }, error?: string | null): string {
  const nonce = createScriptNonce();
  const body = `<section class="auth-card"><h1>Persönliche PIN festlegen</h1><p>Angemeldet als ${escapeHtml(session.user.username)}. Bitte lege eine neue vierstellige PIN fest.</p>${error ? `<p class="notice">${escapeHtml(error)}</p>` : ''}<form class="stack" method="post" action="/pin-aendern"><input type="hidden" name="csrf_token" value="${escapeHtml(session.csrf_token)}"><label>Neue PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" required autocomplete="new-password" autofocus></label><label>Neue PIN wiederholen<input name="pin_confirm" type="password" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" required autocomplete="new-password"></label><button type="submit">PIN speichern</button></form><form method="post" action="/logout"><input type="hidden" name="csrf_token" value="${escapeHtml(session.csrf_token)}"><button type="submit">Abmelden</button></form>${renderLegalLinks()}</section><script nonce="${escapeHtml(nonce)}">document.querySelectorAll('input[type=password]').forEach(input=>input.addEventListener('input',()=>input.value=input.value.replace(/\\D/g,'').slice(0,4)))</script>`;
  return layout('PIN festlegen', body, nonce);
}

function renderIdentity(username?: string | null): string {
  return username ? `<div class="session-user-identity"><span>${escapeHtml(username)}</span></div>` : '';
}

function renderNavigation(csrf: string, options: SubscriptionOptions): string {
  const logout = csrf
    ? `<form class="logout-form" method="post" action="/logout"><input type="hidden" name="csrf_token" value="${escapeHtml(csrf)}"><button type="submit">Abmelden</button></form>` : '';
  const pin = options.canChangePin && csrf ? `<button type="button" data-pin-modal-open>PIN ändern</button><dialog class="pin-modal"${options.forcePinChange || options.pinModalError || options.pinModalChanged ? ' open' : ''} data-pin-modal data-force-pin-change="${options.forcePinChange ? '1' : '0'}"><form method="post" action="/pin-aendern"><input type="hidden" name="csrf_token" value="${escapeHtml(csrf)}"><h2>Persönliche PIN festlegen</h2>${options.pinModalError ? `<p class="notice">${escapeHtml(options.pinModalError)}</p>` : options.pinModalChanged ? '<p class="notice success">Deine PIN wurde geändert.</p>' : ''}<label>Neue PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" required autocomplete="new-password"></label><label>Neue PIN wiederholen<input name="pin_confirm" type="password" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" required autocomplete="new-password"></label><button type="submit">PIN speichern</button>${options.forcePinChange ? '<button type="submit" formaction="/logout" formnovalidate>Abmelden</button>' : '<button type="button" data-pin-modal-close>Schließen</button>'}${renderLegalLinks()}</form></dialog><script nonce="${escapeHtml(options.nonce ?? createScriptNonce())}">(()=>{const dialog=document.querySelector('[data-pin-modal]');if(!dialog)return;const force=dialog.dataset.forcePinChange==='1';document.querySelector('[data-pin-modal-open]')?.addEventListener('click',()=>dialog.showModal());document.querySelector('[data-pin-modal-close]')?.addEventListener('click',()=>{if(!force)dialog.close()});dialog.addEventListener('cancel',event=>{if(force)event.preventDefault()});dialog.querySelectorAll('input[type=password]').forEach(input=>input.addEventListener('input',()=>input.value=input.value.replace(/\\D/g,'').slice(0,4)))})();</script>` : '';
  const action = options.canChangePin && csrf
    ? pin
    : `<a class="nav-link nav-link--calendar" href="${escapeHtml(safeHttpUrl(options.calendarPublicUrl ?? CALENDAR_PUBLIC_URL))}">Kalender</a>`;
  return `<nav class="nav"><div class="nav-group"><a href="/">Klassen</a><a href="/lehrer">Lehrer</a><a href="/raeume">Räume</a><a class="active" href="/abos">Ankündigungen</a></div><div class="nav-group">${action}${logout}${renderThemeToggleButton()}</div></nav>`;
}
