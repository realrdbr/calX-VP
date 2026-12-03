import {
  CALENDAR_PUBLIC_URL, COMMON_CSS, createScriptNonce, escapeHtml, formatWeekValue,
  joinCookieList, makeCookie, parseCookieHeader, renderLegalLinks, splitCookieList,
  renderThemeScript, renderThemeToggleButton, renderTodayMarkerScript, safeHttpUrl,
} from './web-utils.ts';
import {
  LessonsByPeriod, TimetableClass, TimetableLesson, TimetablePlan, WeekPlans,
  dateFromKey, detailSignature, entriesOfWeek, formatDate, formatTimestamp,
  formatTuple, getAbWeekLabel as abWeek, hasValue, isCancelled, latestTimestampText,
  naturalCompare, renderDayInfoMarker, renderLessonCell, renderWeekNavigation as scheduleNavigation,
  weekTitle, weekVersion,
} from './schedule-utils.ts';

export interface PlanPageData {
  weekPlans: WeekPlans;
  cataloguePlans?: readonly (TimetablePlan | null)[];
}

export interface PlanPageOptions {
  selectedClass?: string | null;
  selectedSubjects?: readonly string[];
  errorMessage?: string | null;
  filtersActive?: boolean;
  blockMode?: boolean;
  logoutCsrfToken?: string | null;
  canChangePin?: boolean;
  forcePinChange?: boolean;
  pinModalError?: string | null;
  pinModalChanged?: boolean;
  sessionUsername?: string | null;
  nonce?: string;
  data?: PlanPageData;
}

function classEntries(plan: TimetablePlan): Array<[string, TimetableClass]> {
  return Object.entries(plan.klassen ?? {});
}

export function naturalSortKey(item: string): Array<number | string> {
  return item.match(/\d+|\D+/g)?.map(part => /^\d+$/.test(part) ? Number(part) : part.toLowerCase()) ?? [];
}

export function naturalSort(items: readonly string[]): string[] {
  return [...items].sort(naturalCompare);
}

export function getWeekVersion(weekPlans: WeekPlans): string {
  return weekVersion(weekPlans);
}

export function formatPlanTime(value?: Date | string | null): string {
  if (!value) return '';
  if (value instanceof Date) return `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}`;
  const match = value.match(/(?:T|^)(\d{1,2}):(\d{2})/);
  return match ? `${match[1].padStart(2, '0')}:${match[2]}` : '';
}

export function getLessonStatusText(lesson: TimetableLesson): string {
  return isCancelled(lesson) ? 'Ausfall' : lesson.änderung ? 'Vertretung' : 'Regulär';
}

function courseFor(classItem: TimetableClass, lesson: TimetableLesson) {
  return classItem.kurse?.[lesson.kursnummer ?? ''];
}

export function lessonSubject(classItem: TimetableClass | undefined, lesson: TimetableLesson): string | undefined {
  if (hasValue(lesson.fach)) return lesson.fach ?? undefined;
  if (hasValue(lesson.fachmeta)) return lesson.fachmeta ?? undefined;
  const course = classItem ? courseFor(classItem, lesson) : undefined;
  return course?.kürzel || course?.fach || undefined;
}

export function getLessonSubjectLabel(lesson: TimetableLesson, classItem?: TimetableClass): string {
  if (!classItem) return `${lesson.fach || 'Unbekannt'} (${formatTuple(lesson.lehrer)})`;
  const course = courseFor(classItem, lesson);
  const subject = lessonSubject(classItem, lesson);
  if (!subject) return 'Unbekannt';
  const teacher = (lesson.lehrer ?? []).filter(hasValue).join(', ') || course?.lehrer || '';
  return teacher ? `${subject} (${teacher})` : subject;
}

export function getSelectedSubjectCookieName(className: string): string {
  const safe = [...className].filter(char => /[\p{L}\p{N}_-]/u.test(char)).join('');
  return `selected_subjects_${safe}`;
}

export function getSelectedClassCookieName(username: string): string {
  const safe = [...username.toLocaleLowerCase('de')].filter(char => /[\p{L}\p{N}_-]/u.test(char)).join('');
  return `selected_class_${safe || 'user'}`;
}

