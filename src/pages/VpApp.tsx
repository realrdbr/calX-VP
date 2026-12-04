import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { addWeeks, format, getISOWeek, getISOWeekYear, startOfISOWeek } from 'date-fns';
import { de } from 'date-fns/locale';
import { ChevronLeft, ChevronRight, Menu, Moon, Sun, X } from 'lucide-react';
import CalleIcon from '../components/CalleIcon';
import CalleLogo from '../components/CalleLogo';
import InfoModal from '../components/InfoModal';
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

function AuthPage({ onLogin }: {
  onLogin: (body: URLSearchParams) => Promise<{ needsPin: boolean; username?: string } | void>;
}) {
  const location = useLocation();
  const { username: routeUsername } = useParams();
  const apiPath = `${vpBasePath(location.pathname)}/api/react`;
  const [username, setUsername] = useState('');
  const [pinStep, setPinStep] = useState(false);
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [lockSeconds, setLockSeconds] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void requestJson<{ retryAfter: number }>(`${apiPath}/login-lock`)
      .then(value => { if (active) setLockSeconds(Math.max(0, value.retryAfter || 0)); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (lockSeconds <= 0) return;
    const timer = window.setTimeout(() => setLockSeconds(value => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [lockSeconds]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    const body = new URLSearchParams({
      stage: pinStep ? 'pin' : 'username',
      username,
      ...(pinStep ? { pin } : {}),
    });
    try {
      const result = await onLogin(body);
      if (result && result.needsPin) {
        setUsername(result.username ?? username);
        setPinStep(true);
        setPin('');
        setShowPin(false);
      }
    } catch (reason) {
      const failure = reason as Partial<ApiFailure>;
      setError(reason instanceof Error ? reason.message : 'Anmeldung fehlgeschlagen.');
      if (typeof failure.payload?.retryAfter === 'number') setLockSeconds(failure.payload.retryAfter);
    } finally {
      setBusy(false);
    }
  };

  const switchUser = async () => {
    setError('');
    try {
      await requestJson(`${apiPath}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ stage: 'restart', username }),
      });
      setPin('');
      setShowPin(false);
      setPinStep(false);
    } catch {
      setError('Der Anmeldeschritt konnte nicht zurückgesetzt werden.');
    }
  };

  return (
    <div className="auth-page vp-auth-page">
      <section className="auth-card">
        <header className="auth-heading">
          <CalleLogo className="auth-logo" animated />
          <h1>Jahrgangskalender</h1>
          <p>Dein Jahrgangskalender auf einen Blick.</p>
        </header>
        {error && <p className="auth-error" role="alert">{error}</p>}
        {lockSeconds > 0 && <p className="vp-lock-message" role="status">Zu viele Anmeldungen. Versuche es in {Math.floor(lockSeconds / 60)}:{String(lockSeconds % 60).padStart(2, '0')} erneut.</p>}
        <form className="auth-form" onSubmit={event => void submit(event)}>
          <label className="auth-field">
            <CalleIcon name="user" />
            <input
              autoFocus
              autoComplete="username"
              aria-label="Dein Benutzername"
              placeholder="Benutzername"
              minLength={3}
              maxLength={64}
              type="text"
              value={username}
              disabled={busy || lockSeconds > 0 || pinStep}
              onChange={event => setUsername(event.target.value)}
              required
            />
            {!pinStep && <button className="auth-submit" type="submit" disabled={busy || lockSeconds > 0}>
              {busy ? 'Bitte warten …' : 'Weiter'} <span aria-hidden="true">→</span>
            </button>}
          </label>
          {pinStep && <div className="pin-drawer">
            <label className="auth-field">
              <CalleIcon name="lock" />
              <input
                autoFocus
                autoComplete="current-password"
                aria-label={`Vierstellige PIN für ${username}`}
                placeholder={`PIN für ${username}`}
                minLength={4}
                maxLength={4}
                inputMode="numeric"
                type={showPin ? 'text' : 'password'}
                value={pin}
                disabled={busy || lockSeconds > 0}
                onChange={event => setPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
                required
              />
              <button
                className="auth-visibility"
                type="button"
                aria-label={showPin ? 'PIN verbergen' : 'PIN anzeigen'}
                aria-pressed={showPin}
                onClick={() => setShowPin(value => !value)}
              >
                {showPin
                  ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8" /><path d="M9.9 5.2A10.8 10.8 0 0 1 12 5c7 0 11 7 11 7a17.4 17.4 0 0 1-3.1 3.8M6.2 6.2C3.5 8 1 12 1 12s4 7 11 7a10.7 10.7 0 0 0 4-.8" /></svg>
                  : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg>}
              </button>
            </label>
            <button className="auth-login-submit" type="submit" disabled={busy || lockSeconds > 0 || pin.length !== 4}>
              {busy ? 'Bitte warten …' : 'Anmelden'} <span aria-hidden="true">→</span>
            </button>
          </div>}
        </form>
        {pinStep && <div className="auth-secondary"><button type="button" onClick={() => void switchUser()}>‹ Anderen Benutzer verwenden</button></div>}
        <nav className="legal-links vp-auth-links" aria-label="Rechtliches">
          <Link to="/datenschutz">Datenschutz</Link>
          <Link to="/impressum">Impressum</Link>
          <a href={routeUsername ? `/${encodeURIComponent(routeUsername)}/calendar` : '/'}>Zum Kalender</a>
        </nav>
      </section>
    </div>
  );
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
  const hasLessons = days.some(day => periods.some(period => lessonsFor(plans[day] ?? null, period, day).length > 0));
  const hasFreeDays = days.some(day => plans[day]?.unterrichtsfrei);

  if (!days.length || !days.some(day => plans[day])) {
    return <p className="vp-empty">Für diese Woche liegen keine Plandaten vor.</p>;
  }
  if (!hasLessons && !hasFreeDays) return <p className="vp-empty">Für diese Woche wurden keine Stunden gefunden.</p>;

  return (
    <div className="vp-table-wrap">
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
                const plan = plans[day];
                const items = lessonsFor(plan, period, day);
                const second = blockMode ? lessonsFor(plan, period + 1, day) : [];
                const signature = (lessons: typeof items) => JSON.stringify(lessons.map(({ item, lesson }) => [
                  lessonSubject(item, lesson), lesson.lehrer ?? [], lesson.räume ?? [], lessonStatus(lesson), lesson.info ?? null,
                ]));
                const combined = blockMode
                  && JSON.stringify(items) !== JSON.stringify(second)
                  && signature(items) !== signature(second)
                  ? [...items, ...second]
                  : items;
                return (
                  <td key={day}>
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
  const [isDark, setIsDark] = useState(() => {
    const saved = localStorage.getItem('vp-theme');
    return saved ? saved === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  });
  const [infoAcknowledged, setInfoAcknowledged] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);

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
      if (page === 'login') navigate(`${APP_PATH}/`, { replace: true });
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
        if (!['login'].includes(page)) navigate(`${APP_PATH}/login`, { replace: true });
        return;
      }
      setPageError(reason instanceof Error ? reason.message : 'Anmeldung konnte nicht geprüft werden.');
      setSessionChecked(true);
    });
    return () => { active = false; };
  }, [navigate, page, setSessionFromPayload]);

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
      const selectedWeek = typeof value.selectedDate === 'string' ? value.selectedDate
        : typeof value.date === 'string' ? value.date : null;
      const isWeekView = page !== 'rooms' || (!params.has('datum') && params.get('frei') !== '1');
      if (isWeekView && selectedWeek && params.has('woche') && params.get('woche') !== selectedWeek) {
        params.set('woche', selectedWeek);
        navigate(`${path || APP_PATH}?${params.toString()}`, { replace: true });
        return;
      }
      setPayload(value);
    }).catch(reason => {
      if (!active) return;
      const failure = reason as Partial<ApiFailure>;
      if (failure.status === 401) {
        setSession(null);
        navigate(`${APP_PATH}/login`, { replace: true });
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
        const response = await fetch(`/vp/api/${path}?${query}`, { cache: 'no-store' });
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
  }, [location.search, page, payload, session]);

  const navigateWithQuery = (updates: Record<string, string | null>, baseSearch = location.search) => {
    const params = new URLSearchParams(baseSearch);
    for (const [key, value] of Object.entries(updates)) {
      params.delete(key);
      if (value !== null) params.set(key, value);
    }
    navigate(`${path || APP_PATH}${params.size ? `?${params}` : ''}`);
  };

  const submitLogin = async (body: URLSearchParams): Promise<{ needsPin: boolean; username?: string } | void> => {
    const value = await requestJson<JsonRecord>(`${API_PATH}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (value.needsPin) {
      return { needsPin: true, username: String(value.username ?? '') };
    }
    setSessionFromPayload(value, Boolean((value.user as JsonRecord | undefined)?.mustChangePin));
    const user = value.user as JsonRecord | undefined;
    navigate(user?.mustChangePin ? `${APP_PATH}/pin-aendern` : `${APP_PATH}/`, { replace: true });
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

  const toggleTheme = () => {
    const next = !isDark;
    setIsDark(next);
    localStorage.setItem('vp-theme', next ? 'dark' : 'light');
  };

  const selectedPage = page === 'teacher' ? 'teacher' : page === 'rooms' ? 'rooms' : page === 'subscriptions' ? 'subscriptions' : 'plan';

  if (page === 'login') {
    return <AuthPage onLogin={submitLogin} />;
  }
  if (!sessionChecked) {
    return <div className="vp-loading"><CalleLogo className="loading-logo" /><span>Vertretungsplan wird geladen …</span></div>;
  }
  if (page === 'pin') {
    return (
      <div className="auth-page vp-auth-page">
        <section className="auth-card vp-pin-card">
          <CalleLogo className="auth-logo" />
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

  if (!session) return <AuthPage onLogin={submitLogin} />;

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
      <aside className={`vp-sidebar${mobileMenuOpen ? ' is-open' : ''}`}>
        <div className="vp-brand">
          <Link to={`${APP_PATH}/`} aria-label="Zum Vertretungsplan"><CalleLogo className="vp-logo" /></Link>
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
          <CalleLogo className="vp-mobile-logo" />
          <button type="button" onClick={toggleTheme} aria-label={isDark ? 'Helles Design' : 'Dunkles Design'}>{isDark ? <Sun /> : <Moon />}</button>
        </header>
        <header className="vp-page-header">
          <div><p className="vp-eyebrow">calle · Vertretungsplan</p><h1>{pageTitle}</h1></div>
          <div className="vp-header-actions">
            <span className="vp-user-pill">{session.user.username}</span>
            <button type="button" onClick={toggleTheme} aria-label={isDark ? 'Helles Design' : 'Dunkles Design'}>{isDark ? <Sun /> : <Moon />}</button>
          </div>
        </header>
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
      <nav className="vp-mobile-dock" aria-label="Schnellnavigation">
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
      <section className="vp-card vp-week-card">
        <div className="vp-week-title"><span>Ausgewählte Woche</span><strong>{format(date, "'KW' II · d. MMMM yyyy", { locale: de })}</strong><small>Neuester Planstand: {newest}</small></div>
        <WeekControls date={date} onChange={onWeek} />
      </section>
      {data.errorMessage && <p className="vp-error" role="alert">{data.errorMessage}</p>}
      {!data.selectedClass ? (
        <section className="vp-card"><h2>Klasse auswählen</h2><div className="vp-choice-grid">{data.availableClasses.map(name => <button key={name} type="button" onClick={() => changeClass(name)}>{name}</button>)}</div></section>
      ) : (
        <>
          <section className="vp-card vp-class-toolbar">
            <h2>Klasse {data.selectedClass}</h2>
            <label>Klasse auswählen
              <select value={data.selectedClass} onChange={event => changeClass(event.target.value)}>
                {data.availableClasses.map(name => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <label className="vp-toggle"><input type="checkbox" checked={data.blockMode} onChange={event => onQuery({ block: event.target.checked ? '1' : '0' })} /><span>Block-Unterricht</span></label>
          </section>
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
      <section className="vp-card vp-week-card">
        <div className="vp-week-title"><span>Ausgewählte Woche</span><strong>{format(date, "'KW' II · d. MMMM yyyy", { locale: de })}</strong></div>
        <WeekControls date={date} onChange={onWeek} />
      </section>
      {data.errorMessage && <p className="vp-error" role="alert">{data.errorMessage}</p>}
      <section className="vp-card vp-class-toolbar">
        {data.teacher ? <h2>Lehrkraft {data.teacher}</h2> : <h2>Lehrkraft auswählen</h2>}
        <label>Lehrkraft auswählen
          <select value={data.teacher ?? ''} onChange={event => onQuery({ lehrer: event.target.value, woche: formatWeek(date), block: data.blockMode ? '1' : null })}>
            <option value="">Bitte auswählen</option>
            {data.availableTeachers.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label className="vp-toggle"><input type="checkbox" checked={data.blockMode} onChange={event => onQuery({ block: event.target.checked ? '1' : '0' })} /><span>Block-Unterricht</span></label>
      </section>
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
          <section className="vp-card vp-week-card">
            <div className="vp-week-title"><span>Ausgewählte Woche</span><strong>{format(date, "'KW' II · d. MMMM yyyy", { locale: de })}</strong></div>
            <WeekControls date={date} onChange={onWeek}>
              <button type="button" className="vp-today-button" onClick={() => onQuery({ frei: '1', datum: new Date().toLocaleDateString('sv-SE'), stunde: String(hour) })}>Freie Räume</button>
            </WeekControls>
          </section>
          {data.missingWeekData && <p className="vp-notice">Nicht alle Plandaten für beide Wochen sind verfügbar.</p>}
          <section className="vp-card vp-class-toolbar">
            <h2>{data.room ? `Raum ${data.room}` : 'Raum auswählen'}</h2>
            <label>Raum auswählen
              <select value={data.room ?? ''} onChange={event => onQuery({ raum: event.target.value, woche: formatWeek(date) })}>
                <option value="">Bitte auswählen</option>
                {rooms.map(room => <option key={room} value={room}>{room}</option>)}
              </select>
            </label>
            <label className="vp-toggle"><input type="checkbox" checked={data.blockMode} onChange={event => onQuery({ block: event.target.checked ? '1' : '0' })} /><span>Block-Unterricht</span></label>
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
          <p><strong>Server:</strong> <code>{data.ntfy.publicUrl}</code></p>
          <p><strong>Topic:</strong> <code>{data.ntfy.topic}</code></p>
          <p><strong>Benutzer:</strong> <code>{data.ntfy.username}</code></p>
          <p><strong>Passwort:</strong> <code>{data.ntfy.password}</code></p>
          <p><a href={`${data.ntfy.publicUrl.replace(/\/+$/, '')}/${encodeURIComponent(data.ntfy.topic)}`} target="_blank" rel="noreferrer">Abonnement-Adresse öffnen</a></p>
          <button type="button" className="vp-secondary-button" disabled={busy} onClick={() => void sendTest()}>Testbenachrichtigung senden</button>
        </section>
        <div className="vp-save-row"><button type="submit" disabled={busy}>{busy ? 'Wird gespeichert …' : 'Änderungen speichern'}</button></div>
      </form>
    </div>
  );
}
