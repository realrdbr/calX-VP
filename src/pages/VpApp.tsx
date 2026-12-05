import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { addWeeks, format, getISOWeek, getISOWeekYear, startOfISOWeek } from 'date-fns';
import { de } from 'date-fns/locale';
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Menu, X } from 'lucide-react';
import CalleIcon from '../components/CalleIcon';
import CalleLogo from '../components/CalleLogo';
import InfoModal from '../components/InfoModal';
import { useAccountShell } from '../components/AccountShell';
import './vp-app.css';

type JsonRecord = Record<string, unknown>;

interface VpUser {
  username: string;
  className: string;
  vpOnly: boolean;
  mustChangePin?: boolean;
}

interface VpSession {
  user: VpUser;
  csrfToken: string;
  infoAcknowledged: boolean;
}

interface ApiFailure extends Error {
  status: number;
  payload: JsonRecord;
}

interface VpLesson {
  fach?: string | null;
  fachmeta?: string | null;
  lehrer?: readonly string[];
  räume?: readonly string[];
  klassen?: readonly string[];
  kursnummer?: string | number | null;
  änderung?: boolean;
  ausfall?: boolean;
  info?: string | null;
  beginn?: string | null;
  ende?: string | null;
}

interface VpPlanItem {
  stunden?: Record<string, readonly VpLesson[]>;
  kurse?: Record<string, { kürzel?: string | null; fach?: string | null; lehrer?: string | null }>;
}

interface VpPlan {
  datum?: string | null;
  zeitstempel?: string | null;
  zusatzinfo?: string | null;
  unterrichtsfrei?: boolean;
  klassen?: Record<string, VpPlanItem>;
  lehrer?: Record<string, VpPlanItem>;
}

interface PlanPayload extends JsonRecord {
  selectedDate: string;
  selectedClass: string | null;
  selectedSubjects: string[];
  availableClasses: string[];
  subjectOptions: Array<{ key: string; label: string }>;
  weekPlans: Record<string, VpPlan | null>;
  filtersActive: boolean;
  blockMode: boolean;
  errorMessage: string | null;
  csrfToken: string;
  infoAcknowledged: boolean;
}

interface TeacherPayload extends JsonRecord {
  date: string;
  teacher: string | null;
  blockMode: boolean;
  weekPlans: Record<string, VpPlan | null>;
  nextWeekPlans: Record<string, VpPlan | null>;
  availableTeachers: string[];
  teacherLessons: Record<string, Record<string, VpLesson[]>>;
  errorMessage?: string;
}

interface RoomsPayload extends JsonRecord {
  date: string;
  room: string | null;
  blockMode: boolean;
  weekPlans?: Record<string, VpPlan | null>;
  nextWeekPlans?: Record<string, VpPlan | null>;
  officialWeeklyPlans?: Array<Record<string, VpPlan | null>>;
  subjectCatalogPlans?: VpPlan[];
  missingWeekData?: boolean;
  freeRooms?: number[] | null;
  hour?: number;
  loading?: boolean;
  planVersion?: string;
  planDescription?: string | null;
  errorMessage?: string;
}

interface SubscriptionPayload extends JsonRecord {
  user: { username: string; className: string; vpOnly: boolean };
  classOptions: string[];
  selectedClasses: string[];
  subjectOptionsByClass: Record<string, Array<{ key: string; label: string }>>;
  selectedSubjectsByClass: Record<string, string[]>;
  teacherOptions: string[];
  selectedTeachers: string[];
  settings: {
    lesson_notifications_enabled: boolean;
    lesson_notification_times: readonly string[];
    daily_summary_day_before: boolean;
    calendar_notifications_enabled: boolean;
    calendar_notification_time: string;
    calendar_notification_times?: Readonly<Record<string, string>> | null;
    calendar_notification_days_before: number;
    calendar_notification_days_before_by_type?: Readonly<Record<string, number>> | null;
    calendar_notification_types: readonly string[];
  };
  eventTypeOptions: Array<{ id: string; label: string }>;
  ntfy: { publicUrl: string; topic: string; username: string; password: string };
  error?: string | null;
  saved?: boolean;
  test_sent?: boolean;
}

function vpBasePath(pathname: string): string {
  const match = pathname.match(/^\/([^/]+)\/vp(?:\/|$)/);
  return match ? `/${match[1]}/vp` : '/vp';
}

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeTeacherPayload(value: JsonRecord): JsonRecord {
  const hasAvailableTeachers = Array.isArray(value.availableTeachers);
  const hasWeekPlans = isRecord(value.weekPlans);
  const hasNextWeekPlans = isRecord(value.nextWeekPlans);
  const hasTeacherLessons = isRecord(value.teacherLessons);
  const incomplete = !hasAvailableTeachers || !hasWeekPlans || !hasNextWeekPlans || !hasTeacherLessons;
  return {
    ...value,
    weekPlans: hasWeekPlans ? value.weekPlans : {},
    nextWeekPlans: hasNextWeekPlans ? value.nextWeekPlans : {},
    availableTeachers: Array.isArray(value.availableTeachers)
      ? value.availableTeachers.filter((teacher): teacher is string => typeof teacher === 'string')
      : [],
    teacherLessons: hasTeacherLessons ? value.teacherLessons : {},
    errorMessage: typeof value.errorMessage === 'string'
      ? value.errorMessage
      : incomplete ? 'Der Server hat unvollständige Lehrkraftdaten geliefert. Bitte lade die Seite erneut.' : undefined,
  };
}

async function requestJson<T = JsonRecord>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...init });
  let payload: JsonRecord = {};
  try {
    const body: unknown = await response.json();
    if (isRecord(body)) payload = body;
  } catch {
    if (response.ok) throw new Error('Die Serverantwort war ungültig.');
  }
  if (!response.ok) {
    const error = new Error(typeof payload.error === 'string' ? payload.error : `Anfrage fehlgeschlagen (${response.status}).`) as ApiFailure;
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload as T;
}

function formBody(form: HTMLFormElement): URLSearchParams {
  const body = new URLSearchParams();
  new FormData(form).forEach((value, key) => {
    if (typeof value === 'string') body.append(key, value);
  });
  return body;
}

function formatWeek(date: Date): string {
  return `${getISOWeekYear(date)}-W${String(getISOWeek(date)).padStart(2, '0')}`;
}

function parseWeek(value?: string): Date {
  const match = value?.match(/^(\d{4})-W(\d{2})$/);
  if (!match) return startOfISOWeek(new Date());
  const year = Number(match[1]);
  const week = Number(match[2]);
  const jan4 = new Date(year, 0, 4);
  const date = addWeeks(startOfISOWeek(jan4), week - 1);
  return formatWeek(date) === value ? date : startOfISOWeek(new Date());
}

function dateKeys(week: Record<string, VpPlan | null> | undefined): string[] {
  return Object.keys(week ?? {}).sort();
}

