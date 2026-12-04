import {
  COMMON_CSS, createScriptNonce, escapeHtml, formatWeekValue,
  renderLegalLinks, renderThemeScript, renderTodayMarkerScript, renderVpNavigation,
} from './web-utils.ts';
import {
  TimetableLesson, TimetablePlan, WeekPlans, LessonsByPeriod, adjacentSchoolWeek,
  dateFromKey, dateIso, detailSignature, entriesOfWeek, formatDate, formatTime,
  formatTimestamp, formatTuple, getAbWeekLabel, hasValue, isCancelled,
  latestTimestampText, naturalCompare, normalizeTeacherLesson, renderDayInfoMarker,
  parseTimestamp, renderLessonCell, renderLessonDetails, renderPopupPositioningScript,
  renderWeekNavigation as scheduleNavigation,
  weekTitle, weekVersion,
} from './schedule-utils.ts';

export { normalizeTeacherLesson };

export interface TeacherPageData {
  weekPlans?: WeekPlans;
  nextWeekPlans?: WeekPlans;
  cataloguePlans?: readonly (TimetablePlan | null)[];
  /** Supply a cache-only official week lookup to resolve otherwise unassigned cancellation lessons. */
  normalWeekFor?: (date: Date) => WeekPlans | undefined;
}

export interface TeacherPageOptions {
  errorMessage?: string | null;
  logoutCsrfToken?: string | null;
  canChangePin?: boolean;
  forcePinChange?: boolean;
  isAdmin?: boolean;
  adminMode?: boolean;
  adminModeExpiresAt?: number | null;
  pinModalError?: string | null;
  pinModalChanged?: boolean;
  sessionUsername?: string | null;
  blockMode?: boolean;
  pageTitle?: string;
  pageActive?: 'classes' | 'teachers' | 'rooms' | 'notifications';
  pageContent?: string | null;
  pageNavigation?: string | null;
  nonce?: string;
  data?: TeacherPageData;
}

function classEntries(plan: TimetablePlan): Array<[string, TimetablePlan['klassen'] extends Record<string, infer T> | undefined ? T : never]> {
  return Object.entries(plan.klassen ?? {}) as Array<[string, NonNullable<TimetablePlan['klassen']>[string]]>;
}

function teacherEntries(plan: TimetablePlan): Array<[string, TimetablePlan['lehrer'] extends Record<string, infer T> | undefined ? T : never]> {
  return Object.entries(plan.lehrer ?? {}) as Array<[string, NonNullable<TimetablePlan['lehrer']>[string]]>;
}

function mapValue(week: WeekPlans, key: string): TimetablePlan | null | undefined {
  if (week instanceof Map) return week.get(key) ?? [...week.entries()].find(([date]) =>
    typeof date !== 'string' && dateIso(date) === key)?.[1];
  return week[key];
}

function courseTeacher(planClass: NonNullable<TimetablePlan['klassen']>[string], lesson: TimetableLesson): string | undefined {
  const course = planClass.kurse?.[lesson.kursnummer ?? ''];
  return course?.lehrer || undefined;
}

function addCancelledAssignments(
  plan: TimetablePlan,
  planDate: Date,
  normalWeekFor?: TeacherPageData['normalWeekFor'],
): Array<{ teacher: string; period: number; lesson: TimetableLesson }> {
  const result: Array<{ teacher: string; period: number; lesson: TimetableLesson }> = [];
  let normalWeek: WeekPlans | undefined;
  for (const [className, item] of classEntries(plan)) {
    for (const [periodValue, lessons] of Object.entries(item.stunden ?? {})) {
      for (const lesson of lessons) {
        if (!isCancelled(lesson) || (lesson.lehrer ?? []).some(hasValue)) continue;
        const period = Number(periodValue);
        let teachers = [courseTeacher(item, lesson)].filter((value): value is string => Boolean(value));
        if (!teachers.length) {
          if (normalWeek === undefined) normalWeek = normalWeekFor?.(planDate) ?? new Map();
          const normal = mapValue(normalWeek, dateIso(planDate));
          const normalClass = normal?.klassen?.[className];
          let candidates = normalClass?.stunden?.[period] ?? [];
          if (lesson.kursnummer !== undefined && lesson.kursnummer !== null) {
            candidates = candidates.filter(itemLesson => itemLesson.kursnummer === lesson.kursnummer);
          }
          if (candidates.length === 1) teachers = [...(candidates[0].lehrer ?? [])];
        }
        for (const teacher of teachers.filter(hasValue)) {
          result.push({ teacher: String(teacher), period, lesson: normalizeTeacherLesson(lesson, className) });
        }
      }
    }
  }
  return result;
}

