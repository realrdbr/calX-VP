import {
  CALENDAR_PUBLIC_URL, COMMON_CSS, createScriptNonce, escapeHtml, formatWeekValue,
  joinCookieList, makeCookie, parseCookieHeader, renderLegalLinks, splitCookieList,
  renderThemeScript, renderTodayMarkerScript, renderVpNavigation,
} from './web-utils.ts';
import {
  LessonsByPeriod, TimetableClass, TimetableLesson, TimetablePlan, WeekPlans,
  dateFromKey, detailSignature, entriesOfWeek, formatDate, formatTimestamp,
  formatTuple, getAbWeekLabel as abWeek, hasValue, isCancelled, latestTimestampText,
  naturalCompare, parseTimestamp, renderDayInfoMarker, renderLessonCell, renderLessonDetails,
  renderPopupPositioningScript, renderWeekNavigation as scheduleNavigation,
  weekTitle, weekVersion,
} from './schedule-utils.ts';
import type { SavedPlanFilter } from '../types.ts';

export interface PlanPageData {
  weekPlans: WeekPlans;
  cataloguePlans?: readonly (TimetablePlan | null)[];
  normalWeekFor?: (date: Date) => WeekPlans | undefined;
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
  isAdmin?: boolean;
  adminMode?: boolean;
  adminModeExpiresAt?: number | null;
  selectedSubjectKeys?: readonly string[];
  savedFilters?: readonly SavedPlanFilter[];
  activeFilterName?: string | null;
  showFilterPresets?: boolean;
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
  weekPlans: WeekPlans,
  className: string,
  selectedSubjects: readonly string[],
  normalWeekFor?: PlanPageData['normalWeekFor'],
): LessonsByPeriod {
  const result: LessonsByPeriod = {};
  for (const [day, plan] of entriesOfWeek(weekPlans)) {
    let dayPlan = plan;
    if (!dayPlan && normalWeekFor) {
      const normalWeek = normalWeekFor(dateFromKey(day));
      dayPlan = normalWeek ? entriesOfWeek(normalWeek).find(([key]) => key === day)?.[1] ?? null : null;
    }
    const classItem = dayPlan?.klassen?.[className];
    if (!classItem) continue;
    for (const [periodValue, lessons] of Object.entries(classItem.stunden ?? {})) for (const lesson of lessons) {
      if (!lessonMatchesSubjectFilter(lesson, selectedSubjects, classItem)) continue;
      const period = Number(periodValue);
      result[period] ??= {};
      result[period][day] ??= [];
      result[period][day].push(lesson.klassen?.length ? lesson : { ...lesson, klassen: [className] });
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
  slotOptions: {
    csrfToken?: string | null;
    selectedSubjectKeys?: readonly string[];
    savedFilters?: readonly SavedPlanFilter[];
    activeFilterName?: string | null;
    showFilterPresets?: boolean;
    adminMode?: boolean;
  } = {},
): string {
  const subjects = getClassSubjectOptions(weekPlans, selectedClass, cataloguePlans);
  const options = subjects.map(label => `<label class="subject-option"><input type="checkbox" name="fach" value="${escapeHtml(label)}"${selectedSubjects.includes(label) ? ' checked' : ''}><span>${escapeHtml(label)}</span></label>`).join('');
  const params = new URLSearchParams({ woche: formatWeekValue(selectedDate), klasse: selectedClass });
  const targetFiltersActive = !filtersActive;
  if (!targetFiltersActive) params.set('show_all', '1');
  if (blockMode) params.set('block', '1');
  const showPlus = slotOptions.adminMode ? !filtersActive : filtersActive;
  const toggleLabel = filtersActive ? 'Ganzen Vertretungsplan anzeigen' : 'Gespeicherte Filter wieder aktivieren';
  const clear = new URLSearchParams({ woche: formatWeekValue(selectedDate), klasse: selectedClass, fach_clear: '1' });
  const savedFilters = slotOptions.savedFilters ?? [];
  const activeFilterName = slotOptions.activeFilterName ?? null;
  const presetSelect = slotOptions.showFilterPresets && slotOptions.csrfToken
    ? `<label class="sr-only" for="plan-filter-preset">Filter-Preset</label><select class="filter-preset-select" id="plan-filter-preset" name="preset_select" form="plan-filter-preset-form" data-preset-select aria-label="Filter-Preset auswählen"><option value="">Aktuelle Konfiguration</option>${savedFilters.map(filter => `<option value="${escapeHtml(filter.name)}"${filter.name === activeFilterName ? ' selected' : ''}>${escapeHtml(filter.name)}</option>`).join('')}</select>`
    : '';
  const presetControls = slotOptions.showFilterPresets && slotOptions.csrfToken
    ? `<form id="plan-filter-preset-form" class="filter-preset-controls" method="post" action="/filter-preset" data-filter-preset-form><input type="hidden" name="csrf_token" value="${escapeHtml(slotOptions.csrfToken)}"><input type="hidden" name="intent" value="apply" data-preset-intent><input type="hidden" name="preset_name" value="${escapeHtml(activeFilterName ?? '')}" data-preset-name><input type="hidden" name="class_name" value="${escapeHtml(selectedClass)}"><input type="hidden" name="woche" value="${formatWeekValue(selectedDate)}"><input type="hidden" name="block_mode" value="${blockMode ? '1' : '0'}">${(slotOptions.selectedSubjectKeys ?? []).map(key => `<input type="hidden" name="subject_key" value="${escapeHtml(key)}">`).join('')}${activeFilterName ? '<button class="filter-preset-action is-delete" type="button" data-preset-delete-open>Preset löschen</button>' : '<button class="filter-preset-action" type="button" data-preset-save-open>Preset speichern</button>'}<dialog class="preset-dialog" data-preset-save-dialog><div class="preset-dialog-content"><h2>Filter-Preset speichern</h2><label>Name des Presets<input type="text" data-preset-name-input maxlength="32" autocomplete="off"></label><div class="preset-dialog-actions"><button type="button" data-preset-cancel>Abbrechen</button><button type="submit" data-preset-save-submit>Speichern</button></div></div></dialog><dialog class="preset-dialog" data-preset-delete-dialog><div class="preset-dialog-content"><h2>Preset löschen?</h2><p>„${escapeHtml(activeFilterName ?? '')}“ wird dauerhaft gelöscht.</p><div class="preset-dialog-actions"><button type="button" data-preset-cancel>Abbrechen</button><button class="is-delete" type="submit" data-preset-delete-submit>Löschen</button></div></div></dialog></form>`
    : '';
  const subjectForm = subjects.length
    ? `<form method="get" action="/" class="subject-form"><input type="hidden" name="woche" value="${formatWeekValue(selectedDate)}"><input type="hidden" name="klasse" value="${escapeHtml(selectedClass)}"><div class="subject-grid">${options}</div><div class="filter-actions"><button type="submit">Filter speichern</button><a class="button button-secondary" href="/?${escapeHtml(clear.toString())}">Filter löschen</a></div></form>`
    : '<p class="empty filter-empty">Für diese Klasse sind keine Fächer zum Filtern verfügbar.</p>';
  const subjectDetails = subjects.length || presetControls
    ? `<details><summary class="filter-summary">Fächer filtern</summary>${subjectForm}${presetControls}</details>`
    : '';
  if (!subjects.length && !presetControls) return '';
  return `<section class="filter-card"><div class="filter-card-header">${subjectDetails}${presetSelect}<a class="filter-toggle-button" href="/?${escapeHtml(params.toString())}" aria-label="${toggleLabel}" title="${toggleLabel}">${showPlus ? '+' : '−'}</a></div></section>`;
}

export function renderPlanDayInfoMarker(plan: TimetablePlan | null): string {
  return renderDayInfoMarker(plan);
}

export function renderPlanLessonDetails(lesson: TimetableLesson): string {
  return renderLessonDetails(lesson);
}

export function renderPlanLessonCell(lessons: readonly TimetableLesson[], periodLabels?: readonly number[]): string {
  return renderLessonCell(lessons, periodLabels);
}

export function renderWeekTable(
  weekPlans: WeekPlans, selectedClass: string, selectedSubjects: readonly string[],
  _weeklyDates?: ReadonlySet<string>, blockMode = false,
  normalWeekFor?: PlanPageData['normalWeekFor'],
): string {
  const lessons = collectWeekLessons(weekPlans, selectedClass, selectedSubjects, normalWeekFor);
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
    const planTimestamp = parseTimestamp(plan?.zeitstempel);
    const timestamp = planTimestamp ? `<small>Planstand: ${escapeHtml(formatTimestamp(planTimestamp))}</small>` : '';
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
    const hasRegularTimetable = entriesOfWeek(week).some(([day, plan]) => {
      if (plan) return false;
      const regularWeek = data.normalWeekFor?.(dateFromKey(day));
      return Boolean(regularWeek && entriesOfWeek(regularWeek).some(([date, regularPlan]) => date === day && regularPlan));
    });
    const noData = entriesOfWeek(week).every(([, plan]) => !plan) && !hasRegularTimetable
      ? '<p class="empty">Für diese Woche liegen keine Plandaten vor.</p>' : '';
    content = `${noData}<section class="message class-message"><div><h2>Klasse ${escapeHtml(selectedClass)}</h2></div><select class="class-select" aria-label="Klasse auswählen" data-plan-class-select>${selectOptions}</select></section>${renderSubjectFilter(week, selectedDate, selectedClass, selectedSubjects, catalogue.length ? catalogue : entriesOfWeek(week).map(([, plan]) => plan).filter((plan): plan is TimetablePlan => Boolean(plan)), filtersActive, blockMode, { csrfToken: options.logoutCsrfToken, selectedSubjectKeys: options.selectedSubjectKeys, savedFilters: options.savedFilters, activeFilterName: options.activeFilterName, showFilterPresets: options.showFilterPresets, adminMode: options.adminMode })}${renderWeekTable(week, selectedClass, filtersActive ? selectedSubjects : [], undefined, blockMode, data.normalWeekFor)}`;
    void params;
  }
  const pageTitle = weekTitle(week);
  const timestamp = latestTimestampText(week);
  const version = weekVersion(week);
  const navigation = renderPlanWeekNavigation(selectedDate, options.selectedClass ?? null, filtersActive, blockMode);
  const safeVersion = JSON.stringify(version).replace(/</g, '\\u003c');
  const versionScript = version ? `<script nonce="${escapeHtml(nonce)}">(()=>{const initialVersion=${safeVersion};const checkUrl="/api/plan-version?woche=${formatWeekValue(selectedDate)}";setInterval(()=>fetch(checkUrl,{cache:"no-store"}).then(response=>response.json()).then(data=>{if(data.version!==initialVersion)location.reload()}).catch(()=>{}),5000)})();</script>` : '';
  const presetScript = options.showFilterPresets ? `<script nonce="${escapeHtml(nonce)}">document.querySelectorAll('[data-filter-preset-form]').forEach(form=>{const intent=form.querySelector('[data-preset-intent]'),name=form.querySelector('[data-preset-name]'),select=form.closest('.filter-card-header')?.querySelector('[data-preset-select]'),saveDialog=form.querySelector('[data-preset-save-dialog]'),deleteDialog=form.querySelector('[data-preset-delete-dialog]'),nameInput=form.querySelector('[data-preset-name-input]');if(!intent||!name||!select)return;const filterDetails=form.closest('.filter-card-header')?.querySelector('details'),updatePresetVisibility=()=>{form.hidden=Boolean(filterDetails&&!filterDetails.open)};filterDetails?.addEventListener('toggle',updatePresetVisibility);updatePresetVisibility();select.addEventListener('change',()=>{if(!select.value)return;intent.value='apply';name.value=select.value;form.requestSubmit()});form.querySelector('[data-preset-save-open]')?.addEventListener('click',()=>{intent.value='save';if(nameInput)nameInput.value='';saveDialog?.showModal();nameInput?.focus()});form.querySelector('[data-preset-delete-open]')?.addEventListener('click',()=>{intent.value='delete';deleteDialog?.showModal()});form.querySelectorAll('[data-preset-cancel]').forEach(button=>button.addEventListener('click',()=>{saveDialog?.close();deleteDialog?.close()}));form.querySelector('[data-preset-save-submit]')?.addEventListener('click',event=>{const value=nameInput?.value.trim()||'';if(!value){event.preventDefault();nameInput?.setCustomValidity('Bitte einen Namen eingeben.');nameInput?.reportValidity();return}nameInput?.setCustomValidity('');name.value=value;intent.value='save'});nameInput?.addEventListener('input',()=>nameInput.setCustomValidity(''));form.querySelector('[data-preset-delete-submit]')?.addEventListener('click',()=>{intent.value='delete';name.value=select.value})});</script>` : '';
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="/icons/favicon.png" type="image/png"><title>Vertretungsplan</title><style>${COMMON_CSS}

        main {
            width: min(1320px, calc(100% - 24px));
        }

        .class-message {
            display: flex;
            flex-wrap: wrap;
            gap: 12px;
            justify-content: space-between;
        }

        .block-toggle-form { display: contents; }
        .block-switch { display:inline-flex; align-items:center; gap:8px; min-height:36px; margin-left:auto; color:var(--text); font-size:.82rem; font-weight:700; cursor:pointer; user-select:none; }
        .block-switch input { position:absolute; opacity:0; width:1px; height:1px; }
        .block-switch-track { width:40px; height:22px; padding:2px; border:1px solid var(--border); border-radius:999px; background:var(--surface-muted); transition:background .15s,border-color .15s; }
        .block-switch-track span { display:block; width:16px; height:16px; border-radius:50%; background:var(--muted); transition:transform .15s,background .15s; }
        .block-switch input:checked + .block-switch-track { background:var(--primary); border-color:var(--primary); }
        .block-switch input:checked + .block-switch-track span { transform:translateX(18px); background:#fff; }
        .block-switch input:focus-visible + .block-switch-track { outline:3px solid color-mix(in srgb, var(--primary) 35%, transparent); outline-offset:2px; }

        .filter-card {
            margin-bottom: 0;
            padding: 18px 20px;
            background: var(--surface);
            border: 1px solid var(--border);
            border-radius: 8px;
        }

        .filter-card-header { display:flex; align-items:center; gap:12px; }
        .filter-card-header details { flex:1 1 0; min-width:0; }
        .filter-preset-controls { display:flex; align-items:center; justify-content:center; flex-wrap:wrap; gap:8px; width:100%; margin:12px auto 0; padding-top:12px; border-top:1px solid var(--border); }
        .filter-preset-controls[hidden] { display:none !important; }
        .filter-preset-select { flex:1 1 0; width:0; min-width:0; max-width:none; min-height:36px; padding:4px 8px; border:1px solid var(--border); border-radius:7px; background:var(--surface); color:var(--text); font:inherit; font-size:.78rem; }
        .filter-preset-action { min-height:34px !important; padding:5px 12px !important; border:1px solid var(--primary) !important; border-radius:8px !important; background:color-mix(in srgb, var(--primary) 8%, var(--surface)) !important; color:var(--primary-dark) !important; font-size:.78rem !important; font-weight:700 !important; white-space:nowrap; }
        .filter-preset-action.is-delete, .preset-dialog button.is-delete { border-color:var(--bad-border) !important; background:var(--bad-bg) !important; color:var(--bad-text) !important; }
        .filter-empty { margin:12px 0 0; }
        .preset-dialog { width:min(440px, calc(100vw - 32px)); padding:0; border:1px solid var(--border); border-radius:14px; background:var(--surface); color:var(--text); box-shadow:0 22px 70px rgba(0,0,0,.28); }
        .preset-dialog::backdrop { background:rgba(15,23,42,.58); backdrop-filter:blur(3px); }
        .preset-dialog-content { display:grid; gap:14px; padding:22px; }
        .preset-dialog-content h2, .preset-dialog-content p { margin:0; }
        .preset-dialog-content label { display:grid; gap:6px; }
        .preset-dialog-content input { width:100%; min-height:40px; }
        .preset-dialog-actions { display:flex; justify-content:flex-end; gap:8px; }
        .preset-dialog-actions button { min-height:38px; padding:7px 12px; }
        .sr-only { position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip:rect(0,0,0,0); white-space:nowrap; border:0; }
        .filter-summary { width:100%; min-height:38px; display:flex; align-items:center; font-weight:700; }
        .filter-summary::marker { color:var(--muted); }
        .filter-toggle-button { display:inline-flex; flex:0 0 32px; align-items:center; justify-content:center; width:32px; height:32px; border-radius:6px; text-decoration:none; font-size:1.25rem; line-height:1; font-weight:800; color:white; background:var(--primary); }
        .logout-form { margin:0; display:flex; }
        .logout-button { min-height:36px !important; height:36px !important; padding:0 12px !important; border:1px solid var(--border) !important; border-radius:6px !important; background:var(--surface) !important; color:var(--text) !important; font-size:.875rem !important; font-weight:650 !important; }
        .logout-button:hover { border-color:var(--bad-border) !important; color:var(--bad-text) !important; }

        details summary {
            cursor: pointer;
        }

        .subject-form {
            margin-top: 16px;
        }

        .subject-grid {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
            gap: 10px;
            margin-bottom: 16px;
        }

        .subject-option {
            display: flex;
            gap: 8px;
            align-items: center;
            min-height: 42px;
            padding: 9px 11px;
            border: 1px solid var(--border);
            border-radius: 6px;
            background: var(--surface-muted);
            color: var(--text);
        }

        .subject-option input {
            width: auto;
            height: auto;
            flex: 0 0 auto;
        }

        .subject-option span {
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .filter-actions {
            display: flex;
            flex-wrap: wrap;
            gap: 10px;
        }

        .button-secondary {
            background: var(--surface-muted);
            color: var(--text);
            border: 1px solid var(--border);
        }

        .button-secondary:hover {
            background: #e8edf5;
        }

        .week-navigation {
            display: grid;
            grid-template-columns: minmax(190px, 1fr) minmax(240px, 1.25fr) minmax(190px, 1fr);
            gap: 14px;
            align-items: center;
            width: 100%;
        }

        .week-nav-button {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 8px;
            min-height: 46px;
            padding: 6px 10px;
            border: 1px solid var(--border);
            border-radius: 7px;
            background: var(--surface-muted);
            color: var(--text);
            text-decoration: none;
            font-weight: 900;
        }

        .week-nav-button--current {
            background: var(--primary);
            border-color: var(--primary);
            color: white;
        }

        .week-nav-button--current:hover {
            background: var(--primary-dark);
            border-color: var(--primary-dark);
        }

        .week-nav-button:hover {
            background: var(--surface);
            border-color: var(--border);
            color: var(--muted);
        }

        .week-nav-button--current-choice { background: var(--primary); border-color: var(--primary); color: white; }
        .week-nav-button--current-choice:hover { background: var(--primary-dark); border-color: var(--primary-dark); }
        .week-nav-button--current-choice.week-nav-button--is-current { background: var(--surface-muted); border-color: var(--border); color: var(--text); }
        .week-nav-button--current-choice.week-nav-button--is-current:hover { background: var(--surface); border-color: var(--border); }

        .week-nav-button small {
            font-size: 0.85rem;
        }

        .week-table-wrap {
            overflow-x: auto;
            background: var(--surface);
            border: 1px solid var(--border);
            border-radius: 8px;
        }

        .week-table {
            width: 100%;
            min-width: 760px;
            border-collapse: collapse;
            table-layout: fixed;
        }

        .week-table th,
        .week-table td {
            border-bottom: 1px solid var(--border);
            border-right: 1px solid var(--border);
            padding: 6px;
            vertical-align: top;
        }

        .week-table th:last-child,
        .week-table td:last-child {
            border-right: 0;
        }

        .week-table tr:last-child th,
        .week-table tr:last-child td {
            border-bottom: 0;
        }

        .week-table thead th {
            position: sticky;
            top: 0;
            z-index: 2;
            background: var(--surface-muted);
            font-size: 0.9rem;
            overflow: hidden;
        }

        .week-table thead th[data-plan-date] > *:not(.day-info-marker) {
            position: relative;
            z-index: 1;
        }

        .day-head-marker {
            position: relative;
            display: inline-flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            width: fit-content;
            max-width: calc(100% - 4px);
            margin: 0 auto;
            padding: 0.22rem 0.88rem 0.26rem;
            box-sizing: border-box;
            line-height: 1.15;
            overflow-wrap: anywhere;
        }

        .day-head-marker > * {
            position: relative;
            z-index: 1;
        }

        .week-table thead th.day-head--today::after {
            content: "";
            position: absolute;
            right: 0;
            top: 0;
            left: 0;
            height: 2px;
            opacity: .72;
            background: var(--primary);
            pointer-events: none;
        }

        .week-table thead span,
        .week-table thead small {
            display: block;
        }

        .week-table thead small {
            color: var(--muted);
            font-weight: 700;
            max-width: 100%;
            overflow-wrap: anywhere;
        }

        .week-table thead .day-free-label {
            color: var(--primary);
        }

        .period-head {
            width: 44px;
            background: var(--surface-muted);
            text-align: center;
            font-weight: 900;
        }

        .week-empty {
            min-height: 58px;
            display: grid;
            place-items: center;
            color: var(--muted);
            font-weight: 700;
        }

        .week-lesson {
            position: relative;
            margin-bottom: 6px;
        }

        .week-lesson:last-child {
            margin-bottom: 0;
        }

        .week-lesson summary {
            display: grid;
            gap: 2px;
            min-height: 58px;
            padding: 7px;
            border: 1px solid transparent;
            border-radius: 6px;
            background: transparent;
            list-style: none;
        }

        .week-lesson summary::-webkit-details-marker {
            display: none;
        }

        .week-lesson--changed summary {
            background: var(--changed-bg);
            border-color: var(--changed-border);
        }

        .week-lesson--partial summary {
            background: var(--medium-bg);
            border-color: var(--medium-border);
        }

        .week-lesson .changed-field,
        .popup-row .changed-field {
            color: var(--bad-text);
        }

        .week-lesson.popup-fixed {
            z-index: 60;
        }

        .week-lesson strong,
        .week-lesson span {
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .week-lesson strong {
            font-size: 0.88rem;
        }

        .week-lesson span {
            color: var(--muted);
            font-size: 0.78rem;
            font-weight: 700;
        }

        .popup-content {
            position: absolute;
            z-index: 20;
            left: 0;
            top: calc(100% + 6px);
            width: min(310px, calc(100vw - 32px));
            padding: 14px;
            background: var(--surface);
            border: 1px solid var(--border);
            border-radius: 8px;
            box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
        }

        .week-lesson.popup-open-up .popup-content {
            top: auto;
            bottom: calc(100% + 6px);
        }

        .week-lesson.popup-open-left .popup-content {
            right: 0;
            left: auto;
        }

        .week-lesson.popup-fixed .popup-content {
            position: fixed;
            z-index: 61;
            top: var(--popup-top);
            right: auto;
            bottom: auto;
            left: var(--popup-left);
            transform: none;
            max-height: calc(100vh - 24px);
            overflow-y: auto;
        }

        .popup-row {
            display: grid;
            grid-template-columns: 78px 1fr;
            gap: 10px;
            padding: 7px 0;
            border-bottom: 1px solid var(--border);
        }

        .popup-row:last-child {
            border-bottom: 0;
        }

        .popup-row span {
            color: var(--muted);
            font-size: 0.82rem;
            font-weight: 800;
        }

        .popup-row strong {
            min-width: 0;
            overflow-wrap: anywhere;
        }

        .day-info-marker {
            position: absolute;
            top: 4px;
            right: 4px;
            z-index: 3;
            margin: 0;
        }

        .day-info-marker summary {
            display: grid;
            place-items: center;
            width: 16px;
            height: 16px;
            min-height: 0;
            min-width: 0;
            flex: none;
            box-sizing: border-box;
            padding: 0;
            border: 1px solid var(--border);
            border-radius: 50%;
            background: var(--surface-muted);
            color: var(--primary);
            font-size: 0.68rem;
            font-weight: 900;
            font-style: italic;
            line-height: 1;
            cursor: pointer;
            list-style: none;
        }

        .day-info-marker summary::-webkit-details-marker {
            display: none;
        }

        .day-info-popup {
            left: 50%;
            transform: translateX(-50%);
            max-height: min(320px, calc(100vh - 24px));
            overflow-y: auto;
            text-align: left;
            white-space: normal;
        }

        .week-lesson.day-info-marker.popup-open-left .popup-content {
            right: auto;
        }

        .day-info-popup p {
            margin: 0 0 8px;
            font-size: 0.82rem;
            line-height: 1.4;
        }

        .day-info-popup p:last-child {
            margin-bottom: 0;
        }

        @media (max-width: 900px) {
            main {
                width: min(100% - 14px, 900px);
            }

            .week-table {
                min-width: 0;
            }

            .week-table th,
            .week-table td {
                padding: 4px;
            }

            .period-head {
                width: 32px;
                font-size: 0.78rem;
            }

            .week-table thead th {
                font-size: 0.74rem;
            }

            .day-head-marker {
                max-width: calc(100% - 2px);
                padding: 0.16rem 0.44rem 0.18rem;
            }

            .week-table thead small {
                font-size: 0.66rem;
            }

            .week-lesson summary {
                min-height: 48px;
                padding: 5px;
                border-radius: 6px;
            }

            .day-info-marker summary {
                width: 16px;
                height: 16px;
                min-height: 0;
                padding: 0;
                border-radius: 50%;
            }

            .week-lesson strong {
                font-size: 0.72rem;
            }

            .week-lesson span {
                font-size: 0.62rem;
            }

            .week-empty {
                min-height: 48px;
                font-size: 0.7rem;
            }

            .subject-grid {
                grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
            }
        }

        @media (max-width: 620px) {
            main {
                width: calc(100% - 8px);
                padding: 10px 0;
            }

            .brand h1 {
                font-size: 1.55rem;
            }

            .brand p,
            .meta {
                font-size: 0.82rem;
            }

            .panel,
            .message,
            .filter-card {
                padding: 12px;
                border-radius: 14px;
            }

            .class-message {
                display: grid;
                grid-template-columns: 1fr auto;
                align-items: center;
            }

            .class-message .block-switch { justify-self: end; margin-left: 0; }

            .class-message .class-select {
                grid-column: 1 / -1;
                width: 100%;
            }

            .week-navigation {
                grid-template-columns: 1fr 1.25fr 1fr;
                gap: 10px;
            }

            .week-nav-button {
                min-height: 48px;
                padding: 6px 8px;
                gap: 4px;
            }

            .week-nav-button small {
                font-size: 0.72rem;
            }

            .filter-actions {
                display: grid;
                grid-template-columns: 1fr;
            }

            .filter-actions button,
            .filter-actions .button,
            .filter-actions a {
                width: 100%;
                justify-content: center;
                box-sizing: border-box;
            }

            .subject-grid {
                grid-template-columns: repeat(2, minmax(0, 1fr));
            }

            .week-table-wrap {
                border-radius: 12px;
            }

            .week-table th,
            .week-table td {
                padding: 3px;
            }

            .period-head {
                width: 26px;
                font-size: 0.68rem;
            }

            .week-table thead th {
                font-size: 0.66rem;
            }

            .day-head-marker {
                display: flex;
                width: 100%;
                max-width: 100%;
                padding: 0.1rem 0.08rem 0.12rem;
            }

            .week-table thead small {
                font-size: 0.58rem;
            }

            .week-lesson summary {
                min-height: 42px;
                padding: 4px;
            }

            .day-info-marker summary {
                width: 16px;
                height: 16px;
                min-height: 0;
                padding: 0;
                border-radius: 50%;
            }

            .week-lesson strong {
                font-size: 0.64rem;
            }

            .week-lesson span {
                font-size: 0.56rem;
            }

            .week-empty {
                min-height: 42px;
                font-size: 0.62rem;
            }

            .popup-content {
                width: min(340px, calc(100vw - 24px));
            }

            .filter-card { padding: 12px; }
            .filter-card-header { gap: 5px; }
            .filter-preset-controls { gap:3px; }
            .filter-preset-select { min-height:32px; padding-inline:4px; font-size:.7rem; }
            .filter-preset-action { min-height:32px !important; padding-inline:6px !important; font-size:.68rem !important; }
        }
    </style></head><body><main><header class="topbar"><div class="brand"><h1>Vertretungsplan</h1>${renderIdentity(options.sessionUsername)}</div>${renderNavigation(options, nonce)}</header><section class="panel"><div class="selected-week-label">Ausgewählte Woche: <strong>${escapeHtml(pageTitle || `${formatDate(selectedDate, true)} ${abWeek(selectedDate)}`)}</strong></div>${navigation}<div class="meta">Neuester Planstand: ${escapeHtml(timestamp === 'unbekannt' ? 'Keine Plandaten verfügbar' : timestamp)}</div></section>${content}</main>${renderThemeScript(nonce)}${renderTodayMarkerScript(nonce)}${renderPopupPositioningScript(nonce)}<script nonce="${escapeHtml(nonce)}">document.querySelector('[data-plan-class-select]')?.addEventListener('change',event=>window.location.assign(event.currentTarget.value));</script>${presetScript}${versionScript}</body></html>`;
}

function renderIdentity(username?: string | null): string {
  return username ? `<div class="session-user-identity" title="Aktuell angemeldet"><span>${escapeHtml(username)}</span></div>` : '';
}

function renderNavigation(options: PlanPageOptions, nonce: string): string {
  const csrf = options.logoutCsrfToken;
  const canChangePin = Boolean(options.canChangePin && csrf);
  const force = options.forcePinChange ?? false;
  const pinModal = canChangePin ? `<dialog class="pin-modal"${force || options.pinModalError || options.pinModalChanged ? ' open' : ''} data-pin-modal data-force-pin-change="${force ? '1' : '0'}"><form method="post" action="/pin-aendern"><input type="hidden" name="csrf_token" value="${escapeHtml(csrf!)}"><h2>Persönliche PIN festlegen</h2>${options.pinModalError ? `<p>${escapeHtml(options.pinModalError)}</p>` : options.pinModalChanged ? '<p>Deine PIN wurde geändert.</p>' : ''}<label>Neue PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" required autocomplete="new-password"></label><label>Neue PIN wiederholen<input name="pin_confirm" type="password" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" required autocomplete="new-password"></label><button type="submit">PIN speichern</button>${force ? '<button type="submit" formaction="/logout" formnovalidate>Abmelden</button>' : '<button type="button" data-pin-modal-close>Schließen</button>'}${renderLegalLinks()}</form></dialog><script nonce="${escapeHtml(nonce)}">(()=>{const dialog=document.querySelector('[data-pin-modal]');if(!dialog)return;const force=dialog.dataset.forcePinChange==='1';const open=()=>{if(dialog.open&&!dialog.matches(':modal'))dialog.removeAttribute('open');if(!dialog.open)dialog.showModal()};document.querySelectorAll('[data-pin-modal-open]').forEach(button=>button.addEventListener('click',open));document.querySelectorAll('[data-pin-modal-close]').forEach(button=>button.addEventListener('click',()=>{if(!force)dialog.close()}));dialog.addEventListener('cancel',event=>{if(force)event.preventDefault()});dialog.querySelectorAll('input[type=password]').forEach(input=>input.addEventListener('input',()=>input.value=input.value.replace(/\\D/g,'').slice(0,4)));if(dialog.hasAttribute('open')){window.history.replaceState(null,'','/');window.setTimeout(open,0)}})();</script>` : '';
  return renderVpNavigation({
    active: 'classes',
    sessionUsername: options.sessionUsername,
    csrfToken: csrf,
    canChangePin,
    isAdmin: options.isAdmin,
    adminMode: options.adminMode,
    adminModeExpiresAt: options.adminModeExpiresAt,
    pinModal,
  });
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