function dateLabel(key: string, withYear = false): string {
  const date = new Date(`${key}T12:00:00`);
  return format(date, withYear ? 'EEEE, d. MMMM yyyy' : 'EEE, d. MMM', { locale: de });
}

function formatTimestamp(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return format(date, 'dd.MM.yyyy HH:mm', { locale: de });
}

function lessonSubject(item: VpPlanItem | undefined, lesson: VpLesson): string {
  if (lesson.fach?.trim()) return lesson.fach;
  if (lesson.fachmeta?.trim()) return lesson.fachmeta;
  const course = item?.kurse?.[String(lesson.kursnummer ?? '')];
  return course?.kürzel || course?.fach || 'Unbekannt';
}

function lessonStatus(lesson: VpLesson): string {
  if (lesson.ausfall || (!lesson.fach && !lesson.lehrer?.length && !lesson.räume?.length && lesson.info)) return 'Ausfall';
  return lesson.änderung ? 'Vertretung' : 'Regulär';
}

function lessonMatches(lesson: VpLesson, item: VpPlanItem | undefined, selected: readonly string[]): boolean {
  if (!selected.length) return true;
  if (lessonStatus(lesson) === 'Ausfall' && !lesson.fach) return true;
  const subject = lessonSubject(item, lesson);
  return selected.some(value => value === subject || value.startsWith(`${subject} (`));
}

function collectRoomLessons(plan: VpPlan | null, room: string): Array<{ period: number; lesson: VpLesson }> {
  if (!plan) return [];
  const classes = Object.entries(plan.klassen ?? {});
  const sources = classes.length ? classes : Object.entries(plan.lehrer ?? {});
  const results: Array<{ period: number; lesson: VpLesson }> = [];
  for (const [source, item] of sources) {
    for (const [period, lessons] of Object.entries(item.stunden ?? {})) {
      for (const lesson of lessons) {
        if (lesson.räume?.some(value => value.trim() === room)) {
          results.push({
            period: Number(period),
            lesson: lesson.klassen ? lesson : { ...lesson, klassen: classes.length ? [source] : [] },
          });
        }
      }
    }
  }
  return results;
}

function allRooms(...plans: Array<Record<string, VpPlan | null> | VpPlan[] | undefined>): string[] {
  const rooms = new Set<string>();
  for (const source of plans) {
    const values = Array.isArray(source) ? source : Object.values(source ?? {});
    for (const plan of values) {
      const sources = Object.values(plan?.klassen ?? {});
      const scheduleItems = sources.length ? sources : Object.values(plan?.lehrer ?? {});
      for (const item of scheduleItems) {
        for (const lessons of Object.values(item.stunden ?? {})) {
          for (const lesson of lessons) {
            for (const room of lesson.räume ?? []) if (room.trim()) rooms.add(room.trim());
          }
        }
      }
    }
  }
  return [...rooms].sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
}