export function getAvailableClasses(weekPlans: WeekPlans, cataloguePlans: readonly (TimetablePlan | null)[] = []): string[] {
  const classes = new Set<string>();
  for (const [, plan] of entriesOfWeek(weekPlans)) if (plan) {
    for (const name of Object.keys(plan.klassen ?? {})) classes.add(name);
  }
  for (const plan of cataloguePlans) if (plan) {
    for (const name of Object.keys(plan.klassen ?? {})) classes.add(name);
  }
  return [...classes].sort(naturalCompare);
}

export function resolveInitialClass(accountClass: string | null | undefined, availableClasses: readonly string[]): string | null {
  if (!availableClasses.length) return null;
  const normalized = (accountClass ?? '').trim().toLocaleLowerCase('de');
  const exact = availableClasses.find(name => name.toLocaleLowerCase('de') === normalized);
  if (exact) return exact;
  const grade = normalized.match(/^\s*(\d+)/)?.[1];
  if (grade) {
    const gradeClasses = availableClasses.filter(name => new RegExp(`^${grade}(?:\\D|$)`, 'i').test(name));
    if (gradeClasses.length) return gradeClasses.find(name => name.toLowerCase() === `${grade}a`) ?? gradeClasses[0];
  }
  return availableClasses[0];
}

export interface SubjectOption { key: string; label: string }

function subjectOptionsForPlan(plan: TimetablePlan, className: string): SubjectOption[] {
  const item = plan.klassen?.[className];
  if (!item) return [];
  const labels = new Map<string, string>();
  const keyOf = (value?: string | null) => value?.trim().replace(/\s+/g, ' ') || '';
  for (const course of Object.values(item.kurse ?? {})) {
    const subject = course.kürzel || course.fach;
    const key = keyOf(subject);
    if (key) labels.set(key, course.lehrer ? `${key} (${course.lehrer})` : key);
  }
  for (const lessons of Object.values(item.stunden ?? {})) for (const lesson of lessons) {
    const subject = lessonSubject(item, lesson);
    const key = keyOf(subject);
    if (!key) continue;
    const course = courseFor(item, lesson);
    const teacher = (lesson.lehrer ?? []).filter(hasValue).join(', ') || course?.lehrer || '';
    if (!labels.has(key)) labels.set(key, teacher ? `${key} (${teacher})` : key);
  }
  return [...labels].map(([key, label]) => ({ key: `subject:${key}`, label }))
    .sort((a, b) => {
      const aa = a.key.slice('subject:'.length), bb = b.key.slice('subject:'.length);
      return Number(aa !== aa.toUpperCase()) - Number(bb !== bb.toUpperCase())
        || aa.toLocaleLowerCase('de').localeCompare(bb.toLocaleLowerCase('de'), 'de')
        || a.label.localeCompare(b.label, 'de');
    });
}

export function getClassSubjectOptions(weekPlans: WeekPlans, className: string, cataloguePlans?: readonly (TimetablePlan | null)[]): string[] {
  const plans = cataloguePlans ?? entriesOfWeek(weekPlans).map(([, plan]) => plan);
  const labels = new Map<string, string>();
  for (const plan of plans) if (plan) {
    for (const option of subjectOptionsForPlan(plan, className)) if (!labels.has(option.key)) labels.set(option.key, option.label);
  }
  return [...labels].sort(([a], [b]) => {
    const left = a.slice('subject:'.length), right = b.slice('subject:'.length);
    return Number(left !== left.toUpperCase()) - Number(right !== right.toUpperCase())
      || left.toLocaleLowerCase('de').localeCompare(right.toLocaleLowerCase('de'), 'de')
      || left.localeCompare(right, 'de');
  }).map(([, label]) => label);
}

export function lessonMatchesSubjectFilter(
  lesson: TimetableLesson, selectedSubjects: readonly string[], classItem?: TimetableClass,
): boolean {
  if (!selectedSubjects.length) return true;
  const course = classItem ? courseFor(classItem, lesson) : undefined;
  if (isCancelled(lesson) && !hasValue(lesson.fach) && !course) return true;
  const label = getLessonSubjectLabel(lesson, classItem);
  if (selectedSubjects.includes(label)) return true;
  const selected = new Set(selectedSubjects.map(value => {
    const match = value.endsWith(')') && value.includes(' (') ? value.slice(0, value.lastIndexOf(' (')) : value;
    return match.trim().replace(/\s+/g, ' ');
  }));
  const subject = lessonSubject(classItem, lesson);
  return Boolean(subject && selected.has(subject.trim().replace(/\s+/g, ' ')));
}