export function getAvailableTeachers(
  weekPlans: WeekPlans,
  cataloguePlans: readonly (TimetablePlan | null)[] = [],
  normalWeekFor?: TeacherPageData['normalWeekFor'],
): string[] {
  const teachers = new Set<string>();
  const collect = (plan: TimetablePlan | null, date: Date): void => {
    if (!plan) return;
    for (const { teacher } of addCancelledAssignments(plan, date, normalWeekFor)) teachers.add(teacher);
    const direct = teacherEntries(plan);
    if (direct.length) {
      for (const [name] of direct) if (hasValue(name)) teachers.add(name.trim());
      return;
    }
    for (const [, item] of classEntries(plan)) {
      for (const lessons of Object.values(item.stunden ?? {})) {
        for (const lesson of lessons) {
          for (const teacher of lesson.lehrer ?? []) if (hasValue(teacher)) teachers.add(teacher.trim());
        }
      }
    }
  };
  for (const [key, plan] of entriesOfWeek(weekPlans)) collect(plan, dateFromKey(key));
  for (const plan of cataloguePlans) if (plan) {
    const date = plan.datum instanceof Date ? plan.datum
      : typeof plan.datum === 'string' ? new Date(`${plan.datum.slice(0, 10)}T00:00:00`) : new Date();
    collect(plan, Number.isNaN(date.getTime()) ? new Date() : date);
  }
  return [...teachers].filter(Boolean).sort((a, b) => a.localeCompare(b, 'de'));
}

export function collectTeacherLessons(
  weekPlans: WeekPlans,
  selectedTeacher: string,
  normalWeekFor?: TeacherPageData['normalWeekFor'],
): LessonsByPeriod {
  const result: LessonsByPeriod = {};
  const add = (period: number, date: string, lesson: TimetableLesson): void => {
    result[period] ??= {};
    result[period][date] ??= [];
    result[period][date].push(lesson);
  };
  for (const [date, plan] of entriesOfWeek(weekPlans)) {
    if (!plan) continue;
    const teacherPlan = plan.lehrer?.[selectedTeacher];
    if (teacherPlan) {
      for (const [period, lessons] of Object.entries(teacherPlan.stunden ?? {})) {
        for (const lesson of lessons) add(Number(period), date, lesson);
      }
    } else {
      for (const [className, item] of classEntries(plan)) {
        for (const [period, lessons] of Object.entries(item.stunden ?? {})) {
          for (const lesson of lessons) {
            if ((lesson.lehrer ?? []).includes(selectedTeacher)) {
              add(Number(period), date, normalizeTeacherLesson(lesson, className));
            }
          }
        }
      }
    }
    for (const assignment of addCancelledAssignments(plan, dateFromKey(date), normalWeekFor)) {
      if (assignment.teacher !== selectedTeacher) continue;
      const current = result[assignment.period]?.[date] ?? [];
      if (!current.some(item => item === assignment.lesson || (
        item.kursnummer === assignment.lesson.kursnummer && item.info === assignment.lesson.info
        && item.fach === assignment.lesson.fach && item.klassen?.join() === assignment.lesson.klassen?.join()
      ))) add(assignment.period, date, assignment.lesson);
    }
  }
  return result;
}

export function renderTeacherSelection(
  weekPlans: WeekPlans,
  selectedDate: Date,
  availableTeachers = getAvailableTeachers(weekPlans),
): string {
  const choices = availableTeachers.map(teacher => {
    const query = new URLSearchParams({ woche: formatWeekValue(selectedDate), lehrer: teacher });
    return `<a class="choice-card" href="/lehrer?${escapeHtml(query.toString())}">${escapeHtml(teacher)}</a>`;
  }).join('');
  if (!choices) return '<p class="empty">Für diese Woche liegen noch keine Plandaten vor. Die Lehrerauswahl erscheint, sobald der Wochenplan geladen ist.</p>';
  return `<section class="message"><h2>Lehrer auswählen</h2></section><section class="choice-grid">${choices}</section>`;
}

export function renderTeacherDayInfoMarker(plan: TimetablePlan | null): string {
  return renderDayInfoMarker(plan);
}

