import { adjacentSchoolWeek, escapeHtml, formatWeekValue } from './web-utils.ts';
import {
  dateFromKey, entriesOfWeek, hasValue, naturalCompare, normalizeTeacherLesson,
} from './schedule-utils.ts';
import type { TimetableClass, TimetableLesson, TimetablePlan, WeekPlans } from './schedule-utils.ts';
import { renderTeacherPage, renderTeacherWeekNavigation, renderTeacherWeekTable } from './teacher-page.ts';

export interface RoomScheduleDataSource {
  getWeekPlans(date: Date): WeekPlans | Promise<WeekPlans>;
  getCachedWeekPlans?(date: Date): WeekPlans | Promise<WeekPlans>;
  getOfficialWeeklyPlans?(date: Date): WeekPlans | null | Promise<WeekPlans | null>;
  getSubjectCatalogPlans?(): readonly (TimetablePlan | null)[] | Promise<readonly (TimetablePlan | null)[]>;
}

export interface RoomSchedulePageData {
  weekPlans: WeekPlans;
  nextWeekPlans: WeekPlans;
  officialWeeklyPlans?: readonly WeekPlans[];
  subjectCatalogPlans?: readonly (TimetablePlan | null)[];
  missingWeekData?: boolean;
}

export interface RoomSchedulePageOptions {
  blockMode?: boolean;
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
  nonce?: string;
  data: RoomSchedulePageData;
}

export interface RoomAssignment {
  room: string;
  period: number;
  lesson: TimetableLesson;
}

function classEntries(plan: TimetablePlan): Array<[string, TimetableClass]> {
  return Object.entries(plan.klassen ?? {});
}

const roomAssignmentsCache = new WeakMap<TimetablePlan, RoomAssignment[]>();

export function roomAssignments(plan: TimetablePlan): RoomAssignment[] {
  const cached = roomAssignmentsCache.get(plan);
  if (cached) return cached;
  const classes = classEntries(plan);
  const sources: Array<[string, TimetableClass]> = classes.length
    ? classes : Object.entries(plan.lehrer ?? {}).map(([teacher, item]) => [teacher, item]);
  const result: RoomAssignment[] = [];
  const seen = new Set<string>();
  for (const [name, item] of sources) {
    for (const [periodValue, lessons] of Object.entries(item.stunden ?? {})) {
      for (const lesson of lessons) {
        const normalized = normalizeTeacherLesson(lesson, classes.length ? name : '');
        for (const rawRoom of lesson.räume ?? []) {
          if (!hasValue(rawRoom)) continue;
          const room = String(rawRoom).trim();
          const fullLesson = Object.fromEntries(Object.entries(lesson).sort(([a], [b]) => a.localeCompare(b)));
          const signature = JSON.stringify([room, Number(periodValue), fullLesson]);
          if (seen.has(signature)) continue;
          seen.add(signature);
          result.push({ room, period: Number(periodValue), lesson: normalized });
        }
      }
    }
  }
  roomAssignmentsCache.set(plan, result);
  return result;
}

export function availableRooms(...weeks: readonly (WeekPlans | readonly (TimetablePlan | null)[])[]): string[] {
  const rooms = new Set<string>();
  for (const week of weeks) {
    const plans = Array.isArray(week)
      ? week
      : entriesOfWeek(week as WeekPlans).map(([, plan]) => plan);
    for (const plan of plans) if (plan) for (const assignment of roomAssignments(plan)) rooms.add(assignment.room);
  }
  return [...rooms].sort(naturalCompare);
}

export function roomTablePlans(week: WeekPlans): Map<string, TimetablePlan | null> {
  const result = new Map<string, TimetablePlan | null>();
  for (const [date, plan] of entriesOfWeek(week)) {
    if (!plan) {
      result.set(date, null);
      continue;
    }
    const rooms: Record<string, TimetableClass> = {};
    for (const { room, period, lesson } of roomAssignments(plan)) {
      rooms[room] ??= { stunden: {} };
      const periods = rooms[room].stunden as Record<string, TimetableLesson[]>;
      periods[period] ??= [];
      periods[period].push(lesson);
    }
    result.set(date, {
      lehrer: rooms,
      zeitstempel: plan.zeitstempel,
      zusatzinfo: plan.zusatzinfo,
      zeitplan: plan.zeitplan,
      unterrichtsfrei: plan.unterrichtsfrei,
    });
  }
  return result;
}

