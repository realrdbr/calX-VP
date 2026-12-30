import type { Lesson, Plan, PlanClass } from '../types.ts';
import {
  addDays, adjacentSchoolWeek, dateIso, escapeHtml, formatDate, formatTimestamp,
  formatWeekValue, getAbWeekLabel, schoolWeek,
} from './web-utils.ts';

export type TimetableLesson = Lesson & {
  fach?: string | null;
  fachmeta?: string | null;
  klassen?: readonly string[];
  lehrer?: readonly string[];
  räume?: readonly string[];
  beginn?: Date | string | null;
  ende?: Date | string | null;
  änderung?: boolean;
  ausfall?: boolean;
  info?: string | null;
  kursnummer?: string | number | null;
  fachänderung?: boolean;
  klassenänderung?: boolean;
  lehreränderung?: boolean;
  raumänderung?: boolean;
};

export type TimetableClass = PlanClass & {
  stunden?: Record<string | number, readonly TimetableLesson[]>;
  kurse?: Record<string | number, { kürzel?: string | null; fach?: string | null; lehrer?: string | null }>;
};

export type TimetablePlan = Omit<Plan, 'datum' | 'zeitstempel'> & {
  datum?: Date | string | null;
  zeitstempel?: Date | string | null;
  klassen?: Record<string, TimetableClass>;
  lehrer?: Record<string, TimetableClass>;
  stunden?: Record<string | number, readonly TimetableLesson[]>;
  zusatzinfo?: string | null;
  week_type?: string;
};

export type WeekPlans = ReadonlyMap<Date | string, TimetablePlan | null> | Readonly<Record<string, TimetablePlan | null>>;
export type LessonsByPeriod = Record<number, Record<string, TimetableLesson[]>>;

export function entriesOfWeek(week: WeekPlans): Array<[string, TimetablePlan | null]> {
  const entries = week instanceof Map ? [...week.entries()] : Object.entries(week);
  return entries.map(([key, plan]): [string, TimetablePlan | null] => [typeof key === 'string' ? key : dateIso(key), plan])
    .sort(([a], [b]) => a.localeCompare(b));
}

export function dateFromKey(key: string): Date {
  return new Date(`${key}T00:00:00`);
}

export function hasValue(value: unknown): boolean {
  return !['', '-', '--', '---', '–', '—'].includes(String(value ?? '').trim());
}

export function isCancelled(lesson: TimetableLesson): boolean {
  return !hasValue(lesson.fach) && !(lesson.lehrer ?? []).some(hasValue)
    && !(lesson.räume ?? []).some(hasValue) && Boolean(String(lesson.info ?? '').trim());
}

export function detailSignature(lesson: TimetableLesson): string {
  return JSON.stringify([isCancelled(lesson), lesson.änderung ?? false, lesson.info ?? null]);
}

export function formatTime(value?: Date | string | null): string {
  if (!value) return '';
  if (value instanceof Date) {
    return `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}`;
  }
  const match = value.match(/(?:T|^)(\d{1,2}):(\d{2})/);
  return match ? `${match[1].padStart(2, '0')}:${match[2]}` : '';
}

export function formatTuple(values?: readonly unknown[] | null): string {
  return values?.length ? values.map(String).join(', ') : '-';
}

export function lessonStatusText(lesson: TimetableLesson): string {
  return isCancelled(lesson) ? 'Ausfall' : lesson.änderung ? 'Vertretung' : 'Regulär';
}

export function normalizeTeacherLesson(lesson: TimetableLesson, className: string): TimetableLesson {
  if (lesson.klassen) return lesson;
  return { ...lesson, klassen: [className] };
}

export function naturalSortKey(value: string): Array<number | string> {
  return value.match(/\d+|\D+/g)?.map(part => /^\d+$/.test(part) ? Number(part) : part.toLowerCase()) ?? [];
}

export function naturalCompare(a: string, b: string): number {
  const left = naturalSortKey(a);
  const right = naturalSortKey(b);
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const leftPart = left[index];
    const rightPart = right[index];
    if (leftPart === rightPart) continue;
    if (typeof leftPart === 'number' && typeof rightPart === 'number') return leftPart - rightPart;
    return String(leftPart).localeCompare(String(rightPart), 'de');
  }
  return left.length - right.length;
}

export function weekVersion(week: WeekPlans): string {
  return entriesOfWeek(week).map(([key, plan]) => {
    const state = plan?.unterrichtsfrei ? 'frei' : plan ? 'vorhanden' : 'fehlend';
    const stamp = parseTimestamp(plan?.zeitstempel);
    return `${key}:${state}:${stamp ? formatTimestamp(stamp) : ''}`;
  }).join('|');
}