export function renderTeacherLessonDetails(lesson: TimetableLesson): string {
  return renderLessonDetails(lesson, true);
}

export function renderTeacherLessonCell(
  lessons: readonly TimetableLesson[],
  periodLabels?: readonly number[],
  options: { showTeachers?: boolean } = {},
): string {
  return renderLessonCell(lessons, periodLabels, options.showTeachers ?? false);
}

export function renderTeacherWeekTable(
  weekPlans: WeekPlans,
  selectedTeacher: string,
  blockMode = false,
  showEmpty = false,
  showTeachers = false,
  normalWeekFor?: TeacherPageData['normalWeekFor'],
  roomPerspective = false,
): string {
  const lessons = collectTeacherLessons(weekPlans, selectedTeacher, normalWeekFor);
  const values = entriesOfWeek(weekPlans);
  const hasFreeDays = values.some(([, plan]) => plan?.unterrichtsfrei);
  if (!Object.keys(lessons).length && !showEmpty && !hasFreeDays) {
    return '<p class="empty">Für diesen Lehrer wurden in dieser Woche keine Stunden gefunden.</p>';
  }
  const maxPeriod = Math.max(8, ...Object.keys(lessons).map(Number));
  const headers = values.map(([key, plan]) => {
    const date = dateFromKey(key);
    const dayNames = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
    const todayClass = new Date().getDay() % 6 > 0 && dateIso(new Date()) === key ? ' class="day-head--today"' : '';
    const dayStatus = plan?.unterrichtsfrei ? '<small class="day-free-label">Unterrichtsfrei</small>' : '';
    const planTimestamp = parseTimestamp(plan?.zeitstempel);
    const stamp = planTimestamp ? `<small>Planstand: ${escapeHtml(formatTimestamp(planTimestamp))}</small>` : '';
    return `<th${todayClass} data-plan-date="${key}">${renderDayInfoMarker(plan)}<div class="day-head-marker"><span>${dayNames[date.getDay()]}</span><small>${formatDate(date)} </small>${dayStatus}${stamp}</div></th>`;
  }).join('');
  const periods = Array.from({ length: maxPeriod }, (_, index) => index + 1).filter(period => !blockMode || period % 2 === 1);
  const rows = periods.map(period => {
    const cells = values.map(([key]) => {
      let dayLessons = [...(lessons[period]?.[key] ?? [])];
      let labels: number[] | undefined;
      if (blockMode && period + 1 <= maxPeriod) {
        const second = lessons[period + 1]?.[key] ?? [];
        const signature = (items: readonly TimetableLesson[]) => JSON.stringify(items.map(item =>
          [item.fach, item.klassen ?? [], item.räume ?? [], detailSignature(item)]));
        if (signature(dayLessons) !== signature(second) && JSON.stringify(dayLessons) !== JSON.stringify(second)) {
          labels = [...dayLessons.map(() => period), ...second.map(() => period + 1)];
          dayLessons = dayLessons.concat(second);
        }
      }
      return `<td>${renderLessonCell(dayLessons, labels, showTeachers, roomPerspective)}</td>`;
    }).join('');
    return `<tr><th class="period-head">${blockMode ? (period + 1) / 2 : period}</th>${cells}</tr>`;
  }).join('');
  return `<section class="week-table-wrap"><table class="week-table"><thead><tr><th class="period-head">${blockMode ? 'Bl' : 'Std.'}</th>${headers}</tr></thead><tbody>${rows}</tbody></table></section>`;
}

export function renderTeacherWeekNavigation(
  selectedDate: Date, selectedTeacher: string | null, blockMode = false,
  route = '/lehrer', selectionKey = 'lehrer',
): string {
  return scheduleNavigation(selectedDate, selectedTeacher, blockMode, route, selectionKey);
}