function ScheduleTable({
  plans,
  selected,
  mode,
  selectedSubjects = [],
  filtersActive = true,
  blockMode = false,
  teacherLessons,
}: {
  plans: Record<string, VpPlan | null>;
  selected: string;
  mode: 'class' | 'teacher' | 'room';
  selectedSubjects?: readonly string[];
  filtersActive?: boolean;
  blockMode?: boolean;
  teacherLessons?: Record<string, Record<string, VpLesson[]>>;
}) {
  const days = dateKeys(plans);
  const todayKey = new Date().toLocaleDateString('sv-SE');
  const [mobileDay, setMobileDay] = useState(todayKey);
  const [showWeekOnMobile, setShowWeekOnMobile] = useState(false);
  const activeMobileDay = days.includes(mobileDay) ? mobileDay : days.find(day => day === todayKey) ?? days[0];
  const activeMobileDayIndex = days.indexOf(activeMobileDay);
  const selectMobileDay = (offset: number) => {
    const nextDay = days[activeMobileDayIndex + offset];
    if (nextDay) {
      setMobileDay(nextDay);
      setShowWeekOnMobile(false);
    }
  };
  const lessonsFor = (plan: VpPlan | null, period: number, currentDay: string): Array<{ lesson: VpLesson; item?: VpPlanItem }> => {
    if (!plan) return [];
    if (mode === 'room') return collectRoomLessons(plan, selected)
      .filter(item => item.period === period)
      .map(item => ({ lesson: item.lesson }));
    if (mode === 'teacher' && teacherLessons?.[String(period)]?.[currentDay]) {
      return teacherLessons[String(period)]![currentDay]!.map(lesson => ({ lesson }));
    }
    const people = mode === 'class' ? plan.klassen : plan.lehrer;
    const item = people?.[selected];
    const lessons = item?.stunden?.[String(period)] ?? [];
    return mode === 'class' && filtersActive
      ? lessons.filter(lesson => lessonMatches(lesson, item, selectedSubjects)).map(lesson => ({ lesson, item }))
      : lessons.map(lesson => ({ lesson, item }));
  };
  const maxPeriod = Math.max(8, ...days.flatMap(day => {
    const plan = plans[day];
    const people = mode === 'class' ? plan?.klassen : plan?.lehrer;
    const item = mode === 'room' ? undefined : people?.[selected];
    return Object.keys(item?.stunden ?? {}).map(Number);
  }), ...Object.keys(teacherLessons ?? {}).map(Number));
  const periods = Array.from({ length: maxPeriod }, (_, index) => index + 1)
    .filter(period => !blockMode || period % 2 === 1);
  const lessonsForPeriod = (day: string, period: number) => {
    const plan = plans[day] ?? null;
    const items = lessonsFor(plan, period, day);
    if (!blockMode) return items;

    const second = lessonsFor(plan, period + 1, day);
    const signature = (lessons: typeof items) => JSON.stringify(lessons.map(({ item, lesson }) => [
      lessonSubject(item, lesson), lesson.lehrer ?? [], lesson.räume ?? [], lessonStatus(lesson), lesson.info ?? null,
    ]));
    return JSON.stringify(items) !== JSON.stringify(second) && signature(items) !== signature(second)
      ? [...items, ...second]
      : items;
  };
  const hasLessons = days.some(day => periods.some(period => lessonsForPeriod(day, period).length > 0));
  const hasFreeDays = days.some(day => plans[day]?.unterrichtsfrei);

  if (!days.length || !days.some(day => plans[day])) {
    return <p className="vp-empty">Für diese Woche liegen keine Plandaten vor.</p>;
  }
  if (!hasLessons && !hasFreeDays) return <p className="vp-empty">Für diese Woche wurden keine Stunden gefunden.</p>;

  return (
    <>
    <section className="vp-mobile-schedule" aria-label="Mobiler Stundenplan">
      <div className="vp-mobile-schedule-controls">
        <div className="vp-mobile-day-tabs" aria-label="Wochentag auswählen">
          {days.map(day => {
            const date = new Date(`${day}T12:00:00`);
            return (
              <button
                type="button"
                key={day}
                className={`vp-mobile-day-tab${day === activeMobileDay ? ' is-active' : ''}${day === todayKey ? ' is-today' : ''}`}
                aria-pressed={day === activeMobileDay}
                onClick={() => { setMobileDay(day); setShowWeekOnMobile(false); }}
              >
                <span>{format(date, 'EEE', { locale: de })}</span>
                <strong>{format(date, 'd')}</strong>
              </button>
            );
          })}
        </div>
        <div className="vp-mobile-schedule-actions">
          <button type="button" onClick={() => selectMobileDay(-1)} disabled={activeMobileDayIndex <= 0} aria-label="Vorheriger Wochentag">
            <ChevronLeft aria-hidden="true" />
          </button>
          <button
            type="button"
            className={showWeekOnMobile ? 'is-active' : ''}
            aria-pressed={showWeekOnMobile}
            onClick={() => setShowWeekOnMobile(value => !value)}
          >
            <CalendarDays aria-hidden="true" />
            Ganze Woche
          </button>
          <button type="button" onClick={() => selectMobileDay(1)} disabled={activeMobileDayIndex < 0 || activeMobileDayIndex >= days.length - 1} aria-label="Nächster Wochentag">
            <ChevronRight aria-hidden="true" />
          </button>
        </div>
      </div>
      {!showWeekOnMobile && activeMobileDay && (
        <div className="vp-mobile-day-panel" key={activeMobileDay}>
          <header className="vp-mobile-day-heading">
            <strong>{dateLabel(activeMobileDay, true)}</strong>
            <span>{plans[activeMobileDay]?.zeitstempel ? `Planstand ${formatTimestamp(plans[activeMobileDay]?.zeitstempel)}` : 'Kein Planstand verfügbar'}</span>
          </header>
          {plans[activeMobileDay]?.unterrichtsfrei && <p className="vp-mobile-day-note">An diesem Tag ist unterrichtsfrei.</p>}
          {plans[activeMobileDay]?.zusatzinfo && <p className="vp-mobile-day-note">{plans[activeMobileDay]?.zusatzinfo}</p>}
          <div className="vp-mobile-periods">
            {periods.map(period => {
              const items = lessonsForPeriod(activeMobileDay, period);
              return (
                <article className="vp-mobile-period" key={period}>
                  <span className="vp-mobile-period-number">{blockMode ? (period + 1) / 2 : period}</span>
                  <div className="vp-mobile-period-content">
                    {items.length ? items.map(({ item, lesson }, index) => (
                      <article className={`vp-mobile-lesson ${lessonStatus(lesson).toLowerCase()}`} key={`${period}-${index}-${lessonSubject(item, lesson)}`}>
                        <div className="vp-mobile-lesson-heading">
                          <strong>{lessonSubject(item, lesson)}</strong>
                          <span>{lessonStatus(lesson)}</span>
                        </div>
                        <div className="vp-mobile-lesson-meta">
                          <span>{(lesson.lehrer ?? []).join(', ') || 'Keine Lehrkraft'}</span>
                          <span>Raum {(lesson.räume ?? []).join(', ') || '–'}</span>
                        </div>
                        {(lesson.beginn || lesson.ende) && <small>Zeit: {lesson.beginn ?? '–'}–{lesson.ende ?? '–'}</small>}
                        {lesson.klassen?.length ? <small>Klasse: {lesson.klassen.join(', ')}</small> : null}
                        {lesson.info && <p>{lesson.info}</p>}
                      </article>
                    )) : <span className="vp-mobile-free-period">Keine Stunde</span>}
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}
    </section>
    <div className={`vp-table-wrap vp-week-schedule${showWeekOnMobile ? ' is-mobile-visible' : ''}`}>
      <table className="vp-week-table">
        <thead>
          <tr>
            <th>{blockMode ? 'Block' : 'Std.'}</th>
            {days.map(day => (
              <th key={day} className={day === new Date().toLocaleDateString('sv-SE') ? 'is-today' : ''}>
                <span>{dateLabel(day)}</span>
                {plans[day]?.unterrichtsfrei && <small>Unterrichtsfrei</small>}
                {plans[day]?.zeitstempel && <small>Planstand {formatTimestamp(plans[day]?.zeitstempel)}</small>}
                {plans[day]?.zusatzinfo && <details className="vp-day-info"><summary aria-label="Zusatzinfo">i</summary><p>{plans[day]?.zusatzinfo}</p></details>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {periods.map(period => (
            <tr key={period}>
              <th>{blockMode ? (period + 1) / 2 : period}</th>
              {days.map(day => {
                const combined = lessonsForPeriod(day, period);
                return (
                  <td key={day} className={day === new Date().toLocaleDateString('sv-SE') ? 'is-today' : ''}>
                    {combined.map((lesson, index) => (
                      <details className={`vp-lesson ${lessonStatus(lesson.lesson).toLowerCase()}`} key={`${period}-${index}-${lessonSubject(lesson.item, lesson.lesson)}`}>
                        <summary>
                          <strong>{lessonSubject(lesson.item, lesson.lesson)}</strong>
                          <span>{lessonStatus(lesson.lesson)}</span>
                        </summary>
                        <div className="vp-lesson-details">
                          <span>Lehrkraft: {(lesson.lesson.lehrer ?? []).join(', ') || '–'}</span>
                          <span>Raum: {(lesson.lesson.räume ?? []).join(', ') || '–'}</span>
                          {lesson.lesson.klassen?.length ? <span>Klasse: {lesson.lesson.klassen.join(', ')}</span> : null}
                          {lesson.lesson.beginn || lesson.lesson.ende ? <span>Zeit: {lesson.lesson.beginn ?? '–'}–{lesson.lesson.ende ?? '–'}</span> : null}
                          {lesson.lesson.info ? <span>{lesson.lesson.info}</span> : null}
                        </div>
                      </details>
                    ))}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}

function WeekControls({
  date,
  onChange,
  children,
}: {
  date: Date;
  onChange: (offset: number) => void;
  children?: ReactNode;
}) {
  return (
    <div className="vp-week-toolbar">
      <div className="vp-week-selector">
        <button type="button" onClick={() => onChange(-1)} aria-label="Vorherige Woche"><ChevronLeft /></button>
        <span>KW {getISOWeek(date)} · {format(date, 'd. MMMM yyyy', { locale: de })}</span>
        <button type="button" onClick={() => onChange(1)} aria-label="Nächste Woche"><ChevronRight /></button>
      </div>
      <button type="button" className="vp-today-button" onClick={() => onChange(0)}>Diese Woche</button>
      {children}
    </div>
  );
}

export default function VpApp() {
  const location = useLocation();
  const navigate = useNavigate();
  const { themeMode } = useAccountShell();
  const { username: routeUsername } = useParams();
  const APP_PATH = vpBasePath(location.pathname);
  const API_PATH = `${APP_PATH}/api/react`;
  const PAGE_PATHS: Record<string, string> = {
    plan: `${APP_PATH}/`,
    teacher: `${APP_PATH}/lehrer`,
    rooms: `${APP_PATH}/raeume`,
    subscriptions: `${APP_PATH}/abos`,
  };
  const calendarPath = routeUsername ? `/${encodeURIComponent(routeUsername)}/calendar` : '/';
  const path = location.pathname.replace(/\/+$/, '');
  const page = path === APP_PATH || path === '' ? 'plan'
    : path.endsWith('/login') ? 'login'
      : path.endsWith('/pin-aendern') ? 'pin'
        : path.endsWith('/lehrer') ? 'teacher'
          : path.endsWith('/raeume') ? 'rooms'
            : path.endsWith('/abos') ? 'subscriptions' : 'plan';
  const [session, setSession] = useState<VpSession | null>(null);
  const [sessionChecked, setSessionChecked] = useState(false);
  const [payload, setPayload] = useState<JsonRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [systemPrefersDark, setSystemPrefersDark] = useState(() =>
    window.matchMedia('(prefers-color-scheme: dark)').matches
  );
  const isDark = themeMode === 'dark' || (themeMode === 'system' && systemPrefersDark);
  const [infoAcknowledged, setInfoAcknowledged] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);
  const loginPageUrl = `/login?${new URLSearchParams({
    username: routeUsername ?? '',
    next: `${APP_PATH}/`,
  }).toString()}`;

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setSystemPrefersDark(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  const setSessionFromPayload = useCallback((value: JsonRecord, mustChangePin = false) => {
    if (!isRecord(value.user) || typeof value.csrfToken !== 'string') return;
    setSession({
      user: {
        username: String(value.user.username ?? ''),
        className: String(value.user.className ?? ''),
        vpOnly: Boolean(value.user.vpOnly),
        mustChangePin,
      },
      csrfToken: value.csrfToken,
      infoAcknowledged: Boolean(value.infoAcknowledged),
    });
    setInfoAcknowledged(Boolean(value.infoAcknowledged));
  }, []);

  useEffect(() => {
    let active = true;
    void requestJson<JsonRecord>(`${API_PATH}/session`).then(value => {
      if (!active) return;
      setSessionFromPayload(value);
      setSessionChecked(true);
      if (page === 'login') navigate(loginPageUrl, { replace: true });
    }).catch(reason => {
      if (!active) return;
      const failure = reason as Partial<ApiFailure>;
      if (failure.status === 428 && failure.payload) {
        setSessionFromPayload(failure.payload, true);
        setSessionChecked(true);
        if (page !== 'pin') navigate(`${APP_PATH}/pin-aendern`, { replace: true });
        return;
      }
      if (failure.status === 401) {
        setSession(null);
        setSessionChecked(true);
        if (page === 'login') navigate(loginPageUrl, { replace: true });
        else navigate(`/login?${new URLSearchParams({
          username: routeUsername ?? '',
          next: `${location.pathname}${location.search}`,
        }).toString()}`, { replace: true });
        return;
      }
      setPageError(reason instanceof Error ? reason.message : 'Anmeldung konnte nicht geprüft werden.');
      setSessionChecked(true);
    });
    return () => { active = false; };
  }, [API_PATH, loginPageUrl, navigate, routeUsername, setSessionFromPayload]);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = page === 'subscriptions' ? 'Ankündigungen · calle'
      : page === 'teacher' ? 'Lehrkräfte · calle'
        : page === 'rooms' ? 'Räume · calle'
          : page === 'login' ? 'Anmelden · calle'
            : page === 'pin' ? 'PIN festlegen · calle'
            : 'Vertretungsplan · calle';
    return () => { document.title = previousTitle; };
  }, [page]);

  useEffect(() => {
    if (!sessionChecked || !session || page === 'login' || page === 'pin') {
      setPayload(null);
      return;
    }
    const endpoint = page === 'plan' ? 'plan'
      : page === 'teacher' ? 'teacher'
        : page === 'rooms' ? 'rooms' : 'subscriptions';
    const params = new URLSearchParams(location.search);
    if (page === 'plan' || page === 'teacher' || page === 'rooms') {
      if (!params.has('woche') && page !== 'rooms') params.set('woche', formatWeek(startOfISOWeek(new Date())));
    }
    const query = params.toString();
    let active = true;
    setLoading(true);
    setPayload(null);
    setPageError('');
    void requestJson<JsonRecord>(`${API_PATH}/${endpoint}${query ? `?${query}` : ''}`).then(value => {
      if (!active) return;
      const pagePayload = page === 'teacher' ? normalizeTeacherPayload(value) : value;
      const selectedWeek = typeof pagePayload.selectedDate === 'string' ? pagePayload.selectedDate
        : typeof pagePayload.date === 'string' ? pagePayload.date : null;
      const isWeekView = page !== 'rooms' || (!params.has('datum') && params.get('frei') !== '1');
      if (isWeekView && selectedWeek && params.has('woche') && params.get('woche') !== selectedWeek) {
        params.set('woche', selectedWeek);
        navigate(`${path || APP_PATH}?${params.toString()}`, { replace: true });
        return;
      }
      setPayload(pagePayload);
    }).catch(reason => {
      if (!active) return;
      const failure = reason as Partial<ApiFailure>;
      if (failure.status === 401) {
        setSession(null);
        navigate(`/login?${new URLSearchParams({
          username: routeUsername ?? '',
          next: `${location.pathname}${location.search}`,
        }).toString()}`, { replace: true });
      } else if (failure.status === 428) {
        if (failure.payload) setSessionFromPayload(failure.payload, true);
        navigate(`${APP_PATH}/pin-aendern`, { replace: true });
      } else setPageError(reason instanceof Error ? reason.message : 'Die VP-Daten konnten nicht geladen werden.');
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [location.search, page, session, sessionChecked, navigate, setSessionFromPayload, reloadKey]);

  useEffect(() => {
    if (!session || page === 'login' || page === 'pin') return;
    const interval = window.setInterval(async () => {
      try {
        const search = new URLSearchParams(location.search);
        const freeRoomView = page === 'rooms' && (search.has('datum') || search.get('frei') === '1');
        const path = freeRoomView ? 'room-version' : 'plan-version';
        const query = freeRoomView
          ? `datum=${encodeURIComponent(search.get('datum') ?? '')}`
          : `woche=${encodeURIComponent(search.get('woche') ?? formatWeek(startOfISOWeek(new Date())))}`;
        const response = await fetch(`${APP_PATH}/api/${path}?${query}`, { cache: 'no-store' });
        if (!response.ok) return;
        const version = await response.json() as { version?: string };
        const data = payload as { planVersion?: string; version?: string } | null;
        if (data?.version && data.version !== version.version) setReloadKey(value => value + 1);
        if (data?.planVersion && data.planVersion !== version.version) setReloadKey(value => value + 1);
      } catch {
        return;
      }
    }, 5000);
    return () => window.clearInterval(interval);
  }, [APP_PATH, location.search, page, payload, session]);

  const navigateWithQuery = (updates: Record<string, string | null>, baseSearch = location.search) => {
    const params = new URLSearchParams(baseSearch);
    for (const [key, value] of Object.entries(updates)) {
      params.delete(key);
      if (value !== null) params.set(key, value);
    }
    navigate(`${path || APP_PATH}${params.size ? `?${params}` : ''}`);
  };

  const postApi = async (endpoint: string, body: URLSearchParams): Promise<JsonRecord> => {
    return requestJson<JsonRecord>(`${API_PATH}/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
  };

  const logout = async () => {
    if (!session) return;
    try {
      await postApi('logout', new URLSearchParams({ csrf_token: session.csrfToken }));
      setSession(null);
      navigate(`${APP_PATH}/login`, { replace: true });
    } catch (reason) {
      setPageError(reason instanceof Error ? reason.message : 'Abmelden fehlgeschlagen.');
    }
  };

  const savePin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!session) return;
    const body = formBody(event.currentTarget);
    body.set('csrf_token', session.csrfToken);
    try {
      await postApi('pin', body);
      setSession({ ...session, user: { ...session.user, mustChangePin: false } });
      navigate(`${APP_PATH}/`, { replace: true });
    } catch (reason) {
      setPageError(reason instanceof Error ? reason.message : 'PIN konnte nicht gespeichert werden.');
    }
  };

  const acknowledgeInfo = async () => {
    if (!session) return;
    await postApi('info/acknowledge', new URLSearchParams({ csrf_token: session.csrfToken }));
    setInfoAcknowledged(true);
  };

  const changeWeek = (offset: number) => {
    const current = parseWeek(new URLSearchParams(location.search).get('woche') ?? (payload as { selectedDate?: string } | null)?.selectedDate);
    const next = offset === 0 ? startOfISOWeek(new Date()) : addWeeks(current, offset);
    navigateWithQuery({ woche: formatWeek(next) });
  };

  const selectedPage = page === 'teacher' ? 'teacher' : page === 'rooms' ? 'rooms' : page === 'subscriptions' ? 'subscriptions' : 'plan';

  if (page === 'login') return <Navigate to={loginPageUrl} replace />;
  if (!sessionChecked) {
    return <div className="vp-loading-inline" role="status">Vertretungsplan wird geladen …</div>;
  }
  if (page === 'pin') {
    return (
      <div className="auth-page vp-auth-page">
        <section className="auth-card vp-pin-card">
          <CalleLogo className="auth-logo" withIntro />
          <h1>Persönliche PIN festlegen</h1>
          <p>Angemeldet als {session?.user.username}. Bitte lege eine vierstellige PIN fest.</p>
          {pageError && <p className="auth-error" role="alert">{pageError}</p>}
          <form className="auth-form vp-pin-form" onSubmit={event => void savePin(event)}>
            <label>Neue PIN<input name="pin" type="password" inputMode="numeric" pattern="[0-9]{4}" minLength={4} maxLength={4} autoComplete="new-password" required /></label>
            <label>Neue PIN wiederholen<input name="pin_confirm" type="password" inputMode="numeric" pattern="[0-9]{4}" minLength={4} maxLength={4} autoComplete="new-password" required /></label>
            <button className="auth-submit" type="submit">PIN speichern</button>
          </form>
          <button type="button" className="vp-text-button" onClick={() => void logout()}>Abmelden</button>
          <nav className="legal-links vp-auth-links"><Link to="/datenschutz">Datenschutz</Link><Link to="/impressum">Impressum</Link></nav>
        </section>
      </div>
    );
  }

  if (!session) {
    return pageError
      ? <div className="vp-error" role="alert">{pageError}</div>
      : <Navigate to={loginPageUrl} replace />;
  }

  const planData = payload as PlanPayload | null;
  const teacherData = payload as TeacherPayload | null;
  const roomData = payload as RoomsPayload | null;
  const subscriptionData = payload as SubscriptionPayload | null;
  const weekDate = parseWeek(
    new URLSearchParams(location.search).get('woche')
      ?? planData?.selectedDate ?? teacherData?.date ?? roomData?.date,
  );
  const roomSchedule = page === 'rooms' && !new URLSearchParams(location.search).has('frei') && !new URLSearchParams(location.search).has('datum');
  const pageTitle = page === 'subscriptions' ? 'Ankündigungen'
    : page === 'teacher' ? 'Lehrkräfte'
      : page === 'rooms' ? roomSchedule ? 'Raumplan' : 'Freie Räume' : 'Vertretungsplan';

  return (
    <div className="vp-react-app" data-theme={isDark ? 'dark' : 'light'}>
      {mobileMenuOpen && <button className="vp-menu-scrim" type="button" aria-label="Menü schließen" onClick={() => setMobileMenuOpen(false)} />}
      <aside className={`vp-sidebar md:hidden${mobileMenuOpen ? ' is-open' : ''}`}>
        <div className="vp-brand">
          <Link to={`${APP_PATH}/`} aria-label="Zum Vertretungsplan"><CalleLogo className="vp-logo" onBg="var(--vp-bg)" /></Link>
          <button type="button" className="vp-mobile-close" onClick={() => setMobileMenuOpen(false)} aria-label="Menü schließen"><X /></button>
        </div>
        <nav className="vp-side-nav" aria-label="Hauptnavigation">
          {!session.user.vpOnly && <Link to={calendarPath} className="vp-nav-item"><CalleIcon name="calendar" />Kalender</Link>}
          <Link to={PAGE_PATHS.plan} className={`vp-nav-item${selectedPage === 'plan' ? ' is-active' : ''}`} onClick={() => setMobileMenuOpen(false)}><CalleIcon name="plan" />Vertretungsplan</Link>
          <Link to={PAGE_PATHS.teacher} className={`vp-nav-item${selectedPage === 'teacher' ? ' is-active' : ''}`} onClick={() => setMobileMenuOpen(false)}><CalleIcon name="user" />Lehrkräfte</Link>
          <Link to={PAGE_PATHS.rooms} className={`vp-nav-item${selectedPage === 'rooms' ? ' is-active' : ''}`} onClick={() => setMobileMenuOpen(false)}><CalleIcon name="settings" />Räume</Link>
          <Link to={PAGE_PATHS.subscriptions} className={`vp-nav-item${selectedPage === 'subscriptions' ? ' is-active' : ''}`} onClick={() => setMobileMenuOpen(false)}><CalleIcon name="notifications" />Ankündigungen</Link>
        </nav>
        <div className="vp-sidebar-bottom">
          <nav className="vp-legal-links" aria-label="Informationen und Rechtliches">
            <button type="button" onClick={() => setInfoOpen(true)}>Info</button>
            <Link to="/datenschutz">Datenschutz</Link>
            <Link to="/impressum">Impressum</Link>
          </nav>
          <div className="vp-account">
            <span className="vp-account-name"><CalleIcon name="user" />{session.user.username}</span>
            {session.user.vpOnly && <Link className="vp-account-action" to={`${APP_PATH}/pin-aendern`}>PIN ändern</Link>}
            <button type="button" className="vp-account-action" onClick={() => void logout()}><CalleIcon name="logout" />Abmelden</button>
          </div>
        </div>
      </aside>
      <main className="vp-main">
        <header className="vp-mobile-header">
          <button type="button" onClick={() => setMobileMenuOpen(true)} aria-label="Menü öffnen"><Menu /></button>
          <CalleLogo className="vp-mobile-logo" onBg="var(--vp-bg)" />
          <span className="vp-mobile-account">{session.user.username}</span>
        </header>
        <header className="vp-page-header">
          <div><p className="vp-eyebrow">calle · Vertretungsplan</p><h1>{pageTitle}</h1></div>
        </header>
        {page !== 'subscriptions' && (
          <nav className="vp-page-subnav" aria-label="Vertretungsplan-Bereiche">
            <Link to={PAGE_PATHS.plan} aria-current={page === 'plan' ? 'page' : undefined}>Klassen</Link>
            <Link to={PAGE_PATHS.teacher} aria-current={page === 'teacher' ? 'page' : undefined}>Lehrkräfte</Link>
            <Link to={PAGE_PATHS.rooms} aria-current={page === 'rooms' ? 'page' : undefined}>Räume</Link>
          </nav>
        )}
        {pageError && <p className="vp-error" role="alert">{pageError}</p>}
        {loading && <div className="vp-loading-inline" role="status">Daten werden geladen …</div>}
        {!loading && payload && page === 'plan' && planData && (
          <PlanView
            data={planData}
            date={weekDate}
            onWeek={changeWeek}
            onQuery={(values) => navigateWithQuery(values)}
            onClassChange={(className) => {
              const params = new URLSearchParams(location.search);
              params.delete('fach');
              params.delete('fach_clear');
              params.set('woche', formatWeek(weekDate));
              params.set('klasse', className);
              navigate(`${path || APP_PATH}?${params.toString()}`);
            }}
            onFilter={(subjects) => {
              const params = new URLSearchParams(location.search);
              params.delete('fach');
              params.set('woche', formatWeek(weekDate));
              if (planData.selectedClass) params.set('klasse', planData.selectedClass);
              if (planData.blockMode) params.set('block', '1');
              else params.delete('block');
              if (planData.filtersActive) params.delete('show_all');
              else params.set('show_all', '1');
              params.delete('fach_clear');
              if (!subjects.length) params.set('fach_clear', '1');
              subjects.forEach(subject => params.append('fach', subject));
              navigate(`${path || APP_PATH}?${params.toString()}`);
            }}
          />
        )}
        {!loading && payload && page === 'teacher' && teacherData && (
          <TeacherView
            data={teacherData}
            date={weekDate}
            onWeek={changeWeek}
            onQuery={(values) => navigateWithQuery(values)}
          />
        )}
        {!loading && payload && page === 'rooms' && roomData && (
          <RoomsView
            data={roomData}
            date={weekDate}
            schedule={roomSchedule}
            onWeek={changeWeek}
            onQuery={(values) => navigateWithQuery(values)}
          />
        )}
        {!loading && payload && page === 'subscriptions' && subscriptionData && (
          <SubscriptionsView
            data={subscriptionData}
            csrfToken={session.csrfToken}
            onSave={async body => { await postApi('subscriptions', body); setPageError(''); }}
            onTest={async () => { await postApi('subscriptions/test', new URLSearchParams({ csrf_token: session.csrfToken })); }}
          />
        )}
      </main>
      <nav className={`vp-mobile-dock${session.user.vpOnly ? ' is-vp-only' : ''}`} aria-label="Schnellnavigation">
        {!session.user.vpOnly && <Link to={calendarPath}><CalleIcon name="calendar" /><span>Kalender</span></Link>}
        <Link to={PAGE_PATHS.plan} aria-current={selectedPage === 'plan' ? 'page' : undefined}><CalleIcon name="plan" /><span>Plan</span></Link>
        <Link to={PAGE_PATHS.subscriptions} aria-current={selectedPage === 'subscriptions' ? 'page' : undefined}><CalleIcon name="notifications" /><span>Mitteilungen</span></Link>
        <button type="button" onClick={() => setMobileMenuOpen(true)}><CalleIcon name="settings" /><span>Menü</span></button>
      </nav>
      <InfoModal
        isOpen={infoOpen || !infoAcknowledged}
        required={!infoAcknowledged}
        onClose={() => setInfoOpen(false)}
        onAcknowledge={acknowledgeInfo}
        themeMode={isDark ? 'dark' : 'light'}
      />
    </div>
  );
}

function PlanView({
  data,
  date,
  onWeek,
  onQuery,
  onClassChange,
  onFilter,
}: {
  data: PlanPayload;
  date: Date;
  onWeek: (offset: number) => void;
  onQuery: (values: Record<string, string | null>) => void;
  onClassChange: (className: string) => void;
  onFilter: (values: string[]) => void;
}) {
  const [filterValues, setFilterValues] = useState<string[]>(data.selectedSubjects);
  useEffect(() => setFilterValues(data.selectedSubjects), [data.selectedSubjects]);
  const timestamp = useMemo(() => Object.values(data.weekPlans).flatMap(plan => plan?.zeitstempel ? [new Date(plan.zeitstempel).getTime()] : []), [data.weekPlans]);
  const newest = timestamp.length ? formatTimestamp(new Date(Math.max(...timestamp)).toISOString()) : 'Keine Plandaten verfügbar';
  const submitFilters = () => {
    onFilter(filterValues);
  };
  const changeClass = (className: string) => onClassChange(className);

  return (
    <div className="vp-page-content">
      <section className="vp-card vp-vp-toolbar">
        {data.selectedClass ? (
          <label className="vp-title-select">
            <select aria-label="Klasse auswählen" value={data.selectedClass} onChange={event => changeClass(event.target.value)}>
              {data.availableClasses.map(name => <option key={name} value={name}>Klasse {name}</option>)}
            </select>
            <ChevronDown />
          </label>
        ) : <h2>Klasse auswählen</h2>}
        <label className="vp-toggle"><input type="checkbox" checked={data.blockMode} onChange={event => onQuery({ block: event.target.checked ? '1' : '0' })} /><span>Blöcke</span></label>
        <div className="vp-vp-week">
          <WeekControls date={date} onChange={onWeek} />
          <small>Neuester Planstand: {newest}</small>
        </div>
      </section>
      {data.errorMessage && <p className="vp-error" role="alert">{data.errorMessage}</p>}
      {!data.selectedClass ? (
        <section className="vp-card"><h2>Klasse auswählen</h2><div className="vp-choice-grid">{data.availableClasses.map(name => <button key={name} type="button" onClick={() => changeClass(name)}>{name}</button>)}</div></section>
      ) : (
        <>
          {data.subjectOptions.length > 0 && (
            <section className="vp-card vp-filters">
              <details>
                <summary>Fächer filtern</summary>
                <div className="vp-subject-list">
                  {data.subjectOptions.map(option => (
                    <label key={option.key}><input type="checkbox" checked={filterValues.includes(option.label)} onChange={event => setFilterValues(current => event.target.checked ? [...current, option.label] : current.filter(item => item !== option.label))} /><span>{option.label}</span></label>
                  ))}
                </div>
                <div className="vp-actions">
                  <button type="button" onClick={submitFilters}>Filter speichern</button>
                  <button type="button" className="secondary" onClick={() => {
                    setFilterValues([]);
                    onQuery({ fach_clear: '1' });
                  }}>Filter löschen</button>
                </div>
              </details>
              <button type="button" className="vp-text-button" onClick={() => onQuery({ show_all: data.filtersActive ? '1' : null })}>
                {data.filtersActive ? 'Ganzen Vertretungsplan anzeigen' : 'Gespeicherte Filter aktivieren'}
              </button>
            </section>
          )}
          <ScheduleTable
            plans={data.weekPlans}
            selected={data.selectedClass}
            mode="class"
            selectedSubjects={data.selectedSubjects}
            filtersActive={data.filtersActive}
            blockMode={data.blockMode}
          />
        </>
      )}
    </div>
  );
}

function TeacherView({
  data,
  date,
  onWeek,
  onQuery,
}: {
  data: TeacherPayload;
  date: Date;
  onWeek: (offset: number) => void;
  onQuery: (values: Record<string, string | null>) => void;
}) {
  return (
    <div className="vp-page-content">
      <section className="vp-card vp-vp-toolbar">
        <label className="vp-title-select">
          <select aria-label="Lehrkraft auswählen" value={data.teacher ?? ''} onChange={event => onQuery({ lehrer: event.target.value, woche: formatWeek(date), block: data.blockMode ? '1' : null })}>
            <option value="">Lehrkraft</option>
            {data.availableTeachers.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
          <ChevronDown />
        </label>
        <label className="vp-toggle"><input type="checkbox" checked={data.blockMode} onChange={event => onQuery({ block: event.target.checked ? '1' : '0' })} /><span>Blöcke</span></label>
        <div className="vp-vp-week">
          <WeekControls date={date} onChange={onWeek} />
        </div>
      </section>
      {data.errorMessage && <p className="vp-error" role="alert">{data.errorMessage}</p>}
      {data.teacher && <ScheduleTable plans={data.weekPlans} selected={data.teacher} mode="teacher" blockMode={data.blockMode} teacherLessons={data.teacherLessons} />}
    </div>
  );
}

function RoomsView({
  data,
  date,
  schedule,
  onWeek,
  onQuery,
}: {
  data: RoomsPayload;
  date: Date;
  schedule: boolean;
  onWeek: (offset: number) => void;
  onQuery: (values: Record<string, string | null>) => void;
}) {
  const rooms = useMemo(() => allRooms(
    data.weekPlans,
    data.nextWeekPlans,
    ...(data.officialWeeklyPlans ?? []),
    data.subjectCatalogPlans,
  ), [data]);
  const [freeDate, setFreeDate] = useState(data.date);
  const [hour, setHour] = useState(data.hour ?? 1);
  useEffect(() => { setFreeDate(data.date); setHour(data.hour ?? 1); }, [data.date, data.hour]);
  return (
    <div className="vp-page-content">
      {schedule ? (
        <>
          <section className="vp-card vp-vp-toolbar">
            <label className="vp-title-select">
              <select aria-label="Raum auswählen" value={data.room ?? ''} onChange={event => onQuery({ raum: event.target.value, woche: formatWeek(date) })}>
                <option value="">Raum auswählen</option>
                {rooms.map(room => <option key={room} value={room}>{room}</option>)}
              </select>
              <ChevronDown />
            </label>
            <label className="vp-toggle"><input type="checkbox" checked={data.blockMode} onChange={event => onQuery({ block: event.target.checked ? '1' : '0' })} /><span>Blöcke</span></label>
            <div className="vp-vp-week">
              <WeekControls date={date} onChange={onWeek}>
              <button type="button" className="vp-today-button" onClick={() => onQuery({ frei: '1', datum: new Date().toLocaleDateString('sv-SE'), stunde: String(hour) })}>Freie Räume</button>
              </WeekControls>
              {data.missingWeekData && <small>Nicht alle Plandaten sind verfügbar.</small>}
            </div>
          </section>
          {data.room && data.weekPlans && <ScheduleTable plans={data.weekPlans} selected={data.room} mode="room" blockMode={data.blockMode} />}
        </>
      ) : (
        <>
          <section className="vp-card vp-free-room-form">
            <label>Datum<input type="date" value={freeDate} onChange={event => setFreeDate(event.target.value)} /></label>
            <label>Stunde<select value={hour} onChange={event => setHour(Number(event.target.value))}>{Array.from({ length: 8 }, (_, i) => <option value={i + 1} key={i}>{i + 1}. Stunde</option>)}</select></label>
            <button type="button" onClick={() => onQuery({ frei: '1', datum: freeDate, stunde: String(hour) })}>Freie Räume anzeigen</button>
            <button type="button" className="secondary" onClick={() => onQuery({ frei: null, datum: null, stunde: null })}>Zum Raumplan</button>
          </section>
          {data.errorMessage && <p className="vp-error" role="alert">{data.errorMessage}</p>}
          {data.loading ? <p className="vp-notice">Plandaten werden aktualisiert …</p> : (
            <section className="vp-card">
              <h2>Freie Räume · {data.hour}. Stunde</h2>
              <p className="vp-muted">{dateLabel(data.date, true)}{data.planDescription ? ` · ${data.planDescription}` : ''}</p>
              {data.freeRooms?.length ? <div className="vp-room-grid">{data.freeRooms.map(room => <span className="vp-room-card" key={room}>{room}</span>)}</div> : <p className="vp-empty">In dieser Stunde wurde kein freier Raum gefunden.</p>}
            </section>
          )}
        </>
      )}
    </div>
  );
}

function SubscriptionsView({
  data,
  csrfToken,
  onSave,
  onTest,
}: {
  data: SubscriptionPayload;
  csrfToken: string;
  onSave: (body: URLSearchParams) => Promise<void>;
  onTest: () => Promise<void>;
}) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [copiedTopic, setCopiedTopic] = useState(false);
  const firstClass = data.selectedClasses[0] ?? data.classOptions[0] ?? '';

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const body = formBody(event.currentTarget);
      body.set('csrf_token', csrfToken);
      await onSave(body);
      setMessage('Deine Auswahl wurde gespeichert.');
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : 'Einstellungen konnten nicht gespeichert werden.');
    } finally {
      setBusy(false);
    }
  };
  const sendTest = async () => {
    setBusy(true);
    setMessage('');
    try {
      await onTest();
      setMessage('Die Testbenachrichtigung wurde gesendet.');
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : 'Testbenachrichtigung konnte nicht gesendet werden.');
    } finally {
      setBusy(false);
    }
  };
  const copyTopic = async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Die Zwischenablage ist in diesem Browser nicht verfügbar.');
      }
      await navigator.clipboard.writeText(data.ntfy.topic);
      setMessage('');
      setCopiedTopic(true);
      window.setTimeout(() => setCopiedTopic(false), 1800);
    } catch (reason) {
      setMessage(reason instanceof Error ? `Topic konnte nicht kopiert werden: ${reason.message}` : 'Topic konnte nicht kopiert werden.');
    }
  };

  return (
    <div className="vp-page-content">
      {message && <p className={message.includes('gespeichert') || message.includes('gesendet') ? 'vp-success' : 'vp-error'} role="status">{message}</p>}
      {data.error && <p className="vp-error" role="alert">{data.error}</p>}
      <form className="vp-settings-form" onSubmit={event => void submit(event)}>
        <input type="hidden" name="csrf_token" value={csrfToken} />
        <section className="vp-card vp-settings-card">
          <div className="vp-card-heading"><p className="vp-eyebrow">Stunden</p><h2>Benachrichtigungen</h2></div>
          <label className="vp-checkbox-row"><input type="checkbox" name="lesson_notifications_enabled" defaultChecked={data.settings.lesson_notifications_enabled} /><span>Stundenbenachrichtigungen aktiv</span></label>
          <div className="vp-time-grid">
            {data.settings.lesson_notification_times.map((time, index) => (
              <label key={`${index}-${time}`}>{index === 0 ? 'Tagesübersicht' : `Nächste Stunde ${index}`}
                <input type="time" name="lesson_notification_time" defaultValue={time} required step="60" />
                {index === 0 && <span className="vp-checkbox-row"><input type="checkbox" name="daily_summary_day_before" defaultChecked={data.settings.daily_summary_day_before} /><span>Am Vortag erinnern</span></span>}
              </label>
            ))}
          </div>
        </section>
        <section className="vp-settings-grid">
          <article className="vp-card vp-settings-card">
            <div className="vp-card-heading"><p className="vp-eyebrow">Fächer</p><h2>Je Klasse</h2></div>
            <p className="vp-muted">Wähle die Klassen und Fächer aus, für die du Mitteilungen erhalten möchtest.</p>
            <div className="vp-choice-grid">
              {data.classOptions.map(name => <label className="vp-choice" key={name}><input type="checkbox" name="class_name" value={name} defaultChecked={data.selectedClasses.includes(name)} /><span>{name}</span></label>)}
            </div>
            {data.classOptions.map(name => (
              <fieldset className="vp-option-group" key={name}>
                <legend>{name} · Fächer</legend>
                {data.subjectOptionsByClass[name]?.length ? data.subjectOptionsByClass[name].map(option => (
                  <label className="vp-checkbox-row" key={option.key}>
                    <input type="checkbox" name={`subject__${encodeURIComponent(name)}`} value={option.key} defaultChecked={data.selectedSubjectsByClass[name]?.includes(option.key)} />
                    <span>{option.label}</span>
                  </label>
                )) : <p className="vp-muted">Für diese Klasse sind keine Fächer verfügbar.</p>}
              </fieldset>
            ))}
            <fieldset className="vp-option-group">
              <legend>Lehrkräfte</legend>
              {data.teacherOptions.map(name => <label className="vp-checkbox-row" key={name}><input type="checkbox" name="teacher_name" value={name} defaultChecked={data.selectedTeachers.includes(name)} /><span>{name}</span></label>)}
            </fieldset>
          </article>
          {!data.user?.vpOnly && (
            <article className="vp-card vp-settings-card">
              <div className="vp-card-heading"><p className="vp-eyebrow">Kalender</p><h2>Erinnerungen</h2></div>
              <label className="vp-checkbox-row"><input type="checkbox" name="calendar_notifications_enabled" defaultChecked={data.settings.calendar_notifications_enabled} /><span>Kalender-Benachrichtigungen aktiv</span></label>
              {data.eventTypeOptions.map(option => (
                <div className="vp-event-setting" key={option.id}>
                  <label className="vp-checkbox-row"><input type="checkbox" name="calendar_event_type" value={option.id} defaultChecked={data.settings.calendar_notification_types.includes(option.id)} /><span>{option.label}</span></label>
                  <label>Uhrzeit<input type="time" name={`calendar_notification_time__${encodeURIComponent(option.id)}`} defaultValue={data.settings.calendar_notification_times?.[option.id] ?? data.settings.calendar_notification_time} required step="60" /></label>
                  <label>Tage vorher<input type="number" min="0" max="30" name={`calendar_notification_days_before__${encodeURIComponent(option.id)}`} defaultValue={data.settings.calendar_notification_days_before_by_type?.[option.id] ?? data.settings.calendar_notification_days_before} required /></label>
                </div>
              ))}
            </article>
          )}
        </section>
        <section className="vp-card vp-settings-card">
          <div className="vp-card-heading"><p className="vp-eyebrow">ntfy</p><h2>App verbinden</h2></div>
          <div className="vp-ntfy-topic-row">
            <div className="vp-ntfy-topic-value">
              <span>Dein ntfy-Topic</span>
              <code>{data.ntfy.topic}</code>
            </div>
            <button type="button" className="vp-copy-button" onClick={() => void copyTopic()} aria-label="ntfy-Topic kopieren">
              {copiedTopic ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {copiedTopic ? 'Kopiert' : 'Topic kopieren'}
            </button>
          </div>
          <div className="vp-ntfy-details">
            <p><strong>Server</strong><code>{data.ntfy.publicUrl}</code></p>
            <p><strong>Benutzer</strong><code>{data.ntfy.username}</code></p>
            <p><strong>Passwort</strong><code>{data.ntfy.password}</code></p>
          </div>
          <p><a href={`${data.ntfy.publicUrl.replace(/\/+$/, '')}/${encodeURIComponent(data.ntfy.topic)}`} target="_blank" rel="noreferrer">Abonnement-Adresse öffnen</a></p>
          <button type="button" className="vp-secondary-button" disabled={busy} onClick={() => void sendTest()}>Testbenachrichtigung senden</button>
        </section>
        <div className="vp-save-row"><button type="submit" disabled={busy}>{busy ? 'Wird gespeichert …' : 'Änderungen speichern'}</button></div>
      </form>
    </div>
  );
}