export function collectWeekLessons(
  weekPlans: WeekPlans, className: string, selectedSubjects: readonly string[],
): LessonsByPeriod {
  const result: LessonsByPeriod = {};
  for (const [day, plan] of entriesOfWeek(weekPlans)) {
    const classItem = plan?.klassen?.[className];
    if (!classItem) continue;
    for (const [periodValue, lessons] of Object.entries(classItem.stunden ?? {})) for (const lesson of lessons) {
      if (!lessonMatchesSubjectFilter(lesson, selectedSubjects, classItem)) continue;
      const period = Number(periodValue);
      result[period] ??= {};
      result[period][day] ??= [];
      result[period][day].push(lesson);
    }
  }
  return result;
}

export function renderClassSelection(
  weekPlans: WeekPlans, selectedDate: Date, availableClasses = getAvailableClasses(weekPlans),
): string {
  const choices = availableClasses.map(className => {
    const query = new URLSearchParams({ woche: formatWeekValue(selectedDate), klasse: className });
    return `<a class="choice-card" href="/?${escapeHtml(query.toString())}">${escapeHtml(className)}</a>`;
  }).join('');
  return choices ? `<section class="message"><h2>Klasse auswählen</h2></section><section class="choice-grid">${choices}</section>`
    : '<p class="empty">Für diese Woche sind keine Klassen im Stundenplanverzeichnis verfügbar.</p>';
}

export function renderSubjectFilter(
  weekPlans: WeekPlans,
  selectedDate: Date,
  selectedClass: string,
  selectedSubjects: readonly string[],
  cataloguePlans?: readonly (TimetablePlan | null)[],
  filtersActive = true,
  blockMode = false,
): string {
  const subjects = getClassSubjectOptions(weekPlans, selectedClass, cataloguePlans);
  if (!subjects.length) return '';
  const options = subjects.map(label => `<label class="subject-option"><input type="checkbox" name="fach" value="${escapeHtml(label)}"${selectedSubjects.includes(label) ? ' checked' : ''}><span>${escapeHtml(label)}</span></label>`).join('');
  const params = new URLSearchParams({ woche: formatWeekValue(selectedDate), klasse: selectedClass });
  if (!filtersActive) params.set('show_all', '1');
  if (blockMode) params.set('block', '1');
  const toggleLabel = filtersActive ? 'Ganzen Vertretungsplan anzeigen' : 'Gespeicherte Filter wieder aktivieren';
  const clear = new URLSearchParams({ woche: formatWeekValue(selectedDate), klasse: selectedClass, fach_clear: '1' });
  return `<section class="filter-card"><div class="filter-card-header"><details><summary class="filter-summary">Fächer filtern</summary><form method="get" action="/" class="subject-form"><input type="hidden" name="woche" value="${formatWeekValue(selectedDate)}"><input type="hidden" name="klasse" value="${escapeHtml(selectedClass)}"><div class="subject-grid">${options}</div><div class="filter-actions"><button type="submit">Filter speichern</button><a class="button button-secondary" href="/?${escapeHtml(clear.toString())}">Filter löschen</a></div></form></details><a class="filter-toggle-button" href="/?${escapeHtml(params.toString())}" aria-label="${toggleLabel}" title="${toggleLabel}">${filtersActive ? '+' : '-'}</a></div></section>`;
}

export function renderPlanDayInfoMarker(plan: TimetablePlan | null): string {
  return renderDayInfoMarker(plan);
}