export function roomViewSwitch(
  selectedDate: Date,
  selectedRoom?: string | null,
  options: { free?: boolean } = {},
): string {
  const params = new URLSearchParams(options.free
    ? { woche: formatWeekValue(selectedDate) }
    : { frei: '1' });
  if (options.free && selectedRoom) params.set('raum', selectedRoom);
  const target = `/raeume?${params.toString()}`;
  const label = options.free ? 'Raumplan' : 'Freie Räume';
  return `<style>
      .room-view-switch { margin: 0; }
            .room-view-switch a { display: inline-flex; align-items: center; justify-content: center;
                padding: 10px 14px; border: 1px solid var(--primary); border-radius: 8px;
                background: var(--surface-muted); color: var(--text); font-weight: 700; text-decoration: none; }
            .room-view-switch a:hover { background: var(--surface); border-color: var(--primary); }
            .room-view-switch a:focus-visible { outline: 2px solid var(--primary); outline-offset: 3px; }
    .room-toolbar { display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; column-gap: 12px; align-items: center; margin-bottom: 0; }
      .room-toolbar > .room-view-switch { grid-column: 2; grid-row: 1; z-index: 1; margin: 0; }
      .room-toolbar > .class-message { grid-column: 1 / -1; grid-row: 1; display: grid;
        grid-template-columns: subgrid; align-items: center; margin-bottom: 0; }
      .room-toolbar .room-heading { grid-column: 1; margin: 0; }
      .room-toolbar .block-switch { grid-column: 3; }
      .room-toolbar .class-select { grid-column: 4; }
      .free-room-controls { display: grid; grid-template-columns: minmax(160px, 1fr) minmax(100px, 1fr) 170px 184px;
        gap: 12px; align-items: end; width: 100%; min-width: 0; }
      .free-room-controls > .room-view-switch { margin: 0; grid-column: 4; transform: translateY(1px); }
            .free-room-controls > .room-view-switch a { width: 100%; justify-content: center;
        height: 40px; min-height: 40px; padding: 0 12px; border-radius: 6px; box-sizing: border-box; }
      .free-room-controls > .form-row { margin: 0; display: grid; grid-column: 1 / 4; grid-template-columns: subgrid; }
      .free-room-controls > .form-row > button { width: 100%; height: 38px; min-height: 38px; }
      @media (max-width: 1000px) {
        .room-toolbar { display: flex; flex-direction: column; align-items: stretch; gap: 12px; }
        .room-toolbar > .room-view-switch, .room-toolbar > .room-view-switch a { width: 100%; box-sizing: border-box; }
                .room-toolbar > .class-message { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; }
                .room-toolbar .room-heading { grid-column: 1; }
                .room-toolbar .block-switch { grid-column: 2; margin-left: 0; justify-self: end; }
                .room-toolbar .class-select { grid-column: 1 / -1; width: 100%; }
      }
      @media (max-width: 1000px) {
        .free-room-controls { grid-template-columns: minmax(0, 1fr); }
        .free-room-controls > .form-row { grid-column: 1; grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .free-room-controls > .form-row > button { grid-column: 1 / -1; }
        .free-room-controls > .room-view-switch { grid-column: 1; width: 100%; transform: none; }
        .free-room-controls > .room-view-switch a { height: 40px; min-height: 40px; }
      }
      @media (max-width: 620px) {
        .free-room-controls > .form-row { grid-template-columns: minmax(0, 1fr); }
      }
    </style><div class="room-view-switch"><a href="${escapeHtml(target)}">${label}</a></div>`;
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && (error.name === 'ResourceNotFound' || error.name === 'NotFound');
}

export async function loadRoomScheduleData(date: Date, source: RoomScheduleDataSource): Promise<RoomSchedulePageData> {
  const nextAnchor = adjacentSchoolWeek(date);
  let missingWeekData = false;
  const loadOptionalWeek = async (anchor: Date): Promise<WeekPlans> => {
    try {
      return await source.getWeekPlans(anchor);
    } catch (error) {
      if (!isNotFound(error)) throw error;
      missingWeekData = true;
      return new Map();
    }
  };
  const loadNextWeek = async (): Promise<WeekPlans> => {
    if (!source.getCachedWeekPlans) return loadOptionalWeek(nextAnchor);
    try {
      return await source.getCachedWeekPlans(nextAnchor);
    } catch (error) {
      if (!isNotFound(error)) throw error;
      missingWeekData = true;
      return new Map();
    }
  };
  const [weekPlans, nextWeekPlans] = await Promise.all([
    source.getWeekPlans(date),
    loadNextWeek(),
  ]);
  const officialWeeklyPlans: WeekPlans[] = [];
  if (source.getOfficialWeeklyPlans) {
    const officialResults = await Promise.all([date, nextAnchor].map(async anchor => {
      try {
        return await source.getOfficialWeeklyPlans!(anchor);
      } catch (error) {
        if (!isNotFound(error)) throw error;
        missingWeekData = true;
        return null;
      }
    }));
    for (const result of officialResults) {
      if (result === null) {
        missingWeekData = true;
        officialWeeklyPlans.push(new Map());
      } else {
        officialWeeklyPlans.push(result);
      }
    }
  }
  return {
    weekPlans, nextWeekPlans, officialWeeklyPlans,
    subjectCatalogPlans: await source.getSubjectCatalogPlans?.() ?? [],
    missingWeekData,
  };
}