export function renderTeacherPage(selectedDate: Date, selectedTeacher: string | null = null, options: TeacherPageOptions = {}): string {
  const nonce = options.nonce ?? createScriptNonce();
  const blockMode = options.blockMode ?? false;
  const pageTitle = options.pageTitle ?? 'Lehrerplan';
  const pageActive = options.pageActive ?? 'teachers';
  let week = options.data?.weekPlans ?? new Map<string, TimetablePlan | null>();
  let content = '';
  if (options.errorMessage) {
    content = `<section class="message message--error"><h2>Keine Daten verfügbar</h2><p>${escapeHtml(options.errorMessage)}</p></section>`;
  } else {
    const nextWeek = options.data?.nextWeekPlans;
    if (!options.data?.weekPlans) {
      content = '<p class="empty">Plandaten müssen über data.weekPlans an den Renderer übergeben werden.</p>';
    } else {
      week = options.data.weekPlans;
      const catalog = [
        ...entriesOfWeek(week).map(([, plan]) => plan),
        ...(nextWeek ? entriesOfWeek(nextWeek).map(([, plan]) => plan) : []),
        ...(options.data.cataloguePlans ?? []),
      ];
      const teachers = getAvailableTeachers(week, catalog, options.data.normalWeekFor);
      if (options.pageContent !== undefined && options.pageContent !== null) {
        content = options.pageContent;
      } else if (!selectedTeacher || !teachers.includes(selectedTeacher)) {
        content = renderTeacherSelection(week, selectedDate, teachers);
      } else {
        const query = new URLSearchParams({ woche: formatWeekValue(selectedDate), lehrer: selectedTeacher });
        content = `${entriesOfWeek(week).every(([, plan]) => !plan) ? '<p class="empty">Für diese Woche liegen keine Plandaten vor.</p>' : ''}
          <section class="message class-message"><div><h2>Lehrer ${escapeHtml(selectedTeacher)}</h2></div>
          <label class="block-switch"><span>Block-Unterricht</span><input type="checkbox" ${blockMode ? 'checked' : ''} data-teacher-block data-date="${formatWeekValue(selectedDate)}" data-teacher="${escapeHtml(selectedTeacher)}" aria-label="Block-Unterricht umschalten"><span class="block-switch-track" aria-hidden="true"><span></span></span></label>
          <select class="class-select" aria-label="Lehrer auswählen" data-plan-teacher-select>${teachers.map(teacher => {
            const target = new URLSearchParams({ woche: formatWeekValue(selectedDate), lehrer: teacher });
            if (blockMode) target.set('block', '1');
            return `<option value="/lehrer?${escapeHtml(target.toString())}"${teacher === selectedTeacher ? ' selected' : ''}>${escapeHtml(teacher)}</option>`;
          }).join('')}</select></section>${renderTeacherWeekTable(week, selectedTeacher, blockMode, false, false, options.data.normalWeekFor)}`;
        void query;
      }
    }
  }
  const title = weekTitle(week);
  const timestamp = latestTimestampText(week);
  const navigation = options.pageNavigation ?? renderTeacherWeekNavigation(selectedDate, selectedTeacher, blockMode);
  const version = weekVersion(week);
  const safeVersion = JSON.stringify(version).replace(/</g, '\\u003c');
  const versionScript = version ? `<script nonce="${escapeHtml(nonce)}">(() => {const initialVersion=${safeVersion};const checkUrl="/api/plan-version?woche=${formatWeekValue(selectedDate)}";setInterval(()=>fetch(checkUrl,{cache:"no-store"}).then(response=>response.json()).then(data=>{if(data.version!==initialVersion)location.reload()}).catch(()=>{}),5000);})();</script>` : '';
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="/icons/favicon.png" type="image/png"><title>${escapeHtml(pageTitle)}</title><style>${COMMON_CSS}

        main {
            width: min(1320px, calc(100% - 24px));
        }

        .class-message {
            display: flex;
            flex-wrap: wrap;
            gap: 12px;
            align-items: center;
            justify-content: space-between;
        }

        .button-secondary {
            background: var(--surface-muted);
            color: var(--text);
            border: 1px solid var(--border);
        }

        .block-switch { display:inline-flex; align-items:center; gap:8px; min-height:36px; margin-left:auto; color:var(--text); font-size:.82rem; font-weight:700; cursor:pointer; user-select:none; }
        .block-switch input { position:absolute; opacity:0; width:1px; height:1px; }
        .block-switch-track { width:40px; height:22px; padding:2px; border:1px solid var(--border); border-radius:999px; background:var(--surface-muted); transition:background .15s,border-color .15s; }
        .block-switch-track span { display:block; width:16px; height:16px; border-radius:50%; background:var(--muted); transition:transform .15s,background .15s; }
        .block-switch input:checked + .block-switch-track { background:var(--primary); border-color:var(--primary); }
        .block-switch input:checked + .block-switch-track span { transform:translateX(18px); background:#fff; }
        .block-switch input:focus-visible + .block-switch-track { outline:3px solid color-mix(in srgb, var(--primary) 35%, transparent); outline-offset:2px; }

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
            border-color: var(--primary);
        }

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
            background: var(--surface-muted);
            font-size: 0.9rem;
            position: relative;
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
            cursor: pointer;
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
            .message {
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
        }
    </style></head><body><main><header class="topbar"><div class="brand"><h1>${escapeHtml(pageTitle)}</h1>${renderIdentity(options.sessionUsername)}</div>${renderNavigation(pageActive, options, nonce)}</header><section class="panel"><div class="selected-week-label">Ausgewählte Woche: <strong>${escapeHtml(title || `${formatDate(selectedDate, true)} ${getAbWeekLabel(selectedDate)}`)}</strong></div>${navigation}<div class="meta">Neuester Planstand: ${escapeHtml(timestamp === 'unbekannt' ? 'Keine Plandaten verfügbar' : timestamp)}</div></section>${content}</main>${renderThemeScript(nonce)}${renderTodayMarkerScript(nonce)}${renderPopupPositioningScript(nonce)}<script nonce="${escapeHtml(nonce)}">document.querySelector('[data-plan-teacher-select]')?.addEventListener('change',event=>window.location.assign(event.currentTarget.value));document.querySelector('[data-teacher-block]')?.addEventListener('change',event=>{const target=new URLSearchParams({woche:event.currentTarget.dataset.date||'',lehrer:event.currentTarget.dataset.teacher||'',block:event.currentTarget.checked?'1':'0'});location.assign('/lehrer?'+target.toString())});document.querySelector('[data-room-block-url]')?.addEventListener('change',event=>location.assign(event.currentTarget.dataset.roomBlockUrl||'/raeume'));</script>${versionScript}</body></html>`;
}

function renderIdentity(username?: string | null): string {
  return username ? `<div class="session-user-identity" title="Aktuell angemeldet"><span>${escapeHtml(username)}</span></div>` : '';
}

function renderNavigation(active: 'classes' | 'teachers' | 'rooms' | 'notifications', options: TeacherPageOptions, nonce: string): string {
  const csrf = options.logoutCsrfToken;
  const canChangePin = Boolean(options.canChangePin && csrf);
  const pin = canChangePin ? renderPinModal(csrf!, options, nonce) : '';
  return renderVpNavigation({
    active,
    sessionUsername: options.sessionUsername,
    csrfToken: csrf,
    canChangePin,
    isAdmin: options.isAdmin,
    adminMode: options.adminMode,
    adminModeExpiresAt: options.adminModeExpiresAt,
    pinModal: pin,
  });
}

function renderPinModal(csrf: string, options: TeacherPageOptions, nonce: string): string {
  const force = options.forcePinChange ?? false;
  const message = options.pinModalError
    ? `<p>${escapeHtml(options.pinModalError)}</p>`
    : options.pinModalChanged ? '<p>Deine PIN wurde geändert.</p>' : '';
  return `<dialog class="pin-modal"${force || message ? ' open' : ''} data-pin-modal data-force-pin-change="${force ? '1' : '0'}"><form method="post" action="/pin-aendern"><input type="hidden" name="csrf_token" value="${escapeHtml(csrf)}"><h2>Persönliche PIN festlegen</h2>${message}<label>Neue PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" required autocomplete="new-password"></label><label>Neue PIN wiederholen<input name="pin_confirm" type="password" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" required autocomplete="new-password"></label><button type="submit">PIN speichern</button>${force ? '<button type="submit" formaction="/logout" formnovalidate>Abmelden</button>' : `<button type="button" data-pin-modal-close aria-label="Schließen">×</button>`}${renderLegalLinks()}</form></dialog><script nonce="${escapeHtml(nonce)}">(()=>{const dialog=document.querySelector('[data-pin-modal]');if(!dialog)return;const force=dialog.dataset.forcePinChange==='1';document.querySelectorAll('[data-pin-modal-open]').forEach(button=>button.addEventListener('click',()=>dialog.showModal()));document.querySelectorAll('[data-pin-modal-close]').forEach(button=>button.addEventListener('click',()=>{if(!force)dialog.close()}));dialog.addEventListener('cancel',event=>{if(force)event.preventDefault()});dialog.querySelectorAll('input[type=password]').forEach(input=>input.addEventListener('input',()=>input.value=input.value.replace(/\\D/g,'').slice(0,4)));})();</script>`;
}