export function weekTitle(week: WeekPlans): string {
  const entries = entriesOfWeek(week);
  if (!entries.length) return 'Woche';
  return `${formatDate(dateFromKey(entries[0][0]))} - ${formatDate(dateFromKey(entries.at(-1)![0]), true)} ${getAbWeekLabel(dateFromKey(entries[0][0]))}`;
}

export function latestTimestampText(week: WeekPlans): string {
  const stamps = entriesOfWeek(week).map(([, plan]) => parseTimestamp(plan?.zeitstempel))
    .filter((stamp): stamp is Date => stamp !== null);
  if (!stamps.length) return 'unbekannt';
  return formatTimestamp(new Date(Math.max(...stamps.map(stamp => stamp.getTime()))));
}

export function parseTimestamp(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function renderDayInfoMarker(plan?: TimetablePlan | null): string {
  const info = plan?.zusatzinfo?.trim();
  if (!info) return '';
  const body = info.split(/\r?\n/).map(line => line.trim()
    ? `<p>${escapeHtml(line)}</p>` : '<br>').join('');
  return `<details class="week-lesson day-info-marker"><summary aria-label="Zusätzliche Informationen zum Tag" title="Zusätzliche Informationen zum Tag">i</summary><div class="popup-content day-info-popup">${body}</div></details>`;
}

export function renderWeekNavigation(
  selectedDate: Date,
  selectedValue: string | null,
  blockMode: boolean,
  route: string,
  selectionKey: string,
  filtersActive?: boolean,
): string {
  const previous = adjacentSchoolWeek(selectedDate, -1);
  const next = adjacentSchoolWeek(selectedDate, 1);
  const current = schoolWeek(new Date());
  const selectedMonday = schoolWeek(selectedDate);
  const makeQuery = (date: Date): string => {
    const params = new URLSearchParams({ woche: formatWeekValue(date) });
    if (selectedValue) params.set(selectionKey, selectedValue);
    if (filtersActive === false) params.set('show_all', '1');
    if (blockMode) params.set('block', '1');
    return `${route}?${params.toString()}`;
  };
  const isCurrentSelected = dateIso(current) === dateIso(selectedMonday);
  const currentClass = isCurrentSelected ? ' week-nav-button--is-current' : '';
  return `<div class="week-navigation" aria-label="Wochennavigation"><a class="week-nav-button" href="${escapeHtml(makeQuery(previous))}" aria-label="Vorherige Woche"><small>Zurück</small></a><a class="week-nav-button week-nav-button--current-choice${currentClass}" href="${escapeHtml(makeQuery(current))}"><small>Aktuelle Woche</small></a><a class="week-nav-button" href="${escapeHtml(makeQuery(next))}" aria-label="Nächste Woche"><small>Weiter</small></a></div>`;
}

export function renderLessonDetails(lesson: TimetableLesson, includeClass = false): string {
  const cancelled = isCancelled(lesson);
  const fieldChanges = {
    fach: Boolean(lesson.fachänderung),
    klassen: Boolean(lesson.klassenänderung),
    lehrer: Boolean(lesson.lehreränderung),
    räume: Boolean(lesson.raumänderung),
  };
  const changedFieldCount = Object.values(fieldChanges).filter(Boolean).length;
  const partialChange = !cancelled && changedFieldCount > 0 && changedFieldCount < Object.keys(fieldChanges).length;
  const rows: Array<[string, string, boolean]> = [
    ['Zeit', `${formatTime(lesson.beginn)} - ${formatTime(lesson.ende)}`, false],
  ];
  if (includeClass) rows.push(['Klasse', formatTuple(lesson.klassen), fieldChanges.klassen]);
  rows.push(
    ['Fach', lesson.fach || '-', fieldChanges.fach],
    ['Lehrer', formatTuple(lesson.lehrer), fieldChanges.lehrer],
    ['Raum', formatTuple(lesson.räume), fieldChanges.räume],
    ['Status', lessonStatusText(lesson), false],
    ['Info', lesson.info || '-', false],
  );
  return rows.map(([label, value, changed]) => {
    const changedClass = partialChange && changed ? ' class="changed-field"' : '';
    return `<div class="popup-row"><span${changedClass}>${escapeHtml(label)}</span><strong${changedClass}>${escapeHtml(value)}</strong></div>`;
  }).join('');
}

export function renderLessonCell(
  lessons: readonly TimetableLesson[],
  periodLabels?: readonly number[],
  showTeachers = false,
  roomPerspective = false,
): string {
  if (!lessons.length) return '<div class="week-empty">-</div>';
  return lessons.map((lesson, index) => {
    const fieldChanges = {
      fach: Boolean(lesson.fachänderung),
      klassen: Boolean(lesson.klassenänderung),
      lehrer: Boolean(lesson.lehreränderung),
      räume: Boolean(lesson.raumänderung),
    };
    const changedFieldCount = Object.values(fieldChanges).filter(Boolean).length;
    const cancelled = isCancelled(lesson);
    const unexpectedRoomChange = roomPerspective && Boolean(lesson.raumänderung);
    const sameRoomAssignmentIdentity = !fieldChanges.klassen || !fieldChanges.lehrer;
    const changedSubjectOutsideRoomView = !roomPerspective && fieldChanges.fach;
    const partialChange = !unexpectedRoomChange && !changedSubjectOutsideRoomView && !cancelled
      && (!roomPerspective || sameRoomAssignmentIdentity)
      && changedFieldCount > 0 && changedFieldCount < Object.keys(fieldChanges).length;
    const changed = cancelled || lesson.änderung || changedFieldCount > 0;
    const stateClass = partialChange ? 'week-lesson--partial' : changed ? 'week-lesson--changed' : '';
    const changedFieldClass = (fieldChanged: boolean): string =>
      partialChange && fieldChanged ? ' class="changed-field"' : '';
    const label = periodLabels && index < periodLabels.length
      ? `<span class="lesson-period-label">${periodLabels[index]}. Stunde</span>` : '';
    const third = showTeachers ? formatTuple(lesson.lehrer) : formatTuple(lesson.räume);
    const thirdChanged = showTeachers ? fieldChanges.lehrer : fieldChanges.räume;
    return `<details class="week-lesson ${stateClass}"><summary><strong${changedFieldClass(fieldChanges.fach)}>${escapeHtml(cancelled ? '-' : lesson.fach || '-')}</strong>${label}<span${changedFieldClass(fieldChanges.klassen)}>${escapeHtml(formatTuple(lesson.klassen))}</span><span${changedFieldClass(thirdChanged)}>${escapeHtml(third)}</span></summary><div class="popup-content">${renderLessonDetails(lesson, true)}</div></details>`;
  }).join('');
}

export function renderPopupPositioningScript(nonce: string): string {
  return `<script nonce="${escapeHtml(nonce)}">(()=>{const margin=12,gap=8;document.addEventListener('click',event=>{const target=event.target;const clicked=target instanceof Element?target.closest('details.week-lesson'):null;document.querySelectorAll('details.week-lesson[open]').forEach(item=>{if(item!==clicked)item.open=false})});document.querySelectorAll('details.week-lesson').forEach(item=>{const popup=item.querySelector('.popup-content'),summary=item.querySelector('summary');if(!popup||!summary)return;const removePositioning=()=>{item.classList.remove('popup-fixed','popup-open-up','popup-open-left');item.style.removeProperty('--popup-top');item.style.removeProperty('--popup-left');popup.style.removeProperty('width');popup.style.removeProperty('max-height');popup.style.removeProperty('overflow-y');window.removeEventListener('resize',position);window.removeEventListener('scroll',position,true)};const position=()=>{if(!item.open)return;const viewportWidth=document.documentElement.clientWidth||window.innerWidth,viewportHeight=window.innerHeight,widthLimit=viewportWidth<=620?340:310;popup.style.width=Math.max(1,Math.min(widthLimit,viewportWidth-margin*2))+'px';popup.style.maxHeight=Math.max(1,viewportHeight-margin*2)+'px';popup.style.overflowY='auto';const anchor=summary.getBoundingClientRect(),box=popup.getBoundingClientRect(),width=Math.min(box.width,viewportWidth-margin*2),height=Math.min(box.height,viewportHeight-margin*2);const left=Math.max(margin,Math.min(anchor.left,viewportWidth-margin-width));let top=anchor.bottom+gap;if(top+height>viewportHeight-margin&&anchor.top-height-gap>=margin)top=anchor.top-height-gap;top=Math.max(margin,Math.min(top,viewportHeight-margin-height));item.style.setProperty('--popup-top',top+'px');item.style.setProperty('--popup-left',left+'px');item.classList.add('popup-fixed')};summary.addEventListener('click',()=>window.requestAnimationFrame(position));item.addEventListener('toggle',()=>{if(item.open){window.addEventListener('resize',position);window.addEventListener('scroll',position,true);position()}else removePositioning()})})})();</script>`;
}

export function getPeriodEntries(plan: TimetablePlan | null): Array<[number, readonly TimetableLesson[]]> {
  if (!plan) return [];
  return Object.entries(plan.stunden ?? {}).map(([period, lessons]) => [Number(period), lessons]);
}

export function makeWeekMap(entries: readonly [Date, TimetablePlan | null][]): Map<string, TimetablePlan | null> {
  return new Map(entries.map(([date, plan]) => [dateIso(date), plan]));
}

export function addWeekDates(start: Date, count: number): Date[] {
  return Array.from({ length: count }, (_, index) => addDays(start, index));
}

export { dateIso, formatDate, formatTimestamp, addDays, adjacentSchoolWeek, getAbWeekLabel };