export function renderPlanLessonDetails(lesson: TimetableLesson): string {
  const fields: Array<[string, string]> = [
    ['Zeit', `${formatPlanTime(lesson.beginn)} - ${formatPlanTime(lesson.ende)}`], ['Fach', lesson.fach || '-'],
    ['Lehrer', formatTuple(lesson.lehrer)], ['Raum', formatTuple(lesson.räume)],
    ['Status', getLessonStatusText(lesson)], ['Info', lesson.info || '-'],
  ];
  return fields.map(([label, value]) => `<div class="popup-row"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join('');
}

export function renderPlanLessonCell(lessons: readonly TimetableLesson[], periodLabels?: readonly number[]): string {
  return renderLessonCell(lessons, periodLabels);
}

export function renderWeekTable(
  weekPlans: WeekPlans, selectedClass: string, selectedSubjects: readonly string[],
  _weeklyDates?: ReadonlySet<string>, blockMode = false,
): string {
  const lessons = collectWeekLessons(weekPlans, selectedClass, selectedSubjects);
  const values = entriesOfWeek(weekPlans);
  const hasFreeDays = values.some(([, plan]) => plan?.unterrichtsfrei);
  if (!Object.keys(lessons).length && !hasFreeDays) return '<p class="empty">Für diese Woche wurden keine Stunden gefunden.</p>';
  const maxPeriod = Math.max(8, ...Object.keys(lessons).map(Number));
  const headers = values.map(([key, plan]) => {
    const date = dateFromKey(key);
    const dayName = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][date.getDay()];
    const todayClass = date.getDay() > 0 && date.getDay() < 6 && key === new Date().toLocaleDateString('sv-SE')
      ? ' class="day-head--today"' : '';
    const free = plan?.unterrichtsfrei ? '<small class="day-free-label">Unterrichtsfrei</small>' : '';
    const timestamp = plan?.zeitstempel ? `<small>Planstand: ${escapeHtml(formatTimestamp(plan.zeitstempel))}</small>`
      : '<small class="plan-placeholder--hidden" aria-hidden="true">Planstand: 00.00.0000 00:00</small>';
    return `<th${todayClass} data-plan-date="${key}">${renderDayInfoMarker(plan)}<div class="day-head-marker"><span>${dayName}</span><small>${formatDate(date)}</small>${free}${timestamp}</div></th>`;
  }).join('');
  const periods = Array.from({ length: maxPeriod }, (_, index) => index + 1).filter(period => !blockMode || period % 2 === 1);
  const rows = periods.map(period => {
    const cells = values.map(([day]) => {
      let dayLessons = [...(lessons[period]?.[day] ?? [])];
      let labels: number[] | undefined;
      if (blockMode && period + 1 <= maxPeriod) {
        const second = lessons[period + 1]?.[day] ?? [];
        const signature = (items: readonly TimetableLesson[]) => JSON.stringify(items.map(item =>
          [item.fach, item.lehrer ?? [], item.räume ?? [], detailSignature(item)]));
        if (signature(dayLessons) !== signature(second) && JSON.stringify(dayLessons) !== JSON.stringify(second)) {
          labels = [...dayLessons.map(() => period), ...second.map(() => period + 1)];
          dayLessons = dayLessons.concat(second);
        }
      }
      return `<td>${renderLessonCell(dayLessons, labels)}</td>`;
    }).join('');
    return `<tr><th class="period-head">${blockMode ? (period + 1) / 2 : period}</th>${cells}</tr>`;
  }).join('');
  return `<section class="week-table-wrap"><table class="week-table"><thead><tr><th class="period-head">${blockMode ? 'Bl' : 'Std.'}</th>${headers}</tr></thead><tbody>${rows}</tbody></table></section>`;
}

export function renderPlanWeekNavigation(
  selectedDate: Date, selectedClass: string | null, filtersActive = true, blockMode = false,
): string {
  return scheduleNavigation(selectedDate, selectedClass, blockMode, '/', 'klasse', filtersActive);
}

export function renderPlanPage(selectedDate: Date, options: PlanPageOptions = {}): string {
  const nonce = options.nonce ?? createScriptNonce();
  const selectedSubjects = options.selectedSubjects ?? [];
  const blockMode = options.blockMode ?? false;
  const filtersActive = options.filtersActive ?? true;
  const data = options.data;
  const week = data?.weekPlans ?? new Map<string, TimetablePlan | null>();
  const catalogue = data?.cataloguePlans ?? [];
  const availableClasses = getAvailableClasses(week, catalogue);
  let content = '';
  if (options.errorMessage) {
    content = `<section class="message message--error"><h2>Keine Daten verfügbar</h2><p>${escapeHtml(options.errorMessage)}</p></section>`;
  } else if (!data) {
    content = '<p class="empty">Plandaten müssen über data.weekPlans an den Renderer übergeben werden.</p>';
  } else if (!options.selectedClass || !availableClasses.includes(options.selectedClass)) {
    content = renderClassSelection(week, selectedDate, availableClasses);
  } else {
    const selectedClass = options.selectedClass;
    const params = new URLSearchParams({ woche: formatWeekValue(selectedDate), klasse: selectedClass });
    if (blockMode) params.set('block', '1');
    const selectOptions = availableClasses.map(className => {
      const optionQuery = new URLSearchParams({ woche: formatWeekValue(selectedDate), klasse: className });
      if (blockMode) optionQuery.set('block', '1');
      return `<option value="/?${escapeHtml(optionQuery.toString())}"${selectedClass === className ? ' selected' : ''}>${escapeHtml(className)}</option>`;
    }).join('');
    const noData = entriesOfWeek(week).every(([, plan]) => !plan)
      ? '<p class="empty">Für diese Woche liegen keine Plandaten vor.</p>' : '';
    content = `${noData}<section class="message class-message"><div><h2>Klasse ${escapeHtml(selectedClass)}</h2></div><form method="get" action="/" class="block-toggle-form" data-block-toggle-form><input type="hidden" name="woche" value="${formatDate(selectedDate, true)}"><input type="hidden" name="klasse" value="${escapeHtml(selectedClass)}"><input type="hidden" name="block" value="${blockMode ? '0' : '1'}"><label class="block-switch"><span>Block-Unterricht</span><input type="checkbox"${blockMode ? ' checked' : ''} aria-label="Block-Unterricht umschalten"><span class="block-switch-track" aria-hidden="true"><span></span></span></label></form><select class="class-select" aria-label="Klasse auswählen" data-plan-class-select>${selectOptions}</select></section>${renderSubjectFilter(week, selectedDate, selectedClass, selectedSubjects, catalogue.length ? catalogue : entriesOfWeek(week).map(([, plan]) => plan).filter((plan): plan is TimetablePlan => Boolean(plan)), filtersActive, blockMode)}${renderWeekTable(week, selectedClass, filtersActive ? selectedSubjects : [], undefined, blockMode)}`;
    void params;
  }
  const pageTitle = weekTitle(week);
  const timestamp = latestTimestampText(week);
  const version = weekVersion(week);
  const navigation = renderPlanWeekNavigation(selectedDate, options.selectedClass ?? null, filtersActive, blockMode);
  const safeVersion = JSON.stringify(version).replace(/</g, '\\u003c');
  const versionScript = version ? `<script nonce="${escapeHtml(nonce)}">(()=>{const initialVersion=${safeVersion};const checkUrl="/api/plan-version?woche=${formatWeekValue(selectedDate)}";setInterval(()=>fetch(checkUrl,{cache:"no-store"}).then(response=>response.json()).then(data=>{if(data.version!==initialVersion)location.reload()}).catch(()=>{}),5000)})();</script>` : '';
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="/icons/favicon.png" type="image/png"><title>Vertretungsplan</title><style>${COMMON_CSS}.class-message{justify-content:space-between}.block-switch{display:inline-flex;align-items:center;gap:8px}.block-switch input{position:absolute;opacity:0}.filter-card{padding:18px}.week-table thead th{position:sticky;top:0}.plan-placeholder--hidden{visibility:hidden}</style></head><body><main><header class="topbar"><div class="brand"><h1>Vertretungsplan</h1>${renderIdentity(options.sessionUsername)}</div>${renderNavigation(options, nonce)}</header><section class="panel"><div class="selected-week-label">Ausgewählte Woche: <strong>${escapeHtml(pageTitle || `${formatDate(selectedDate, true)} ${abWeek(selectedDate)}`)}</strong></div>${navigation}<div class="meta">Neuester Planstand: ${escapeHtml(timestamp === 'unbekannt' ? 'Keine Plandaten verfügbar' : timestamp)}</div></section>${content}</main>${renderThemeScript(nonce)}${renderTodayMarkerScript(nonce)}<script nonce="${escapeHtml(nonce)}">document.querySelector('[data-plan-class-select]')?.addEventListener('change',event=>window.location.assign(event.currentTarget.value));document.querySelector('[data-block-toggle-form] input[type=checkbox]')?.addEventListener('change',event=>event.currentTarget.form?.requestSubmit());document.querySelectorAll('details.week-lesson').forEach(item=>item.addEventListener('toggle',()=>{if(item.open)document.querySelectorAll('details.week-lesson[open]').forEach(other=>{if(other!==item)other.open=false})}));</script>${versionScript}</body></html>`;
}

function renderIdentity(username?: string | null): string {
  return username ? `<div class="session-user-identity" title="Aktuell angemeldet"><span>${escapeHtml(username)}</span></div>` : '';
}

function renderNavigation(options: PlanPageOptions, nonce: string): string {
  const csrf = options.logoutCsrfToken;
  const links = [['classes', '/', 'Klassen'], ['teachers', '/lehrer', 'Lehrer'], ['rooms', '/raeume', 'Räume'], ['notifications', '/abos', 'Ankündigungen']]
    .map(([key, href, label]) => `<a${key === 'classes' ? ' class="active"' : ''} href="${href}">${label}</a>`).join('');
  const logout = csrf ? `<form method="post" action="/logout"><input type="hidden" name="csrf_token" value="${escapeHtml(csrf)}"><button type="submit">Abmelden</button></form>` : '';
  const canChangePin = Boolean(options.canChangePin && csrf);
  const force = options.forcePinChange ?? false;
  const pin = canChangePin ? `<dialog class="pin-modal"${force || options.pinModalError || options.pinModalChanged ? ' open' : ''} data-pin-modal data-force-pin-change="${force ? '1' : '0'}"><form method="post" action="/pin-aendern"><input type="hidden" name="csrf_token" value="${escapeHtml(csrf!)}"><h2>Persönliche PIN festlegen</h2>${options.pinModalError ? `<p>${escapeHtml(options.pinModalError)}</p>` : options.pinModalChanged ? '<p>Deine PIN wurde geändert.</p>' : ''}<label>Neue PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" required autocomplete="new-password"></label><label>Neue PIN wiederholen<input name="pin_confirm" type="password" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" required autocomplete="new-password"></label><button type="submit">PIN speichern</button>${force ? '<button type="submit" formaction="/logout" formnovalidate>Abmelden</button>' : '<button type="button" data-pin-modal-close>Schließen</button>'}${renderLegalLinks()}</form></dialog><script nonce="${escapeHtml(nonce)}">(()=>{const dialog=document.querySelector('[data-pin-modal]');if(!dialog)return;const force=dialog.dataset.forcePinChange==='1';const open=()=>{if(dialog.open&&!dialog.matches(':modal'))dialog.removeAttribute('open');if(!dialog.open)dialog.showModal()};document.querySelectorAll('[data-pin-modal-open]').forEach(button=>button.addEventListener('click',open));document.querySelectorAll('[data-pin-modal-close]').forEach(button=>button.addEventListener('click',()=>{if(!force)dialog.close()}));dialog.addEventListener('cancel',event=>{if(force)event.preventDefault()});dialog.querySelectorAll('input[type=password]').forEach(input=>input.addEventListener('input',()=>input.value=input.value.replace(/\\D/g,'').slice(0,4)));if(dialog.hasAttribute('open')){window.history.replaceState(null,'','/');window.setTimeout(open,0)}})();</script>` : '';
  const accountAction = canChangePin
    ? '<button type="button" data-pin-modal-open>PIN ändern</button>'
    : `<a class="nav-link nav-link--calendar" href="${escapeHtml(safeHttpUrl(CALENDAR_PUBLIC_URL))}">Kalender</a>`;
  return `<nav class="nav" data-session-user="${escapeHtml(options.sessionUsername ?? '')}"><div class="nav-group">${links}</div><div class="nav-group">${accountAction}${logout}${renderThemeToggleButton()}</div></nav>${pin}`;
}

export function resolvePlanSelection(query: URLSearchParams, cookieHeader?: string | null): {
  selectedClass: string | null;
  selectedSubjects: string[];
  cookies: string[];
} {
  const cookies = parseCookieHeader(cookieHeader);
  let selectedClass = query.get('klasse') || cookies.selected_class || null;
  let selectedSubjects: string[] = [];
  const cookieHeaders: string[] = [];
  if (query.get('klasse_clear') === '1') {
    selectedClass = null;
    cookieHeaders.push(makeCookie('selected_class', '', 0));
  }
  const subjectCookie = selectedClass ? getSelectedSubjectCookieName(selectedClass) : '';
  if (selectedClass && subjectCookie) selectedSubjects = query.getAll('fach').length
    ? query.getAll('fach') : splitCookieList(cookies[subjectCookie]);
  if (query.get('fach_clear') === '1') {
    selectedSubjects = [];
    if (subjectCookie) cookieHeaders.push(makeCookie(subjectCookie, '', 0));
  }
  if (selectedClass) cookieHeaders.push(makeCookie('selected_class', selectedClass));
  if (selectedClass && subjectCookie && query.has('fach')) {
    cookieHeaders.push(makeCookie(subjectCookie, joinCookieList(selectedSubjects)));
  }
  return { selectedClass, selectedSubjects, cookies: cookieHeaders };
}

void classEntries;
void abWeek;