function planExists(week: WeekPlans): boolean {
  return entriesOfWeek(week).some(([, plan]) => plan !== null);
}

export function renderRoomSchedulePage(
  selectedDate: Date,
  selectedRoom: string | null = null,
  options: RoomSchedulePageOptions,
): string {
  const blockMode = options.blockMode ?? false;
  const navigation = renderTeacherWeekNavigation(selectedDate, selectedRoom, blockMode, '/raeume', 'raum');
  const switchMarkup = roomViewSwitch(selectedDate, selectedRoom);
  if (options.errorMessage) {
    return renderTeacherPage(selectedDate, selectedRoom, {
      errorMessage: options.errorMessage,
      pageTitle: 'Raumplan',
      pageActive: 'rooms',
      pageNavigation: `${navigation}${switchMarkup}`,
      sessionUsername: options.sessionUsername,
      logoutCsrfToken: options.logoutCsrfToken,
      canChangePin: options.canChangePin,
      forcePinChange: options.forcePinChange,
      isAdmin: options.isAdmin,
      adminMode: options.adminMode,
      adminModeExpiresAt: options.adminModeExpiresAt,
      pinModalError: options.pinModalError,
      pinModalChanged: options.pinModalChanged,
      nonce: options.nonce,
      data: { weekPlans: new Map(), nextWeekPlans: new Map() },
    });
  }

  const week = options.data.weekPlans;
  const nextWeek = options.data.nextWeekPlans;
  const catalogueWeeks: Array<WeekPlans | readonly (TimetablePlan | null)[]> = [week, nextWeek, ...(options.data.officialWeeklyPlans ?? [])];
  const subjects = options.data.subjectCatalogPlans ?? [];
  catalogueWeeks.push(subjects);
  const rooms = availableRooms(...catalogueWeeks);
  const weekParam = formatWeekValue(selectedDate);
  const roomUrl = (room: string, extra: Record<string, string> = {}) => {
    const query = new URLSearchParams({ woche: weekParam, raum: room, block: blockMode ? '1' : '0', ...extra });
    return `/raeume?${query.toString()}`;
  };
  let content = options.data.missingWeekData
    ? '<p class="empty">Nicht alle Plandaten der zwei Wochen sind verfügbar. Die Raumauswahl enthält die Räume der verfügbaren Plandaten.</p>' : '';
  if (!selectedRoom || !rooms.includes(selectedRoom)) {
    content += `${switchMarkup}<section class="message"><h2>Raum auswählen</h2></section><section class="choice-grid">${rooms.map(room => `<a class="choice-card" href="${escapeHtml(roomUrl(room))}">${escapeHtml(room)}</a>`).join('')}</section>`;
    if (!rooms.length) content += '<p class="empty">Für diese Wochen liegen noch keine Raumplandaten vor. Die Raumauswahl erscheint, sobald die Wochenpläne geladen sind.</p>';
  } else {
    if (!planExists(week)) content += '<p class="empty">Für diese Woche liegen keine Plandaten vor.</p>';
    const optionsHtml = rooms.map(room => `<option value="${escapeHtml(roomUrl(room))}"${room === selectedRoom ? ' selected' : ''}>${escapeHtml(room)}</option>`).join('');
    content += `<div class="room-toolbar">${switchMarkup}<section class="message class-message"><h2 class="room-heading">Raum ${escapeHtml(selectedRoom)}</h2><select class="class-select" aria-label="Raum auswählen" data-plan-teacher-select>${optionsHtml}</select></section></div>`;
    content += renderTeacherWeekTable(roomTablePlans(week), selectedRoom, blockMode, true, true, undefined, true);
  }
  return renderTeacherPage(selectedDate, selectedRoom, {
    pageTitle: 'Raumplan',
    pageActive: 'rooms',
    pageContent: content,
    pageNavigation: navigation,
    blockMode,
    sessionUsername: options.sessionUsername,
    logoutCsrfToken: options.logoutCsrfToken,
    canChangePin: options.canChangePin,
    forcePinChange: options.forcePinChange,
    isAdmin: options.isAdmin,
    adminMode: options.adminMode,
    pinModalError: options.pinModalError,
    pinModalChanged: options.pinModalChanged,
    nonce: options.nonce,
    data: { weekPlans: week },
  });
}

export { dateFromKey };
export type { WeekPlans };
