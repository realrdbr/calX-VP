import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { addDays, addWeeks, format, getISOWeek, getISOWeekYear, startOfISOWeek } from 'date-fns';
import { de } from 'date-fns/locale';
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Copy, DoorOpen, Pencil, Plus, RefreshCw, RotateCcw, Settings, Trash2, X } from 'lucide-react';
import CalleIcon from '../components/CalleIcon';
import CalleLogo from '../components/CalleLogo';
import ColorPicker from '../components/ColorPicker';
import FreeRoomsPicker from '../components/FreeRoomsPicker';
import InfoModal from '../components/InfoModal';
import Onboarding from '../components/Onboarding';
import FeatureTour from '../components/FeatureTour';
import LegalLinks from '../components/LegalLinks';
import PageLegalFooter from '../components/PageLegalFooter';
import { useAccountShell } from '../components/AccountShell';
import { courseColorInk } from '../lib/courseColor';
import { defaultClientFeatures, isFeatureEnabled, normalizeUserFeatures } from '../lib/userFeatures';
import type { UserFeatures } from '../types';
import { notifyOverviewRefresh, notifyVpSubjectColorsChange } from '../lib/overviewRefresh';
import { startFeatureTour, useFeatureTourState } from '../lib/featureTour';
import { useSwipeNavigation, type SwipeDirection, type SwipeNavigationResult } from '../lib/useSwipeNavigation';
import './vp-app.css';

type JsonRecord = Record<string, unknown>;

interface VpUser {
  username: string;
  className: string;
  vpOnly: boolean;
  mustChangePin?: boolean;
  showTimes?: boolean;
  onboardingDone?: boolean;
  features?: UserFeatures;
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
  fachänderung?: boolean;
  lehreränderung?: boolean;
  raumänderung?: boolean;
  klassenänderung?: boolean;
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
  zeitplan?: Record<string, readonly [string | null, string | null] | null>;
  zusatzinfo?: string | null;
  unterrichtsfrei?: boolean;
  klassen?: Record<string, VpPlanItem>;
  lehrer?: Record<string, VpPlanItem>;
}

interface PlanFilterPreset {
  name: string;
  class_name: string;
  subject_keys: string[];
  subject_colors?: Record<string, string>;
}

interface PlanPayload extends JsonRecord {
  selectedDate: string;
  previousWeek?: string;
  nextWeek?: string;
  defaultDay?: string;
  schoolDayEnd?: string;
  selectedClass: string | null;
  selectedSubjects: string[];
  savedFilters?: PlanFilterPreset[];
  standardColors?: Record<string, string>;
  activePresetName?: string | null;
  selectedSubjectKeys?: string[];
  availableClasses: string[];
  subjectOptions: Array<{ key: string; label: string }>;
  subjectOptionsByClass?: Record<string, Array<{ key: string; label: string }>>;
  weekPlans: Record<string, VpPlan | null>;
  filtersActive: boolean;
  adminMode?: boolean;
  blockMode: boolean;
  errorMessage: string | null;
  csrfToken: string;
  infoAcknowledged: boolean;
}

interface TeacherPayload extends JsonRecord {
  date: string;
  previousWeek?: string;
  nextWeek?: string;
  defaultDay?: string;
  schoolDayEnd?: string;
  teacher: string | null;
  blockMode: boolean;
  weekPlans: Record<string, VpPlan | null>;
  nextWeekPlans: Record<string, VpPlan | null>;
  availableTeachers: string[];
  teacherLessons: Record<string, Record<string, VpLesson[]>>;
  errorMessage?: string;
}

type FreeRoomCategory = 'sss' | 'good' | 'medium' | 'bad' | 'unknown';

interface FreeRoomDetail {
  room: number;
  category: FreeRoomCategory;
  baseCategory?: FreeRoomCategory;
  consecutive: number;
  nextLesson: boolean;
}

const FREE_ROOM_CATEGORIES: readonly FreeRoomCategory[] = ['sss', 'good', 'medium', 'bad', 'unknown'];
const FREE_ROOM_CATEGORY_LABELS: Record<FreeRoomCategory, string> = {
  sss: 'SSS',
  good: 'Gut',
  medium: 'Mittel gut',
  bad: 'Schlecht',
  unknown: 'Ohne Kategorie',
};

interface RoomsPayload extends JsonRecord {
  date: string;
  previousWeek?: string;
  nextWeek?: string;
  defaultDay?: string;
  schoolDayEnd?: string;
  room: string | null;
  blockMode: boolean;
  availableRooms?: string[];
  weekPlans?: Record<string, VpPlan | null>;
  nextWeekPlans?: Record<string, VpPlan | null>;
  officialWeeklyPlans?: Array<Record<string, VpPlan | null>>;
  subjectCatalogPlans?: VpPlan[];
  missingWeekData?: boolean;
  freeRooms?: number[] | null;
  freeRoomDetails?: FreeRoomDetail[] | null;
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
  let response: Response;
  try {
    response = await fetch(path, { credentials: 'same-origin', ...init });
  } catch {
    throw new Error('Die Verbindung konnte nicht hergestellt werden. Bitte prüfe deine Internetverbindung und versuche es erneut.');
  }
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

const PAYLOAD_STORAGE_KEY = 'calle.vp.payloads.v1';
const STORED_PAYLOAD_TTL_MS = 30 * 60 * 1000;
const STORED_PAYLOAD_LIMIT = 32;
const PAYLOAD_FRESH_MS = 20_000;

interface StoredPayload {
  at: number;
  value: JsonRecord;
}

function readStoredPayloads(): Record<string, StoredPayload> {
  try {
    const raw = window.sessionStorage.getItem(PAYLOAD_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const now = Date.now();
    const result: Record<string, StoredPayload> = {};
    for (const [key, entry] of Object.entries(parsed)) {
      if (!isRecord(entry) || typeof entry.at !== 'number' || !isRecord(entry.value)) continue;
      if (now - entry.at > STORED_PAYLOAD_TTL_MS) continue;
      result[key] = { at: entry.at, value: entry.value };
    }
    return result;
  } catch {
    return {};
  }
}

function loadStoredPayload(cacheKey: string): StoredPayload | null {
  return readStoredPayloads()[cacheKey] ?? null;
}

function payloadForStorage(value: JsonRecord): JsonRecord {
  if (!Object.hasOwn(value, 'csrfToken')) return value;
  const { csrfToken: _csrfToken, ...rest } = value;
  return rest;
}

function storePayload(cacheKey: string, value: JsonRecord): void {
  try {
    const entries = readStoredPayloads();
    entries[cacheKey] = { at: Date.now(), value: payloadForStorage(value) };
    const sorted = Object.entries(entries).sort(([, a], [, b]) => b.at - a.at).slice(0, STORED_PAYLOAD_LIMIT);
    window.sessionStorage.setItem(PAYLOAD_STORAGE_KEY, JSON.stringify(Object.fromEntries(sorted)));
  } catch {
    // Private mode or a full storage area must not break the VP page.
  }
}

function pruneStoredPayloads(username: string): void {
  try {
    const prefix = `${username.toLocaleLowerCase()}|`;
    const entries = readStoredPayloads();
    const kept = Object.fromEntries(Object.entries(entries).filter(([key]) => key.startsWith(prefix)));
    if (Object.keys(kept).length === Object.keys(entries).length) return;
    if (Object.keys(kept).length) window.sessionStorage.setItem(PAYLOAD_STORAGE_KEY, JSON.stringify(kept));
    else window.sessionStorage.removeItem(PAYLOAD_STORAGE_KEY);
  } catch {
    // Storage unavailable.
  }
}

function clearStoredPayloads(): void {
  try { window.sessionStorage.removeItem(PAYLOAD_STORAGE_KEY); } catch { /* storage unavailable */ }
}

function removeStoredPayloads(prefix: string): void {
  try {
    const entries = readStoredPayloads();
    const kept = Object.fromEntries(Object.entries(entries).filter(([key]) => !key.startsWith(prefix)));
    if (Object.keys(kept).length) window.sessionStorage.setItem(PAYLOAD_STORAGE_KEY, JSON.stringify(kept));
    else window.sessionStorage.removeItem(PAYLOAD_STORAGE_KEY);
  } catch {
    // Storage unavailable.
  }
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

function defaultScheduleWeek(): Date {
  return startOfISOWeek(new Date());
}

function dateKeys(week: Record<string, VpPlan | null> | undefined): string[] {
  return Object.keys(week ?? {}).sort();
}

function clockTimeToMinutes(value?: string | null): number | null {
  const match = value?.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function pickDefaultVpDay(
  days: readonly string[],
  plans: Record<string, VpPlan | null>,
  defaultDay?: string,
  schoolDayEnd?: string,
): string {
  if (!days.length) return '';
  const isSchoolDay = (key: string) => {
    if (!days.includes(key)) return false;
    const plan = plans[key];
    return plan != null && plan.unterrichtsfrei !== true;
  };
  const findNextInWeek = (start: Date): string | null => {
    const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 12);
    for (let offset = 0; offset < 21; offset += 1) {
      const key = format(cursor, 'yyyy-MM-dd');
      if (isSchoolDay(key)) return key;
      cursor.setDate(cursor.getDate() + 1);
    }
    return null;
  };
  const now = new Date();
  const endMinutes = clockTimeToMinutes(schoolDayEnd);
  const schoolOver = endMinutes !== null && now.getHours() * 60 + now.getMinutes() >= endMinutes;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  if (schoolOver) start.setDate(start.getDate() + 1);
  const nextDay = findNextInWeek(start);
  if (nextDay) return nextDay;
  if (defaultDay && days.includes(defaultDay)) {
    const fromDefault = findNextInWeek(new Date(`${defaultDay}T12:00:00`));
    if (fromDefault) return fromDefault;
  }
  return days.find(isSchoolDay) ?? days[0]!;
}

function dateLabel(key: string, withYear = false): string {
  const date = new Date(`${key}T12:00:00`);
  return format(date, withYear ? 'EEEE, d. MMMM yyyy' : 'EEE, d. MMM', { locale: de });
}

function formatTimestamp(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return format(date, 'dd.MM.yyyy, HH:mm', { locale: de });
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

function lessonDisplaySubject(item: VpPlanItem | undefined, lesson: VpLesson): string {
  const subject = lessonSubject(item, lesson);
  if (subject !== 'Unbekannt') return subject;
  if (lessonStatus(lesson) === 'Ausfall') return lesson.info?.trim() || 'Entfällt';
  return subject;
}

function lessonCourseColorCandidates(item: VpPlanItem | undefined, lesson: VpLesson): Array<string | null | undefined> {
  const course = item?.kurse?.[String(lesson.kursnummer ?? '')];
  return [course?.kürzel, lesson.fach, lesson.fachmeta, course?.fach];
}

function findPresetSubjectColor(subjectColors: Record<string, string> | undefined, item: VpPlanItem | undefined, lesson: VpLesson): string | undefined {
  if (!subjectColors) return undefined;
  for (const raw of lessonCourseColorCandidates(item, lesson)) {
    const candidate = normalizeFilterText(raw);
    if (!candidate) continue;
    const color = subjectColors[`subject:${candidate}`];
    if (color) return color;
  }
  return undefined;
}

function lessonSubjectClass(cancelled: boolean, changed: boolean, color: string | undefined): string | undefined {
  const classes = [cancelled ? 'is-cancelled' : changed ? 'is-changed' : '', color ? 'course-color-mark' : ''].filter(Boolean);
  return classes.length ? classes.join(' ') : undefined;
}

function courseMarkStyle(color: string | undefined): CSSProperties | undefined {
  return color ? ({ '--course-color': color, '--course-color-ink': courseColorInk(color) } as CSSProperties) : undefined;
}

function normalizeFilterText(value: unknown): string {
  return String(value ?? '').trim().replace(/\s+/g, ' ');
}

function lessonMatches(lesson: VpLesson, item: VpPlanItem | undefined, selected: readonly string[]): boolean {
  if (!selected.length) return true;
  const course = item?.kurse?.[String(lesson.kursnummer ?? '')];
  const candidates = [lesson.fach, lesson.fachmeta, course?.kürzel, course?.fach]
    .map(normalizeFilterText).filter(Boolean);
  if (!candidates.length) return false;
  const selectedRaw = selected.map(normalizeFilterText).filter(Boolean);
  const selectedBase = new Set(selected.map(value => {
    const normalized = normalizeFilterText(value);
    return normalized.endsWith(')') && normalized.includes(' (')
      ? normalized.slice(0, normalized.lastIndexOf(' (')).trim()
      : normalized;
  }));
  return candidates.some(candidate => selectedBase.has(candidate)
    || selectedRaw.some(value => value === candidate || value.startsWith(`${candidate} (`)));
}

function collectRoomLessons(plan: VpPlan | null, room: string): Array<{ period: number; lesson: VpLesson; item?: VpPlanItem }> {
  if (!plan) return [];
  const classes = Object.entries(plan.klassen ?? {});
  const sources = classes.length ? classes : Object.entries(plan.lehrer ?? {});
  const results: Array<{ period: number; lesson: VpLesson; item?: VpPlanItem }> = [];
  for (const [source, item] of sources) {
    for (const [period, lessons] of Object.entries(item.stunden ?? {})) {
      for (const lesson of lessons) {
        if (lesson.räume?.some(value => value.trim() === room)) {
          results.push({
            period: Number(period),
            lesson: lesson.klassen ? lesson : { ...lesson, klassen: classes.length ? [source] : [] },
            item,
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
            for (const room of lesson.räume ?? []) {
              const normalized = room.trim();
              if (normalized && !['räume', 'raum'].includes(normalized.toLocaleLowerCase('de'))) rooms.add(normalized);
            }
          }
        }
      }
    }
  }
  return [...rooms].sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
}

type VpEntityKind = 'class' | 'teacher' | 'room';
interface VpEntityTarget { kind: VpEntityKind; value: string; }

function vpAbWeek(date: Date): string {
  return getISOWeek(date) % 2 === 0 ? 'A-Woche' : 'B-Woche';
}

const EMPTY_PLACEHOLDERS = new Set(['', '-', '--', '---', '–', '—']);

function collectPlanTeachers(...sources: Array<Record<string, VpPlan | null> | readonly (VpPlan | null)[] | undefined>): string[] {
  const names = new Set<string>();
  const add = (value: unknown) => {
    const trimmed = String(value ?? '').trim();
    if (!trimmed || EMPTY_PLACEHOLDERS.has(trimmed) || ['lehrkräfte', 'lehrkraft'].includes(trimmed.toLocaleLowerCase('de'))) return;
    names.add(trimmed);
  };
  for (const source of sources) {
    const plans: Array<VpPlan | null> = Array.isArray(source)
      ? source as Array<VpPlan | null>
      : Object.values((source ?? {}) as Record<string, VpPlan | null>);
    for (const plan of plans) {
      for (const name of Object.keys(plan?.lehrer ?? {})) add(name);
      for (const item of Object.values(plan?.klassen ?? {})) {
        for (const lessons of Object.values(item.stunden ?? {})) {
          for (const lesson of lessons) for (const name of lesson.lehrer ?? []) add(name);
        }
      }
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
}

function getLessonTeacher(item: VpPlanItem | undefined, lesson: VpLesson, cancelled: boolean): { teacherText: string; teacherCancelled: boolean } {
  const direct = (lesson.lehrer ?? []).map(value => String(value ?? '').trim()).filter(value => !EMPTY_PLACEHOLDERS.has(value));
  if (direct.length) return { teacherText: direct.join(', '), teacherCancelled: false };
  const course = item?.kurse?.[String(lesson.kursnummer ?? '')];
  const courseTeacher = String(course?.lehrer ?? '').trim();
  if (!cancelled && courseTeacher && !EMPTY_PLACEHOLDERS.has(courseTeacher)) {
    return { teacherText: courseTeacher, teacherCancelled: true };
  }
  return { teacherText: '', teacherCancelled: false };
}

function VpEntitySelect({
  kind,
  current,
  options,
  onSelect,
}: {
  kind: VpEntityKind;
  current: string | null;
  options: readonly string[];
  onSelect: (value: string) => void;
}) {
  const list = current && !options.includes(current) ? [current, ...options] : [...options];
  const selected = current && list.includes(current) ? current : kind === 'class' ? '' : list[0] ?? '';
  const groupLabel = kind === 'class' ? 'Klassen' : kind === 'teacher' ? 'Lehrkräfte' : 'Räume';
  const optionPrefix = kind === 'class' ? 'Klasse' : kind === 'teacher' ? 'Lehrer' : 'Raum';
  return (
    <label className={`vp-entity-select is-${kind}`}>
      <select
        aria-label={groupLabel}
        value={selected}
        onChange={event => {
          const value = event.target.value;
          if (value && value !== current) onSelect(value);
        }}
      >
        {kind === 'class' && !current && <option value="">Klasse auswählen</option>}
        {list.length > 0 && (
          <optgroup label={groupLabel}>
            {list.map(name => <option key={name} value={name}>{optionPrefix} {name}</option>)}
          </optgroup>
        )}
      </select>
      <ChevronDown aria-hidden="true" />
    </label>
  );
}

function ScheduleTable({
  plans,
  selected,
  mode,
  selectedSubjects = [],
  filtersActive = true,
  subjectColors,
  blockMode = false,
  showTimes = false,
  teacherLessons,
  desktopView = 'week',
  onWeek,
  defaultDay,
  schoolDayEnd,
}: {
  plans: Record<string, VpPlan | null>;
  selected: string;
  mode: 'class' | 'teacher' | 'room';
  selectedSubjects?: readonly string[];
  filtersActive?: boolean;
  subjectColors?: Record<string, string>;
  blockMode?: boolean;
  showTimes?: boolean;
  teacherLessons?: Record<string, Record<string, VpLesson[]>>;
  desktopView?: 'week' | 'day';
  onWeek?: (offset: number) => void;
  defaultDay?: string;
  schoolDayEnd?: string;
}) {
  const days = dateKeys(plans);
  const todayKey = format(new Date(), 'yyyy-MM-dd');
  const daysKey = days.join('|');
  const [mobileDay, setMobileDay] = useState<string | null>(null);
  const [showWeekOnMobile, setShowWeekOnMobile] = useState(false);
  const [, setClockTick] = useState(0);
  const [openInfoKey, setOpenInfoKey] = useState<string | null>(null);
  const [lessonPopupPosition, setLessonPopupPosition] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const emptyPointerStart = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!openInfoKey) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      emptyPointerStart.current = target?.closest('.vp-lesson, .vp-day-info, .vp-mobile-row.has-info')
        ? null
        : { x: event.clientX, y: event.clientY };
    };
    const onPointerUp = (event: PointerEvent) => {
      const start = emptyPointerStart.current;
      emptyPointerStart.current = null;
      if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) return;
      const target = event.target as HTMLElement | null;
      if (!target?.closest('.vp-lesson, .vp-day-info, .vp-mobile-row.has-info')) { setOpenInfoKey(null); setLessonPopupPosition(null); }
    };
    const onPointerCancel = () => { emptyPointerStart.current = null; };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('pointercancel', onPointerCancel);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('pointercancel', onPointerCancel);
    };
  }, [openInfoKey]);

  useEffect(() => {
    setMobileDay(null);
    setShowWeekOnMobile(false);
  }, [daysKey]);

  useEffect(() => {
    const timer = window.setInterval(() => setClockTick(value => value + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const activeMobileDay = mobileDay && days.includes(mobileDay)
    ? mobileDay
    : pickDefaultVpDay(days, plans, defaultDay, schoolDayEnd);
  const activeMobileDayIndex = days.indexOf(activeMobileDay);

  const selectMobileDay = (offset: number) => {
    const nextDay = days[activeMobileDayIndex + offset];
    if (nextDay) {
      setMobileDay(nextDay);
      setShowWeekOnMobile(false);
    }
  };
  const canSwipeDay = (direction: SwipeDirection) => Boolean(days[activeMobileDayIndex + direction]);
  const mobileDaySwipe = useSwipeNavigation({
    onNavigate: direction => selectMobileDay(direction),
    canNavigate: canSwipeDay,
  });
  const desktopDaySwipe = useSwipeNavigation({
    onNavigate: direction => selectMobileDay(direction),
    canNavigate: canSwipeDay,
  });
  const weekSwipe = useSwipeNavigation({
    onNavigate: direction => onWeek?.(direction),
    disabled: !onWeek,
  });
  const daySwipeLabel = (direction: SwipeDirection) => {
    const targetDay = days[activeMobileDayIndex + direction];
    return targetDay ? dateLabel(targetDay) : direction < 0 ? 'Vorheriger Tag' : 'Nächster Tag';
  };
  const weekSwipeLabel = (direction: SwipeDirection) => direction < 0 ? 'Vorherige Woche' : 'Nächste Woche';
  const renderSwipePeek = (swipe: SwipeNavigationResult, label: (direction: SwipeDirection) => string) => {
    if (swipe.state.phase === 'idle' || !swipe.peekStyle) return null;
    const direction = swipe.state.direction;
    const strong = swipe.state.armed || swipe.state.phase === 'leave' || swipe.state.phase === 'enter';
    return (
      <div
        className={`vp-swipe-peek ${direction === -1 ? 'is-prev' : 'is-next'}${strong ? ' is-armed' : ''}`}
        style={swipe.peekStyle}
        aria-hidden="true"
      >
        {direction === -1 ? <ChevronLeft aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
        <span>{label(direction)}</span>
      </div>
    );
  };

  const lessonsFor = (plan: VpPlan | null, period: number, currentDay: string): Array<{ lesson: VpLesson; item?: VpPlanItem }> => {
    if (!plan) return [];
    if (mode === 'room') return collectRoomLessons(plan, selected)
      .filter(item => item.period === period)
      .map(item => ({ lesson: item.lesson, item: item.item }));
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
  const periodHours = (period: number): number[] => blockMode ? [period, period + 1] : [period];

  const lessonsForPeriod = (day: string, period: number) => {
    const plan = plans[day] ?? null;
    const items = lessonsFor(plan, period, day);
    if (!blockMode) return items;

    const second = lessonsFor(plan, period + 1, day);
    const signature = (lessons: typeof items) => JSON.stringify(lessons.map(({ item, lesson }) => [
      lessonSubject(item, lesson), lesson.lehrer ?? [], lesson.räume ?? [], lessonStatus(lesson), lesson.info ?? null,
      lesson.fachänderung ?? false, lesson.lehreränderung ?? false, lesson.raumänderung ?? false, lesson.klassenänderung ?? false,
    ]));
    return JSON.stringify(items) !== JSON.stringify(second) && signature(items) !== signature(second)
      ? [...items, ...second]
      : items;
  };

  const periodTimeRange = (day: string, period: number): string | null => {
    const plan = plans[day];
    if (!plan) return null;
    const endPeriod = period + (blockMode ? 1 : 0);
    const firstLesson = lessonsFor(plan, period, day)[0]?.lesson;
    const lastLesson = lessonsFor(plan, endPeriod, day)[0]?.lesson;
    const startCandidate = firstLesson?.beginn ?? plan.zeitplan?.[String(period)]?.[0] ?? null;
    const start = startCandidate?.trim() || null;
    const endCandidate = lastLesson?.ende ?? plan.zeitplan?.[String(endPeriod)]?.[1] ?? null;
    const suppliedEnd = endCandidate?.trim() || null;
    const startMinutes = start?.match(/^(\d{1,2}):(\d{2})$/);
    const end = suppliedEnd ?? (startMinutes
      ? (() => {
        const total = Number(startMinutes[1]) * 60 + Number(startMinutes[2]) + (blockMode ? 90 : 45);
        return `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
      })()
      : null);
    return start || end ? `${start ?? '–'}–${end ?? '–'}` : null;
  };

  if (!days.length || !days.some(day => plans[day])) {
    return <p className="vp-empty">Für diese Woche liegen keine Plandaten vor.</p>;
  }
  return (
    <>
      <section
        className="vp-mobile-panel"
        aria-label="Mobiler Stundenplan"
        onClick={event => {
          const target = event.target as HTMLElement;
          if (!target.closest('.vp-mobile-row.has-info')) setOpenInfoKey(null);
        }}
      >
        {/* Kompakte Tab-Leiste: Mo–Fr + Ganze Woche direkt daneben */}
        <div className="vp-mobile-tabs" role="tablist">
          {days.map(day => {
            const date = new Date(`${day}T12:00:00`);
            const active = !showWeekOnMobile && day === activeMobileDay;
            return (
              <button
                type="button"
                key={day}
                className={`vp-mobile-tab${active ? ' is-active' : ''}${day === todayKey ? ' is-today' : ''}`}
                aria-pressed={active}
                onClick={() => { setMobileDay(day); setShowWeekOnMobile(false); }}
              >
                <span>{format(date, 'EE', { locale: de }).replace('.', '')}</span>
                <strong>{format(date, 'd.')}</strong>
              </button>
            );
          })}
          <button
            type="button"
            className={`vp-mobile-tab is-all${showWeekOnMobile ? ' is-active' : ''}`}
            aria-pressed={showWeekOnMobile}
            aria-label="Ganze Woche"
            onClick={() => setShowWeekOnMobile(v => !v)}
          >
            <CalendarDays aria-hidden="true" />
          </button>
        </div>

        {!showWeekOnMobile && activeMobileDay && (
          <div
            className="vp-mobile-day-body vp-swipe-surface"
            ref={mobileDaySwipe.targetRef}
            style={mobileDaySwipe.surfaceStyle}
          >
            {plans[activeMobileDay]?.unterrichtsfrei && (
              <p className="vp-mobile-note">An diesem Tag ist unterrichtsfrei.</p>
            )}
            {plans[activeMobileDay]?.zusatzinfo && (
              <p className="vp-mobile-note">{plans[activeMobileDay]?.zusatzinfo}</p>
            )}

            <div className="vp-mobile-rows">
              {periods.map(period => {
                const items = lessonsForPeriod(activeMobileDay, period);
                const labelNum = blockMode ? (period + 1) / 2 : period;

                if (!items.length) {
                  return (
                    <div className="vp-mobile-row is-free" key={period}>
                      <span className="vp-m-blk">{labelNum}</span>
                      {mode === 'class'
                        ? <FreeRoomsPicker
                          date={activeMobileDay}
                          hours={periodHours(period)}
                          lead={<span className="vp-m-free">Frei</span>}
                        />
                        : <span className="vp-m-free">Frei</span>}
                    </div>
                  );
                }

                const freeBlock = items.every(({ lesson }) => lessonStatus(lesson) === 'Ausfall');
                return (
                  <Fragment key={period}>
                    {items.map(({ item, lesson }, index) => {
                      const status = lessonStatus(lesson);
                      const cancelled = status === 'Ausfall';
                      const subject = lessonDisplaySubject(item, lesson);
                      const courseColor = findPresetSubjectColor(subjectColors, item, lesson);
                      const { teacherText, teacherCancelled } = mode === 'teacher'
                        ? { teacherText: '', teacherCancelled: false }
                        : getLessonTeacher(item, lesson, cancelled);
                      const classText = mode === 'teacher' && lesson.klassen?.length ? lesson.klassen.join(', ') : '';
                      const timeText = showTimes && (lesson.beginn || lesson.ende) ? `${lesson.beginn ?? ''}–${lesson.ende ?? ''}` : '';
                      const fallbackChange = Boolean(lesson.änderung && !lesson.fachänderung && !lesson.lehreränderung && !lesson.raumänderung && !lesson.klassenänderung);
                      const subjectChanged = !cancelled && Boolean(lesson.fachänderung || fallbackChange);
                      const teacherChanged = !cancelled && !teacherCancelled && Boolean(lesson.lehreränderung);
                      const roomChanged = !cancelled && Boolean(lesson.raumänderung);
                      const classChanged = !cancelled && Boolean(lesson.klassenänderung);
                      const roomText = (lesson.räume ?? []).join(', ');
                      const inlineInfo = Boolean(lesson.info?.trim()) && teacherCancelled;
                      const expandableInfo = Boolean(lesson.info?.trim()) && !inlineInfo;
                      const rowFreeRooms = freeBlock && index === items.length - 1 && mode === 'class';
                      const infoKey = `lesson:${activeMobileDay}:${period}:${index}:${subject}`;
                      const isInfoOpen = openInfoKey === infoKey;

                      return (
                        <div
                          className={`vp-mobile-row ${status.toLowerCase()}${expandableInfo ? ' has-info' : ''}${inlineInfo ? ' has-inline-info' : ''}${isInfoOpen ? ' is-open' : ''}`}
                          key={`${period}-${index}-${subject}`}
                          role={expandableInfo ? 'button' : undefined}
                          tabIndex={expandableInfo ? 0 : undefined}
                          aria-expanded={expandableInfo ? isInfoOpen : undefined}
                          onClick={event => {
                            if (!expandableInfo) { setOpenInfoKey(null); return; }
                            event.stopPropagation();
                            setOpenInfoKey(current => current === infoKey ? null : infoKey);
                          }}
                          onKeyDown={event => {
                            if (expandableInfo && (event.key === 'Enter' || event.key === ' ')) {
                              event.preventDefault();
                              setOpenInfoKey(current => current === infoKey ? null : infoKey);
                            }
                          }}
                        >
                          <span className="vp-m-blk">{labelNum}</span>
                          <div className="vp-m-main">
                            <div className="vp-m-subj">
                              <strong className={lessonSubjectClass(cancelled, subjectChanged, courseColor)} style={courseMarkStyle(courseColor)}>{subject}</strong>
                            </div>
                            {(teacherText || classText || timeText || inlineInfo) && (
                              <small className="vp-m-meta">
                                {teacherText && <span className={teacherCancelled ? 'is-teacher-cancelled' : teacherChanged ? 'is-changed' : undefined}>{teacherText}</span>}
                                {inlineInfo && <span className="vp-m-info-inline">{lesson.info}</span>}
                                {classText && <span className={classChanged ? 'is-changed' : undefined}>{classText}</span>}
                                {timeText && <span>{timeText}</span>}
                              </small>
                            )}
                            {expandableInfo && isInfoOpen && <p className="vp-m-info">{lesson.info}</p>}
                          </div>
                          {(roomText || rowFreeRooms) && (
                            <div className={`vp-m-room${rowFreeRooms ? ' has-picker' : ''}`}>
                              {roomText && <b className={roomChanged ? 'is-changed' : undefined}>{roomText}</b>}
                              {rowFreeRooms && (
                                <FreeRoomsPicker
                                  date={activeMobileDay}
                                  hours={periodHours(period)}
                                  lead={<span className="vp-m-free">Frei</span>}
                                />
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </Fragment>
                );
              })}
            </div>
            {formatTimestamp(plans[activeMobileDay]?.zeitstempel) && (
              <div className="vp-mobile-planstand">Planstand {formatTimestamp(plans[activeMobileDay]?.zeitstempel)}</div>
            )}
          </div>
        )}
      </section>

      <div className={`vp-plan-card${desktopView === 'day' ? ' is-day' : ''}`}>
        {desktopView === 'day' && (
          <section className="vp-plan-day" aria-label="Tagesplan">
            <div className="vp-plan-days" role="tablist">
              {days.map(day => {
                const date = new Date(`${day}T12:00:00`);
                const active = day === activeMobileDay;
                return (
                  <button
                    type="button"
                    key={day}
                    role="tab"
                    aria-selected={active}
                    className={`vp-plan-day-btn${active ? ' is-active' : ''}${day === todayKey ? ' is-today' : ''}`}
                    onClick={() => setMobileDay(day)}
                  >
                    <small>{format(date, 'EE', { locale: de }).replace('.', '')}</small>
                    <b>{format(date, 'd.')}</b>
                  </button>
                );
              })}
            </div>
            <div
              className="vp-plan-day-body vp-swipe-surface"
              ref={desktopDaySwipe.targetRef}
              style={desktopDaySwipe.surfaceStyle}
            >
              {activeMobileDay && (
                <>
                  <div className="vp-plan-day-meta">
                    <strong>{dateLabel(activeMobileDay)}</strong>
                    {formatTimestamp(plans[activeMobileDay]?.zeitstempel) && (
                      <span>Planstand {formatTimestamp(plans[activeMobileDay]?.zeitstempel)}</span>
                    )}
                  </div>
                  {plans[activeMobileDay]?.unterrichtsfrei && <p className="vp-plan-day-note">An diesem Tag ist unterrichtsfrei.</p>}
                  {plans[activeMobileDay]?.zusatzinfo && <p className="vp-plan-day-note">{plans[activeMobileDay]?.zusatzinfo}</p>}
                  <div className="vp-plan-les-list">
                    {periods.map(period => {
                      const items = lessonsForPeriod(activeMobileDay, period);
                      const labelNum = blockMode ? (period + 1) / 2 : period;
                      if (!items.length) {
                        return (
                          <div className="vp-plan-les is-free" key={period}>
                            <span className="vp-plan-les-nr">{labelNum}</span>
                            <div className="vp-plan-les-main"><span className="vp-plan-les-free">Frei</span></div>
                            {mode === 'class' && (
                              <FreeRoomsPicker
                                date={activeMobileDay}
                                hours={periodHours(period)}
                                className="vp-plan-les-picker"
                              />
                            )}
                          </div>
                        );
                      }
                      return items.map(({ item, lesson }, index) => {
                        const status = lessonStatus(lesson);
                        const cancelled = status === 'Ausfall';
                        const subject = lessonDisplaySubject(item, lesson);
                        const courseColor = findPresetSubjectColor(subjectColors, item, lesson);
                        const { teacherText, teacherCancelled } = mode === 'teacher'
                          ? { teacherText: '', teacherCancelled: false }
                          : getLessonTeacher(item, lesson, cancelled);
                        const classText = mode === 'teacher' && lesson.klassen?.length ? lesson.klassen.join(', ') : '';
                        const timeText = showTimes && (lesson.beginn || lesson.ende) ? `${lesson.beginn ?? ''}–${lesson.ende ?? ''}` : '';
                        const fallbackChange = Boolean(lesson.änderung && !lesson.fachänderung && !lesson.lehreränderung && !lesson.raumänderung && !lesson.klassenänderung);
                        const subjectChanged = !cancelled && Boolean(lesson.fachänderung || fallbackChange);
                        const teacherChanged = !cancelled && !teacherCancelled && Boolean(lesson.lehreränderung);
                        const roomChanged = !cancelled && Boolean(lesson.raumänderung);
                        const classChanged = !cancelled && Boolean(lesson.klassenänderung);
                        const roomText = (lesson.räume ?? []).join(', ');
                        return (
                          <div className={`vp-plan-les ${status.toLowerCase()}${index > 0 ? ' is-continuation' : ''}`} key={`${period}-${index}-${subject}`}>
                            <span className="vp-plan-les-nr">{index === 0 ? labelNum : ''}</span>
                            <div className="vp-plan-les-main">
                              <b className={lessonSubjectClass(cancelled, subjectChanged, courseColor)} style={courseMarkStyle(courseColor)}>{subject}</b>
                              {(teacherText || classText || timeText) && (
                                <small>
                                  {teacherText && <span className={teacherCancelled ? 'is-teacher-cancelled' : teacherChanged ? 'is-changed' : undefined}>{teacherText}</span>}
                                  {classText && <span className={classChanged ? 'is-changed' : undefined}>{classText}</span>}
                                  {timeText && <span>{timeText}</span>}
                                </small>
                              )}
                              {lesson.info?.trim() && <p className="vp-plan-les-info">{lesson.info}</p>}
                            </div>
                            {roomText
                              ? <span className={`vp-plan-les-room${roomChanged ? ' is-changed' : ''}`}>{roomText}</span>
                              : cancelled ? <span className="vp-plan-les-tag">Fällt aus</span> : null}
                          </div>
                        );
                      });
                    })}
                  </div>
                </>
              )}
            </div>
          </section>
        )}

        <div
          ref={weekSwipe.targetRef}
          className={`vp-table-wrap vp-week-schedule vp-swipe-surface${showWeekOnMobile ? ' is-mobile-visible' : ''}`}
          style={weekSwipe.surfaceStyle}
          onClick={event => {
          const target = event.target as HTMLElement;
      if (!target.closest('.vp-lesson, .vp-day-info')) { setOpenInfoKey(null); setLessonPopupPosition(null); }
        }}
      >
        <table className={`vp-week-table${showTimes ? ' has-times' : ''}`}>
          <colgroup>
            <col style={{ width: showTimes ? 96 : 48 }} />
            {days.map(day => <col key={day} />)}
          </colgroup>
          <thead>
            <tr>
              <th>{blockMode ? 'Bl.' : 'Std.'}</th>
              {days.map(day => {
                const dayStamp = formatTimestamp(plans[day]?.zeitstempel);
                return (
                  <th key={day} className={day === todayKey ? 'is-today' : ''}>
                    <span>{dateLabel(day)}</span>
                    {plans[day]?.unterrichtsfrei && <small>Unterrichtsfrei</small>}
                    {dayStamp && <small className="vp-day-stand">Planstand {dayStamp}</small>}
                    {plans[day]?.zusatzinfo && (
                      <details className="vp-day-info" open={openInfoKey === `day:${day}`}>
                        <summary aria-label="Zusatzinfo" onClick={event => { event.preventDefault(); event.stopPropagation(); setOpenInfoKey(current => current === `day:${day}` ? null : `day:${day}`); }}>i</summary>
                        <p>{plans[day]?.zusatzinfo}</p>
                      </details>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {periods.map(period => {
              const timeRange = showTimes ? days.map(day => periodTimeRange(day, period)).find(Boolean) : null;
              return <tr key={period}>
                <th><span className="vp-period-num">{blockMode ? (period + 1) / 2 : period}</span>{timeRange && <small className="vp-period-time">{timeRange}</small>}</th>
                {days.map(day => {
                  const combined = lessonsForPeriod(day, period);
                  const freeBlock = combined.every(({ lesson }) => lessonStatus(lesson) === 'Ausfall');
                  return (
                    <td key={day} className={day === todayKey ? 'is-today' : ''}>
                      {combined.map((entry, index) => {
                        const lesson = entry.lesson;
                        const status = lessonStatus(lesson);
                        const cancelled = status === 'Ausfall';
                        const subject = lessonDisplaySubject(entry.item, lesson);
                        const courseColor = findPresetSubjectColor(subjectColors, entry.item, lesson);
                        const { teacherText, teacherCancelled } = mode === 'teacher'
                          ? { teacherText: '', teacherCancelled: false }
                          : getLessonTeacher(entry.item, lesson, cancelled);
                        const classText = mode === 'teacher' && lesson.klassen?.length ? lesson.klassen.join(', ') : '';
                        const roomText = (lesson.räume ?? []).join(', ');
                        const fallbackChange = Boolean(lesson.änderung && !lesson.fachänderung && !lesson.lehreränderung && !lesson.raumänderung && !lesson.klassenänderung);
                        const subjectChanged = !cancelled && Boolean(lesson.fachänderung || fallbackChange);
                        const teacherChanged = !cancelled && !teacherCancelled && Boolean(lesson.lehreränderung);
                        const roomChanged = !cancelled && Boolean(lesson.raumänderung);
                        const classChanged = !cancelled && Boolean(lesson.klassenänderung);
                        const inlineInfo = Boolean(lesson.info?.trim()) && teacherCancelled;
                        const infoKey = `lesson:${day}:${period}:${index}:${subject}`;
                        return (
                        <details className={`vp-lesson ${status.toLowerCase()}${openInfoKey === infoKey && lessonPopupPosition ? ' has-fixed-popup' : ''}`} key={`${period}-${index}-${subject}`} open={openInfoKey === infoKey}>
                          <summary onClick={event => { event.preventDefault(); if (openInfoKey === infoKey) { setOpenInfoKey(null); setLessonPopupPosition(null); return; } const rect = event.currentTarget.getBoundingClientRect(); const width = Math.min(280, window.innerWidth - 24); const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)); const below = Math.max(0, window.innerHeight - rect.bottom - 16); const above = Math.max(0, rect.top - 16); const openAbove = below < 160 && above > below; const maxHeight = Math.max(80, Math.min(280, openAbove ? above : below)); const top = openAbove ? Math.max(12, rect.top - maxHeight - 4) : Math.min(rect.bottom + 4, window.innerHeight - maxHeight - 12); setLessonPopupPosition({ top, left, maxHeight }); setOpenInfoKey(infoKey); }}>
                            <strong className={lessonSubjectClass(cancelled, subjectChanged, courseColor)} style={courseMarkStyle(courseColor)}>{subject}</strong>
                            {(teacherText || classText || roomText || inlineInfo) && (
                              <span className="vp-lesson-meta">
                                {teacherText && <span className={teacherCancelled ? 'is-teacher-cancelled' : teacherChanged ? 'is-changed' : undefined}>{teacherText}</span>}
                                {inlineInfo && <span className="vp-m-info-inline">{lesson.info}</span>}
                                {classText && <span className={classChanged ? 'is-changed' : undefined}>{classText}</span>}
                                {roomText && <span className={roomChanged ? 'is-changed' : undefined}>{roomText}</span>}
                              </span>
                            )}
                            {showTimes && (lesson.beginn || lesson.ende) && <span className="vp-lesson-time">{lesson.beginn ?? '–'}–{lesson.ende ?? '–'}</span>}
                          </summary>
                          <div className="vp-lesson-details" style={openInfoKey === infoKey && lessonPopupPosition ? { position: 'fixed', top: lessonPopupPosition.top, left: lessonPopupPosition.left, right: 'auto', bottom: 'auto', width: 'min(280px, calc(100vw - 24px))', maxHeight: lessonPopupPosition.maxHeight, zIndex: 30 } : undefined}>
                            <span>Lehrkraft: {(lesson.lehrer ?? []).join(', ') || '–'}</span>
                            <span>Raum: {(lesson.räume ?? []).join(', ') || '–'}</span>
                            {mode === 'teacher' && lesson.klassen?.length ? <span>Klasse: {lesson.klassen.join(', ')}</span> : null}
                            {showTimes && (lesson.beginn || lesson.ende) ? <span>Zeit: {lesson.beginn ?? '–'}–{lesson.ende ?? '–'}</span> : null}
                            {lesson.info ? <span>{lesson.info}</span> : null}
                          </div>
                        </details>
                        );
                      })}
                      {freeBlock && (mode === 'class'
                        ? <FreeRoomsPicker date={day} hours={periodHours(period)} lead={<span className="vp-cell-free">Frei</span>} className="vp-cell-free-rooms" />
                        : <span className="vp-cell-free">Frei</span>)}
                    </td>
                  );
                })}
              </tr>
            })}
          </tbody>
        </table>
      </div>
      </div>
      {renderSwipePeek(mobileDaySwipe, daySwipeLabel)}
      {renderSwipePeek(desktopDaySwipe, daySwipeLabel)}
      {renderSwipePeek(weekSwipe, weekSwipeLabel)}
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
  const shortDate = (value: Date) => format(value, 'dd. MMM yy', { locale: de }).replace(/(\p{L})\. /u, '$1 ');
  const compactDate = (value: Date) => format(value, 'd. MMM', { locale: de });
  const abWeek = vpAbWeek(date);
  const compactAbWeek = abWeek.charAt(0);
  const label = `${shortDate(date)} – ${shortDate(addDays(date, 4))} · ${abWeek}`;
  const compactLabel = `${compactDate(date)} – ${compactDate(addDays(date, 4))} · ${compactAbWeek}`;
  return (
    <div className="vp-week-toolbar">
      <div className="vp-week-selector">
        <button type="button" className="vp-week-arrow" onClick={() => onChange(-1)} aria-label="Vorherige Woche"><ChevronLeft /></button>
        <button type="button" className="vp-week-label" onClick={() => onChange(0)} title="Diese Woche" aria-label={`${label} · Diese Woche anzeigen`}>
          <span className="vp-week-label-full">{label}</span>
          <span className="vp-week-label-compact">{compactLabel}</span>
        </button>
        <button type="button" className="vp-week-arrow" onClick={() => onChange(1)} aria-label="Nächste Woche"><ChevronRight /></button>
      </div>
      {formatWeek(date) !== formatWeek(new Date()) && (
        <button type="button" className="vp-today-button vp-week-today is-other-week" onClick={() => onChange(0)}>Diese Woche</button>
      )}
      {children}
    </div>
  );
}

export default function VpApp() {
  const location = useLocation();
  const navigate = useNavigate();
  const { themeMode, vpBlockMode, vpShowTimes } = useAccountShell();
  const activeTour = useFeatureTourState();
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
  const pagePath = page === 'plan' ? `${APP_PATH}/` : (path || APP_PATH);
  const [session, setSession] = useState<VpSession | null>(null);
  const [sessionChecked, setSessionChecked] = useState(false);
  const [payload, setPayload] = useState<JsonRecord | null>(null);
  const [payloadPage, setPayloadPage] = useState<string | null>(null);

  const payloadCache = useRef(new Map<string, JsonRecord>());
  const payloadFetchedAt = useRef(new Map<string, number>());
  const payloadRef = useRef<JsonRecord | null>(null);
  payloadRef.current = payload;
  const prefetchingPages = useRef(new Map<string, Promise<JsonRecord>>());
  const earlyPages = useRef(new Map<string, Promise<JsonRecord>>());
  const cacheEpoch = useRef(0);
  const activePayloadKey = useRef<string | null>(null);
  const filterMutationId = useRef(0);
  const rememberCachedPayload = useCallback((username: string, endpoint: string, requestedKey: string, cached: JsonRecord) => {
    const keys = new Set([requestedKey]);
    const resolvedWeek = typeof cached.selectedDate === 'string' ? cached.selectedDate
      : typeof cached.date === 'string' ? cached.date : null;
    if (endpoint === 'teacher' && resolvedWeek) {
      keys.add(`${username}|teacher|woche=${encodeURIComponent(resolvedWeek)}`);
    }
    const now = Date.now();
    for (const key of keys) {
      payloadCache.current.delete(key);
      payloadCache.current.set(key, cached);
      payloadFetchedAt.current.delete(key);
      payloadFetchedAt.current.set(key, now);
      if (endpoint !== 'subscriptions') storePayload(key, cached);
    }
    while (payloadCache.current.size > 40) payloadCache.current.delete(payloadCache.current.keys().next().value!);
    while (payloadFetchedAt.current.size > 40) payloadFetchedAt.current.delete(payloadFetchedAt.current.keys().next().value!);
  }, []);
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState('');
  const showLessonTimes = vpShowTimes;
  const showCalendarNotifications = session
    ? isFeatureEnabled('calendar', normalizeUserFeatures(session.user.features, defaultClientFeatures({ vpOnly: session.user.vpOnly })), session.user.vpOnly)
    : false;
  const [reloadKey, setReloadKey] = useState(0);
  const lastReloadKey = useRef(0);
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
    const vpOnly = Boolean(value.user.vpOnly);
    setSession({
      user: {
        username: String(value.user.username ?? ''),
        className: String(value.user.className ?? ''),
        vpOnly,
        mustChangePin,
        features: normalizeUserFeatures(value.user.features, defaultClientFeatures({ vpOnly })),
        showTimes: isRecord(value.user.displayPreferences) ? value.user.displayPreferences.vpShowTimes === true : false,
        onboardingDone: isRecord(value.user.displayPreferences) ? value.user.displayPreferences.onboardingDone === true : false,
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
        cacheEpoch.current += 1;
        payloadCache.current.clear();
        payloadFetchedAt.current.clear();
        earlyPages.current.clear();
        prefetchingPages.current.clear();
        clearStoredPayloads();
        activePayloadKey.current = null;
        setSessionFromPayload(failure.payload, true);
        setSessionChecked(true);
        if (page !== 'pin') navigate(`${APP_PATH}/pin-aendern`, { replace: true });
        return;
      }
      if (failure.status === 401) {
        cacheEpoch.current += 1;
        payloadCache.current.clear();
        payloadFetchedAt.current.clear();
        earlyPages.current.clear();
        clearStoredPayloads();
        activePayloadKey.current = null;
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
    if (session || page === 'login' || page === 'pin') return;
    const endpoint = page === 'plan' ? 'plan' : page === 'teacher' ? 'teacher' : page === 'rooms' ? 'rooms' : 'subscriptions';
    const params = new URLSearchParams(location.search);
    const query = params.toString();
    const requestUrl = `${API_PATH}/${endpoint}${query ? `?${query}` : ''}`;
    if (earlyPages.current.has(requestUrl)) return;
    const request = requestJson<JsonRecord>(requestUrl);
    earlyPages.current.set(requestUrl, request);
    void request.catch(() => undefined);
  }, [API_PATH, location.search, page, session]);

  useEffect(() => {
    if (!sessionChecked || !session || page === 'login' || page === 'pin') {
      setPayload(null);
      setPayloadPage(null);
      return;
    }
    const endpoint = page === 'plan' ? 'plan'
      : page === 'teacher' ? 'teacher'
        : page === 'rooms' ? 'rooms' : 'subscriptions';
    const params = new URLSearchParams(location.search);
      // An omitted week lets the server choose the next instructional week
      // when today is a weekend or a school-free day.
    const query = params.toString();
    const cacheKey = `${session.user.username.toLocaleLowerCase()}|${endpoint}|${query}`;
    activePayloadKey.current = cacheKey;
    let active = true;
    const epoch = cacheEpoch.current;
    if (endpoint !== 'subscriptions') pruneStoredPayloads(session.user.username);
    const stored = endpoint === 'subscriptions' ? null : loadStoredPayload(cacheKey);
    let cachedPayload = payloadCache.current.get(cacheKey);
    if (!cachedPayload && stored) {
      cachedPayload = stored.value;
      payloadCache.current.set(cacheKey, cachedPayload);
      payloadFetchedAt.current.set(cacheKey, stored.at);
    }
    if (cachedPayload) {
      payloadCache.current.delete(cacheKey);
      payloadCache.current.set(cacheKey, cachedPayload);
    }
    const requestUrl = `${API_PATH}/${endpoint}${query ? `?${query}` : ''}`;
    const forceFresh = reloadKey !== lastReloadKey.current;
    lastReloadKey.current = reloadKey;
    const freeRoomView = page === 'rooms' && (params.has('datum') || params.get('frei') === '1');
    const previousIsFreeRooms = payloadRef.current !== null
      && typeof (payloadRef.current as RoomsPayload).hour === 'number';
    const previousIsRoomSchedule = payloadRef.current !== null && !previousIsFreeRooms;
    // Keep the current view mounted while a new week/entity loads so switching
    // class, teacher, room or the free-room date never flashes a blank page.
    const canKeepPreviousPayload = page === 'plan' || page === 'teacher'
      || (page === 'rooms' && (freeRoomView ? previousIsFreeRooms : previousIsRoomSchedule));
    const keepPreviousPayload = !cachedPayload && !forceFresh && payloadPage === page && canKeepPreviousPayload;
    setLoading(!cachedPayload || forceFresh);
    if (!keepPreviousPayload) {
      setPayload(cachedPayload ?? null);
      setPayloadPage(cachedPayload ? endpoint : null);
    }
    setPageError('');
    const earlyRequest = earlyPages.current.get(requestUrl);
    if (earlyRequest) earlyPages.current.delete(requestUrl);
    const pendingRequest = forceFresh ? undefined : prefetchingPages.current.get(cacheKey) ?? earlyRequest;
    if (cachedPayload && Date.now() - (payloadFetchedAt.current.get(cacheKey) ?? 0) < PAYLOAD_FRESH_MS) {
      void pendingRequest?.catch(() => undefined);
      return () => { active = false; };
    }
    void (pendingRequest ?? requestJson<JsonRecord>(requestUrl, forceFresh ? { cache: 'no-store' } : undefined)).then(value => {
      if (!active || cacheEpoch.current !== epoch) return;
      if (params.has('fach') || params.has('fach_clear')) {
        params.delete('fach');
        params.delete('fach_clear');
        navigate(`${pagePath}${params.size ? `?${params}` : ''}`, { replace: true });
        return;
      }
      const pagePayload = page === 'teacher' ? normalizeTeacherPayload(value) : value;
      const selectedWeek = typeof pagePayload.selectedDate === 'string' ? pagePayload.selectedDate
        : typeof pagePayload.date === 'string' ? pagePayload.date : null;
      const isWeekView = page !== 'rooms' || (!params.has('datum') && params.get('frei') !== '1');
      if (isWeekView && selectedWeek && params.has('woche') && params.get('woche') !== selectedWeek) {
        params.set('woche', selectedWeek);
        navigate(`${pagePath}?${params.toString()}`, { replace: true });
        return;
      }
      rememberCachedPayload(session.user.username.toLocaleLowerCase(), endpoint, cacheKey, pagePayload);
      setPayload(pagePayload);
      setPayloadPage(endpoint);
    }).catch(reason => {
      if (!active) return;
      const failure = reason as Partial<ApiFailure>;
      if (failure.status === 401) {
        cacheEpoch.current += 1;
        payloadCache.current.clear();
        payloadFetchedAt.current.clear();
        earlyPages.current.clear();
        clearStoredPayloads();
        activePayloadKey.current = null;
        setSession(null);
        navigate(`/login?${new URLSearchParams({
          username: routeUsername ?? '',
          next: `${location.pathname}${location.search}`,
        }).toString()}`, { replace: true });
      } else if (failure.status === 428) {
        cacheEpoch.current += 1;
        payloadCache.current.clear();
        payloadFetchedAt.current.clear();
        earlyPages.current.clear();
        prefetchingPages.current.clear();
        clearStoredPayloads();
        activePayloadKey.current = null;
        if (failure.payload) setSessionFromPayload(failure.payload, true);
        navigate(`${APP_PATH}/pin-aendern`, { replace: true });
      } else setPageError(reason instanceof Error ? reason.message : 'Die VP-Daten konnten nicht geladen werden.');
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [location.search, page, session, sessionChecked, navigate, setSessionFromPayload, rememberCachedPayload, reloadKey]);

  useEffect(() => {
    if (!session || page === 'login' || page === 'pin') return;
    const epoch = cacheEpoch.current;
    const timers = new Map<Element, number>();
    const username = session.user.username.toLocaleLowerCase();
    const warmTarget = (element: Element, delay: number) => {
      const label = element.textContent?.trim().toLocaleLowerCase() ?? '';
      const href = element instanceof HTMLAnchorElement ? element.getAttribute('href') ?? '' : '';
      const endpoint = label.includes('mitteilung') || href.endsWith('/vp/abos') ? 'subscriptions'
        : label.includes('lehr') ? 'teacher'
          : label.includes('raum') ? 'rooms'
            : label.includes('klass') ? 'plan' : null;
      if (!endpoint || endpoint === page) return;
      const query = '';
      const key = `${username}|${endpoint}|${query}`;
      if (payloadCache.current.has(key) || prefetchingPages.current.has(key)) return;
      const previousTimer = timers.get(element);
      if (previousTimer !== undefined) window.clearTimeout(previousTimer);
      const timer = window.setTimeout(() => {
        timers.delete(element);
        if (payloadCache.current.has(key) || prefetchingPages.current.has(key)) return;
        const request = requestJson<JsonRecord>(`${API_PATH}/${endpoint}`);
        prefetchingPages.current.set(key, request);
        void request.then(value => {
          if (cacheEpoch.current !== epoch) return;
          const cached = endpoint === 'teacher' ? normalizeTeacherPayload(value) : value;
          rememberCachedPayload(username, endpoint, key, cached);
        }).catch(() => undefined).finally(() => {
          prefetchingPages.current.delete(key);
        });
      }, delay);
      timers.set(element, timer);
    };
    const findTarget = (target: EventTarget | null) => target instanceof Element
      ? target.closest('.sub-nav a, .account-plan-subnav a, .dock-plan-submenu [data-dock-subpage], a.nav-btn[href$="/vp/abos"], button.dock-btn[data-dock-page]') : null;
    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      const element = findTarget(event.target);
      if (!element || (event.relatedTarget instanceof Node && element.contains(event.relatedTarget))) return;
      warmTarget(element, 60);
    };
    const onPointerOut = (event: PointerEvent) => {
      const element = findTarget(event.target);
      if (!element || (event.relatedTarget instanceof Node && element.contains(event.relatedTarget))) return;
      const timer = timers.get(element);
      if (timer !== undefined) window.clearTimeout(timer);
      timers.delete(element);
    };
    const onFocusIn = (event: FocusEvent) => {
      const element = findTarget(event.target);
      if (element) warmTarget(element, 0);
    };
    const onPointerDown = (event: PointerEvent) => {
      const element = findTarget(event.target);
      if (element) warmTarget(element, 0);
    };
    document.addEventListener('pointerover', onPointerOver);
    document.addEventListener('pointerout', onPointerOut);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('pointerover', onPointerOver);
      document.removeEventListener('pointerout', onPointerOut);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('pointerdown', onPointerDown);
      for (const timer of timers.values()) window.clearTimeout(timer);
    };
  }, [API_PATH, page, session, rememberCachedPayload]);

  useEffect(() => {
    if (!session || page === 'login' || page === 'pin') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const epoch = cacheEpoch.current;
    const username = session.user.username.toLocaleLowerCase();
    const sessionFeatures = normalizeUserFeatures(session.user.features, defaultClientFeatures({ vpOnly: session.user.vpOnly }));
    const canPrefetchPlan = isFeatureEnabled('vp', sessionFeatures, session.user.vpOnly);
    const canPrefetchNotify = isFeatureEnabled('notify', sessionFeatures, session.user.vpOnly);
    const allTargets: Array<{ endpoint: 'plan' | 'teacher' | 'rooms' | 'subscriptions'; query: string }> = [
      ...(canPrefetchPlan ? [
        { endpoint: 'plan' as const, query: '' },
        { endpoint: 'teacher' as const, query: '' },
        { endpoint: 'rooms' as const, query: '' },
      ] : []),
      ...(canPrefetchNotify ? [{ endpoint: 'subscriptions' as const, query: '' }] : []),
    ];
    const targets = allTargets.filter(target => target.endpoint !== page);
    const warm = () => {
      for (const { endpoint, query } of targets) {
        const key = `${username}|${endpoint}|${query}`;
        if (payloadCache.current.has(key) || prefetchingPages.current.has(key)) continue;
        const request = requestJson<JsonRecord>(`${API_PATH}/${endpoint}${query ? `?${query}` : ''}`);
        prefetchingPages.current.set(key, request);
        void request.then(value => {
          if (cacheEpoch.current !== epoch) return;
          const cached = endpoint === 'teacher' ? normalizeTeacherPayload(value) : value;
          rememberCachedPayload(username, endpoint, key, cached);
        }).catch(() => undefined).finally(() => {
          prefetchingPages.current.delete(key);
        });
      }
    };
    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    let idleId: number | null = null;
    let timeoutId: number | null = null;
    const tourActive = activeTour?.variant === 'vp' && activeTour.username === username;
    if (tourActive) {
      warm();
    } else if (typeof idleWindow.requestIdleCallback === 'function') {
      idleId = idleWindow.requestIdleCallback(warm, { timeout: 400 });
    } else {
      timeoutId = window.setTimeout(warm, 150);
    }
    return () => {
      if (idleId !== null) idleWindow.cancelIdleCallback?.(idleId);
      if (timeoutId !== null) window.clearTimeout(timeoutId);
    };
  }, [API_PATH, activeTour?.username, activeTour?.variant, page, session, rememberCachedPayload]);

  useEffect(() => {
    if (!session || page === 'login' || page === 'pin' || page === 'subscriptions') return;
    let timer: number | null = null;
    let stopped = false;
    let fastPollsRemaining = 15;
    const search = new URLSearchParams(location.search);
    const freeRoomView = page === 'rooms' && (search.has('datum') || search.get('frei') === '1');
    const payloadIncomplete = (current: JsonRecord | null): boolean => {
      if (!current) return true;
      if (freeRoomView) return current.loading === true;
      if (page === 'plan' || page === 'teacher' || page === 'rooms') {
        if (page === 'rooms' && current.missingWeekData === true) return true;
        if (!isRecord(current.weekPlans)) return true;
        const values = Object.values(current.weekPlans);
        return values.length === 0 || values.every(plan => plan === null);
      }
      return false;
    };
    const refreshVersion = async () => {
      try {
        if (document.visibilityState !== 'visible') return;
        const path = freeRoomView ? 'room-version' : 'plan-version';
        const payloadRoomDate = (payloadRef.current as RoomsPayload | null)?.date;
        const currentRoomDate = search.get('datum')
          ?? (payloadRoomDate && /^\d{4}-\d{2}-\d{2}$/.test(payloadRoomDate) ? payloadRoomDate : null);
        if (freeRoomView && !currentRoomDate) return;
        const selectedWeek = search.get('woche')
          ?? (payloadRef.current && typeof payloadRef.current.selectedDate === 'string' ? payloadRef.current.selectedDate : null)
          ?? (payloadRef.current && typeof payloadRef.current.date === 'string' ? formatWeek(parseWeek(payloadRef.current.date)) : null)
          ?? formatWeek(defaultScheduleWeek());
        const query = freeRoomView
          ? `datum=${encodeURIComponent(currentRoomDate!)}`
          : `woche=${encodeURIComponent(selectedWeek)}`;
        const response = await fetch(`${APP_PATH}/api/${path}?${query}`, { cache: 'no-store' });
        if (!response.ok) return;
        const version = await response.json() as { version?: string; errorMessage?: string | null };
        const data = payloadRef.current as { planVersion?: string; version?: string; errorMessage?: string | null } | null;
        if ((data?.version && data.version !== version.version)
          || (data?.planVersion && data.planVersion !== version.version)
          || (freeRoomView && version.errorMessage && !data?.errorMessage)) {
          if (activePayloadKey.current) payloadFetchedAt.current.delete(activePayloadKey.current);
          setReloadKey(value => value + 1);
        }
      } catch {
        // A temporary version-check failure does not interrupt the displayed plan.
      }
    };
    const schedule = (delay?: number) => {
      if (timer !== null) window.clearTimeout(timer);
      if (stopped || document.visibilityState !== 'visible') return;
      const current = payloadRef.current as { loading?: boolean } | null;
      const waitingForRoomPlan = freeRoomView && current?.loading === true;
      const incomplete = fastPollsRemaining > 0 && payloadIncomplete(payloadRef.current);
      if (incomplete && !waitingForRoomPlan) fastPollsRemaining -= 1;
      const fast = waitingForRoomPlan || incomplete;
      timer = window.setTimeout(async () => {
        await refreshVersion();
        schedule(fast ? 2000 : 60_000);
      }, delay ?? (waitingForRoomPlan ? 1000 : fast ? 2000 : 60_000));
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') schedule(0);
      else if (timer !== null) { window.clearTimeout(timer); timer = null; }
    };
    schedule(freeRoomView ? 1000 : undefined);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [APP_PATH, location.search, page, reloadKey, session]);

  const navigateWithQuery = (updates: Record<string, string | null>, baseSearch = location.search) => {
    const params = new URLSearchParams(baseSearch);
    for (const [key, value] of Object.entries(updates)) {
      params.delete(key);
      if (value !== null) params.set(key, value);
    }
    navigate(`${pagePath}${params.size ? `?${params}` : ''}`);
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
      cacheEpoch.current += 1;
      payloadCache.current.clear();
      payloadFetchedAt.current.clear();
      earlyPages.current.clear();
      clearStoredPayloads();
      activePayloadKey.current = null;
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
      cacheEpoch.current += 1;
      payloadCache.current.clear();
      payloadFetchedAt.current.clear();
      earlyPages.current.clear();
      prefetchingPages.current.clear();
      clearStoredPayloads();
      activePayloadKey.current = null;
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

  const persistPlanFilters = (subjects: string[], asStandard = false) => {
    if (!session || !planData?.selectedClass) return;
    const mutationId = ++filterMutationId.current;
    const payloadKey = activePayloadKey.current;
    const previousSubjects = planData.selectedSubjects;
    const activePreset = asStandard ? null : planData.activePresetName ?? null;
    setPageError('');
    setPayload(current => {
      if (!current) return current;
      const next = { ...current, selectedSubjects: subjects };
      const usernamePrefix = `${session.user.username.toLocaleLowerCase()}|plan|`;
      for (const [cacheKey, cached] of payloadCache.current) {
        if (cacheKey.startsWith(usernamePrefix) && cached.selectedClass === planData.selectedClass) {
          payloadCache.current.set(cacheKey, { ...cached, selectedSubjects: subjects });
        }
      }
      const cacheKey = activePayloadKey.current;
      if (cacheKey) {
        payloadCache.current.set(cacheKey, next);
        payloadFetchedAt.current.set(cacheKey, Date.now());
      }
      return next;
    });
    const body = new URLSearchParams({
      csrf_token: session.csrfToken,
      class_name: planData.selectedClass,
    });
    if (activePreset) body.set('preset_name', activePreset);
    if (asStandard) body.set('keep_preset', '1');
    const selectedKeys = planData.subjectOptions
      .filter(option => subjects.includes(option.label))
      .map(option => option.key);
    selectedKeys.forEach(key => body.append('subject_key', key));
    void postApi('plan-filters', body).then(result => {
      if (activePreset && Array.isArray(result.savedFilters)) {
        setPayload(current => current ? { ...current, savedFilters: result.savedFilters as PlanFilterPreset[] } : current);
      }
      notifyOverviewRefresh();
      if (activePayloadKey.current !== payloadKey) return;
      const params = new URLSearchParams(location.search);
      if (params.has('fach') || params.has('fach_clear') || params.has('show_all')) {
        params.delete('fach');
        params.delete('fach_clear');
        params.delete('show_all');
        navigate(`${pagePath}${params.size ? `?${params}` : ''}`, { replace: true });
      }
    }).catch(reason => {
      if (filterMutationId.current === mutationId && activePayloadKey.current === payloadKey) {
        setPayload(current => current ? { ...current, selectedSubjects: previousSubjects } : current);
      }
      setPageError(reason instanceof Error ? reason.message : 'Die Fachfilter konnten nicht gespeichert werden.');
    });
  };

  const invalidatePlanPayloadCache = () => {
    if (!session) return;
    const prefix = `${session.user.username.toLocaleLowerCase()}|plan|`;
    for (const key of [...payloadCache.current.keys()]) {
      if (!key.startsWith(prefix)) continue;
      payloadCache.current.delete(key);
      payloadFetchedAt.current.delete(key);
    }
    removeStoredPayloads(prefix);
  };

  const applyPresetResult = (result: JsonRecord, fallbackClass: string | null) => {
    const targetClass = typeof result.selectedClass === 'string' ? result.selectedClass : fallbackClass;
    const selectedSubjects = Array.isArray(result.selectedSubjects)
      ? result.selectedSubjects.filter((value): value is string => typeof value === 'string')
      : null;
    const savedFilters = Array.isArray(result.savedFilters) ? result.savedFilters as PlanFilterPreset[] : null;
    const standardColors = result.standardColors && typeof result.standardColors === 'object' && !Array.isArray(result.standardColors)
      ? result.standardColors as Record<string, string>
      : null;
    const activePresetName = typeof result.activePresetName === 'string' ? result.activePresetName : null;
    setPayload(current => {
      if (!current || payloadPage !== 'plan') return current;
      const next: JsonRecord = { ...current };
      if (targetClass) next.selectedClass = targetClass;
      if (selectedSubjects) next.selectedSubjects = selectedSubjects;
      if (savedFilters) next.savedFilters = savedFilters;
      if (standardColors) next.standardColors = standardColors;
      if (typeof result.filtersActive === 'boolean') next.filtersActive = result.filtersActive;
      if (Object.hasOwn(result, 'activePresetName')) next.activePresetName = activePresetName;
      return next;
    });
    return { targetClass, activePresetName };
  };

  const changePlanClass = async (className: string) => {
    if (!session) return;
    setPageError('');
    try {
      const result = await postApi('filter-preset', new URLSearchParams({
        csrf_token: session.csrfToken,
        intent: 'class',
        class_name: className,
      }));
      invalidatePlanPayloadCache();
      applyPresetResult(result, className);
      const params = new URLSearchParams(location.search);
      params.delete('fach');
      params.delete('fach_clear');
      params.delete('block');
      params.set('woche', formatWeek(weekDate));
      params.set('klasse', className);
      navigate(`${pagePath}?${params.toString()}`);
    } catch (reason) {
      setPageError(reason instanceof Error ? reason.message : 'Die Klasse konnte nicht gewechselt werden.');
    }
  };

  const selectPlanPreset = async (name: string | null) => {
    if (!session || !planData?.selectedClass) return;
    const className = planData.selectedClass;
    const body = new URLSearchParams({
      csrf_token: session.csrfToken,
      intent: name ? 'apply' : 'standard',
      preset_name: name ?? '',
      class_name: className,
    });
    setPageError('');
    try {
      const result = await postApi('filter-preset', body);
      invalidatePlanPayloadCache();
      const { targetClass } = applyPresetResult(result, className);
      const params = new URLSearchParams(location.search);
      const hadFilterQuery = params.has('fach') || params.has('fach_clear') || params.has('show_all');
      params.delete('fach');
      params.delete('fach_clear');
      params.delete('show_all');
      if (targetClass && targetClass !== className) {
        params.set('woche', formatWeek(weekDate));
        params.set('klasse', targetClass);
        navigate(`${pagePath}?${params.toString()}`);
      } else if (hadFilterQuery) {
        params.set('woche', formatWeek(weekDate));
        if (targetClass) params.set('klasse', targetClass);
        navigate(`${pagePath}?${params.toString()}`, { replace: true });
      } else {
        setReloadKey(value => value + 1);
      }
    } catch (reason) {
      setPageError(reason instanceof Error ? reason.message : 'Das Filter-Preset konnte nicht angewendet werden.');
    }
  };

  const createPlanPreset = async (rawName: string, requestedClass: string, subjectLabels: string[], subjectColors: Record<string, string> = {}) => {
    if (!session || !planData?.selectedClass) throw new Error('Keine Klasse ausgewählt.');
    const name = rawName.trim();
    if (!name || name.length > 32) throw new Error('Der Preset-Name muss zwischen 1 und 32 Zeichen lang sein.');
    if (name.toLocaleLowerCase('de') === 'standard') throw new Error('Der Name „Standard“ ist reserviert.');
    const className = requestedClass.trim() || planData.selectedClass;
    const options = planData.subjectOptionsByClass?.[className]
      ?? (className === planData.selectedClass ? planData.subjectOptions : []);
    const body = new URLSearchParams({
      csrf_token: session.csrfToken,
      intent: 'save',
      preset_name: name,
      class_name: className,
      subject_colors: JSON.stringify(subjectColors),
    });
    options
      .filter(option => subjectLabels.includes(option.label))
      .forEach(option => body.append('subject_key', option.key));
    const result = await postApi('filter-preset', body);
    applyPresetResult(result, className);
    const params = new URLSearchParams(location.search);
    if (params.has('fach') || params.has('fach_clear') || params.has('show_all')) {
      params.delete('fach');
      params.delete('fach_clear');
      params.delete('show_all');
      navigate(`${pagePath}${params.size ? `?${params}` : ''}`, { replace: true });
    }
  };

  const updatePlanPreset = async (name: string, originalName: string, requestedClass: string, subjectLabels: string[], subjectColors: Record<string, string> = {}) => {
    if (!session || !planData?.selectedClass) throw new Error('Keine Klasse ausgewählt.');
    const previousClass = planData.selectedClass;
    const className = requestedClass.trim() || previousClass;
    const options = planData.subjectOptionsByClass?.[className]
      ?? (className === previousClass ? planData.subjectOptions : []);
    const body = new URLSearchParams({
      csrf_token: session.csrfToken,
      intent: 'update',
      preset_name: name,
      original_name: originalName,
      class_name: className,
      subject_colors: JSON.stringify(subjectColors),
    });
    options
      .filter(option => subjectLabels.includes(option.label))
      .forEach(option => body.append('subject_key', option.key));
    const result = await postApi('filter-preset', body);
    const resultClass = typeof result.selectedClass === 'string' ? result.selectedClass : null;
    if (resultClass && resultClass !== previousClass) {
      invalidatePlanPayloadCache();
      const params = new URLSearchParams(location.search);
      params.delete('fach');
      params.delete('fach_clear');
      params.delete('show_all');
      params.set('woche', formatWeek(weekDate));
      params.set('klasse', resultClass);
      navigate(`${pagePath}?${params.toString()}`);
      return;
    }
    applyPresetResult(result, null);
  };

  const savePlanStandard = (subjectLabels: string[]) => {
    persistPlanFilters(subjectLabels, true);
  };

  const savePlanPresetColors = async (presetName: string | null, className: string, colors: Record<string, string>) => {
    if (!session) throw new Error('Du bist nicht angemeldet.');
    const body = new URLSearchParams({
      csrf_token: session.csrfToken,
      class_name: className,
      colors: JSON.stringify(colors),
    });
    if (presetName) body.set('preset_name', presetName);
    const result = await postApi('preset-colors', body);
    let patch: Partial<JsonRecord> | null = null;
    if (presetName) {
      const savedFilters = Array.isArray(result.savedFilters) ? result.savedFilters as PlanFilterPreset[] : null;
      if (savedFilters) patch = { savedFilters };
    } else if (result.standardColors && typeof result.standardColors === 'object' && !Array.isArray(result.standardColors)) {
      patch = { standardColors: result.standardColors as Record<string, string> };
    }
    const username = session.user.username.toLocaleLowerCase();
    const activeKey = activePayloadKey.current;
    const currentPayload = payloadRef.current;
    invalidatePlanPayloadCache();
    if (patch) {
      setPayload(current => current && payloadPage === 'plan' ? { ...current, ...patch } : current);
      if (activeKey && currentPayload && payloadPage === 'plan' && activeKey.startsWith(`${username}|plan|`)) {
        const next = { ...currentPayload, ...patch };
        payloadRef.current = next;
        rememberCachedPayload(username, 'plan', activeKey, next);
      }
    }
    notifyOverviewRefresh();
  };

  const deletePlanPreset = async (name: string) => {
    if (!session || !planData?.selectedClass) throw new Error('Keine Klasse ausgewählt.');
    setPageError('');
    const result = await postApi('filter-preset', new URLSearchParams({
      csrf_token: session.csrfToken,
      intent: 'delete',
      preset_name: name,
      class_name: planData.selectedClass,
    }));
    if (planData.activePresetName === name) {
      await selectPlanPreset(null);
      return;
    }
    const savedFilters = Array.isArray(result.savedFilters) ? result.savedFilters as PlanFilterPreset[] : null;
    if (savedFilters) {
      setPayload(current => current && payloadPage === 'plan' ? { ...current, savedFilters } : current);
    } else {
      setReloadKey(value => value + 1);
    }
  };

  const changeWeek = (offset: number) => {
    const requested = new URLSearchParams(location.search).get('woche');
    const activePayload = payloadPage === page
      ? payload as { selectedDate?: string; date?: string; previousWeek?: string; nextWeek?: string } | null
      : null;
    const payloadDate = typeof activePayload?.selectedDate === 'string' && /^\d{4}-W\d{2}$/.test(activePayload.selectedDate)
      ? activePayload.selectedDate
      : typeof activePayload?.date === 'string' && /^\d{4}-W\d{2}$/.test(activePayload.date)
        ? activePayload.date
        : undefined;
    const current = parseWeek(requested ?? payloadDate);
    let next: Date;
    if (offset === 0) {
      next = startOfISOWeek(new Date());
    } else {
      const adjacent = offset < 0 ? activePayload?.previousWeek : activePayload?.nextWeek;
      next = typeof adjacent === 'string' && /^\d{4}-W\d{2}$/.test(adjacent)
        ? parseWeek(adjacent)
        : addWeeks(current, offset);
    }
    navigateWithQuery({ woche: formatWeek(next) });
  };

  const selectedPage = page === 'teacher' ? 'teacher' : page === 'rooms' ? 'rooms' : page === 'subscriptions' ? 'subscriptions' : 'plan';

  const [vpOnboardingDismissed, setVpOnboardingDismissed] = useState(false);
  const [vpOnboardingStarted, setVpOnboardingStarted] = useState(false);
  const [vpTourPromptDismissed, setVpTourPromptDismissed] = useState(false);
  const onboardingPlan = payloadPage === 'plan' && payload && typeof payload === 'object'
    ? payload as unknown as PlanPayload : null;
  const vpOnboardingMissingSubjects = Boolean(
    onboardingPlan
    && Array.isArray(onboardingPlan.subjectOptions)
    && onboardingPlan.subjectOptions.length > 0
    && (onboardingPlan.selectedSubjectKeys?.length ?? onboardingPlan.selectedSubjects?.length ?? 0) === 0,
  );
  useEffect(() => {
    if (!session?.user.vpOnly || vpOnboardingDismissed) return;
    if (!infoAcknowledged || session.user.mustChangePin || vpOnboardingMissingSubjects) setVpOnboardingStarted(true);
  }, [infoAcknowledged, session, vpOnboardingDismissed, vpOnboardingMissingSubjects]);
  const saveOnboardingPin = async (pin: string) => {
    if (!session) throw new Error('Anmeldung erforderlich.');
    await postApi('pin', new URLSearchParams({ csrf_token: session.csrfToken, pin, pin_confirm: pin }));
    cacheEpoch.current += 1;
    payloadCache.current.clear();
    payloadFetchedAt.current.clear();
    earlyPages.current.clear();
    prefetchingPages.current.clear();
    clearStoredPayloads();
    activePayloadKey.current = null;
    try {
      const fresh = await requestJson<JsonRecord>(`${API_PATH}/session`);
      setSessionFromPayload(fresh);
    } catch {
      setSession(current => current ? { ...current, user: { ...current.user, mustChangePin: false } } : current);
    }
    setReloadKey(value => value + 1);
  };
  const markVpOnboardingDone = async () => {
    if (!session) return;
    try {
      await postApi('onboarding-done', new URLSearchParams({ csrf_token: session.csrfToken }));
    } catch {
      // Keep the local state so the prompt does not reopen; the flag retries on the next completion.
    }
    setSession(current => current ? { ...current, user: { ...current.user, onboardingDone: true } } : current);
  };
  useEffect(() => {
    const sessionName = session?.user.username.toLocaleLowerCase();
    if (!sessionName) return;
    const onTourFinished = (event: Event) => {
      const detail = (event as CustomEvent<{ variant?: string; username?: string }>).detail;
      if (detail?.variant !== 'vp' || detail.username !== sessionName) return;
      setVpTourPromptDismissed(true);
      setSession(current => current ? { ...current, user: { ...current.user, onboardingDone: true } } : current);
    };
    window.addEventListener('calle-tour-finished', onTourFinished);
    return () => window.removeEventListener('calle-tour-finished', onTourFinished);
  }, [session?.user.username]);
  const saveOnboardingSubjects = async (className: string, keys: string[]) => {
    if (!session) throw new Error('Anmeldung erforderlich.');
    const body = new URLSearchParams({ csrf_token: session.csrfToken, class_name: className, keep_preset: '1' });
    keys.forEach(key => body.append('subject_key', key));
    await postApi('plan-filters', body);
    cacheEpoch.current += 1;
    payloadCache.current.clear();
    payloadFetchedAt.current.clear();
    earlyPages.current.clear();
    prefetchingPages.current.clear();
    activePayloadKey.current = null;
    setReloadKey(value => value + 1);
    notifyOverviewRefresh();
  };

  if (page === 'login') return <Navigate to={loginPageUrl} replace />;
  if (!sessionChecked) {
    return <div className="calle-loading is-page" role="status">calle lädt …</div>;
  }
  if (session && session.user.vpOnly && vpOnboardingStarted && !vpOnboardingDismissed) {
    return (
      <Onboarding
        variant="vp"
        username={session.user.username}
        infoAcknowledged={infoAcknowledged}
        hasPin={!session.user.mustChangePin}
        forcePinChange={Boolean(session.user.mustChangePin)}
        onAcknowledgeInfo={async () => { await acknowledgeInfo(); }}
        onSavePin={async pin => { await saveOnboardingPin(pin); }}
        onLoadSubjects={async () => {
          const plan = await requestJson<PlanPayload>(`${API_PATH}/plan`);
          const options = Array.isArray(plan.subjectOptions) ? plan.subjectOptions : [];
          if (!options.length) return null;
          return {
            className: typeof plan.selectedClass === 'string' && plan.selectedClass ? plan.selectedClass : session.user.className,
            options,
            selectedKeys: Array.isArray(plan.selectedSubjectKeys) ? plan.selectedSubjectKeys : [],
          };
        }}
        onSaveSubjects={async (className, keys) => { await saveOnboardingSubjects(className, keys); }}
        onFinish={async action => {
          setVpOnboardingDismissed(true);
          if (page === 'pin') navigate(`${APP_PATH}/`, { replace: true });
          if (action === 'tour') {
            setVpTourPromptDismissed(true);
            if (session) startFeatureTour('vp', session.user.username);
          } else {
            await markVpOnboardingDone();
          }
        }}
      />
    );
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
          <LegalLinks themeMode={isDark ? 'dark' : 'light'} className="vp-auth-links" />
        </section>
      </div>
    );
  }

  if (!session) {
    return pageError
      ? <div className="vp-error" role="alert">{pageError}</div>
      : <Navigate to={loginPageUrl} replace />;
  }

  // A page switch must never render the previous page's payload with the new
  // view: the field shapes differ and would crash the render.
  const pagePayload = payloadPage === page ? payload : null;
  const switchingPage = payload !== null && pagePayload === null;
  const rawPlanData = pagePayload as PlanPayload | null;
  const planData = rawPlanData;
  const teacherData = pagePayload as TeacherPayload | null;
  const roomData = pagePayload as RoomsPayload | null;
  const subscriptionData = pagePayload as SubscriptionPayload | null;
  const roomSchedule = page === 'rooms' && !new URLSearchParams(location.search).has('frei') && !new URLSearchParams(location.search).has('datum');
  const requestedWeek = new URLSearchParams(location.search).get('woche');
  const payloadWeek = page === 'plan' && rawPlanData && typeof rawPlanData.selectedDate === 'string'
    ? rawPlanData.selectedDate
    : page === 'teacher' && teacherData && typeof teacherData.date === 'string'
      ? teacherData.date
      : roomSchedule && roomData && typeof roomData.date === 'string'
        ? roomData.date
        : undefined;
  const weekDate = parseWeek(requestedWeek ?? (payloadWeek && /^\d{4}-W\d{2}$/.test(payloadWeek) ? payloadWeek : undefined));
  const currentQuery = new URLSearchParams(location.search);
  const classOverride = currentQuery.get('klasse');
  const teacherOverride = currentQuery.get('lehrer');
  const roomOverride = currentQuery.get('raum');
  const openRoomPlan = (room: string, dateValue: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) return;
    const week = formatWeek(startOfISOWeek(new Date(`${dateValue}T12:00:00`)));
    const params = new URLSearchParams({ woche: week, raum: room });
    navigate(`${APP_PATH}/raeume?${params.toString()}`);
  };
  const selectEntity = (target: VpEntityTarget) => {
    const params = new URLSearchParams({ woche: formatWeek(weekDate) });
    if (target.kind === 'class') {
      params.set('klasse', target.value);
      navigate(`${APP_PATH}/?${params.toString()}`);
    } else if (target.kind === 'teacher') {
      params.set('lehrer', target.value);
      navigate(`${APP_PATH}/lehrer?${params.toString()}`);
    } else {
      params.set('raum', target.value);
      navigate(`${APP_PATH}/raeume?${params.toString()}`);
    }
  };
  const pageHeading = page === 'subscriptions' ? 'Mitteilungen'
    : page === 'teacher' ? 'Lehrkräfte'
      : page === 'rooms' ? 'Räume' : 'Vertretungsplan';
  const showVpTourPrompt = Boolean(
    session.user.vpOnly
    && session.user.onboardingDone === false
    && !vpTourPromptDismissed
    && !activeTour
    && !(vpOnboardingStarted && !vpOnboardingDismissed)
    && page === 'plan'
    && pagePayload
    && infoAcknowledged
    && !session.user.mustChangePin,
  );

  return (
    <div className="vp-react-app" data-theme={isDark ? 'dark' : 'light'}>
      <main className="vp-main" aria-busy={loading}>
        <div className={`vp-refresh-bar${loading && Boolean(pagePayload) ? ' is-active' : ''}`} aria-hidden="true" />
        <header className="page-header vp-page-header">
          <div><h1>{pageHeading}</h1></div>
        </header>
        {pageError && <p className="vp-error" role="alert">{pageError}</p>}
        {(loading || switchingPage) && !pagePayload && <div className="calle-loading" role="status">calle lädt …</div>}
        {pagePayload && page === 'plan' && planData && (
          <PlanView
            data={planData}
            pickerClass={classOverride}
            date={weekDate}
            blockMode={vpBlockMode}
            showLessonTimes={showLessonTimes}
            onWeek={changeWeek}
            onQuery={(values) => navigateWithQuery(values)}
            onClassChange={(className) => { void changePlanClass(className); }}
            onFilter={persistPlanFilters}
            onPresetSelect={selectPlanPreset}
            onPresetCreate={createPlanPreset}
            onPresetUpdate={updatePlanPreset}
            onPresetDelete={deletePlanPreset}
            onStandardSave={savePlanStandard}
            onPresetColorsSave={savePlanPresetColors}
          />
        )}
        {pagePayload && page === 'teacher' && teacherData && (
          <TeacherView
            data={teacherData}
            pickerTeacher={teacherOverride}
            date={weekDate}
            blockMode={vpBlockMode}
            showLessonTimes={showLessonTimes}
            onWeek={changeWeek}
            onQuery={(values) => navigateWithQuery(values)}
            onSelectTarget={selectEntity}
          />
        )}
        {pagePayload && page === 'rooms' && roomData && (
          <RoomsView
            data={roomData}
            pickerRoom={roomOverride}
            date={weekDate}
            blockMode={vpBlockMode}
            showLessonTimes={showLessonTimes}
            schedule={roomSchedule}
            onWeek={changeWeek}
            onQuery={(values) => navigateWithQuery(values)}
            onSelectTarget={selectEntity}
            onOpenRoomPlan={openRoomPlan}
            refreshing={loading}
            onRetry={() => {
              if (activePayloadKey.current) payloadFetchedAt.current.delete(activePayloadKey.current);
              setReloadKey(value => value + 1);
            }}
          />
        )}
        {pagePayload && page === 'subscriptions' && subscriptionData && (
          <SubscriptionsView
            data={subscriptionData}
            showCalendar={showCalendarNotifications}
            csrfToken={session.csrfToken}
            onSave={async body => {
              await postApi('subscriptions', body);
              setPageError('');
              const cacheKey = `${session.user.username.toLocaleLowerCase()}|subscriptions|`;
              payloadCache.current.delete(cacheKey);
              payloadFetchedAt.current.delete(cacheKey);
              notifyOverviewRefresh();
            }}
            onTest={async () => { await postApi('subscriptions/test', new URLSearchParams({ csrf_token: session.csrfToken })); }}
          />
        )}
        <PageLegalFooter themeMode={isDark ? 'dark' : 'light'} className="mobile-only vp-page-footer" />
      </main>
      <InfoModal
        isOpen={infoOpen || !infoAcknowledged}
        required={!infoAcknowledged}
        onClose={() => setInfoOpen(false)}
        onAcknowledge={acknowledgeInfo}
        themeMode={isDark ? 'dark' : 'light'}
      />
      {showVpTourPrompt && (
        <FeatureTour
          variant="vp"
          username={session.user.username}
          mode="ask"
          onStart={() => {
            setVpTourPromptDismissed(true);
            startFeatureTour('vp', session.user.username);
          }}
          onDismiss={() => {
            setVpTourPromptDismissed(true);
            void markVpOnboardingDone();
          }}
        />
      )}
    </div>
  );
}

function PlanView({
  data,
  pickerClass = null,
  date,
  blockMode,
  showLessonTimes,
  onWeek,
  onClassChange,
  onPresetSelect,
  onPresetCreate,
  onPresetUpdate,
  onPresetDelete,
  onStandardSave,
  onPresetColorsSave,
}: {
  data: PlanPayload;
  pickerClass?: string | null;
  date: Date;
  blockMode: boolean;
  showLessonTimes: boolean;
  onWeek: (offset: number) => void;
  onQuery: (values: Record<string, string | null>) => void;
  onClassChange: (className: string) => void;
  onFilter: (values: string[]) => void;
  onPresetSelect: (name: string | null) => void | Promise<void>;
  onPresetCreate: (name: string, className: string, subjects: string[], colors?: Record<string, string>) => Promise<void>;
  onPresetUpdate: (name: string, originalName: string, className: string, subjects: string[], colors?: Record<string, string>) => Promise<void>;
  onPresetDelete: (name: string) => void | Promise<void>;
  onStandardSave: (subjects: string[]) => void;
  onPresetColorsSave: (presetName: string | null, className: string, colors: Record<string, string>) => Promise<void>;
}) {
  const { accentColor, className: accountClassName } = useAccountShell();
  const ALL_PRESET = '__all__';
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const [desktopView, setDesktopView] = useState<'week' | 'day'>('week');
  const [presetEditor, setPresetEditor] = useState<
    | { mode: 'standard' }
    | { mode: 'edit'; name: string; originalName: string; className: string }
    | null
  >(null);
  const [presetDraftName, setPresetDraftName] = useState('');
  const [presetDraftClass, setPresetDraftClass] = useState('');
  const [presetDraftSubjects, setPresetDraftSubjects] = useState<string[]>([]);
  const [presetDraftColors, setPresetDraftColors] = useState<Record<string, string>>({});
  const [presetError, setPresetError] = useState('');
  const [presetBusy, setPresetBusy] = useState(false);
  const [pendingStandardEdit, setPendingStandardEdit] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<PlanFilterPreset | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const presetMenuRef = useRef<HTMLDivElement>(null);
  const renamePromiseRef = useRef<{ key: string; promise: Promise<boolean> } | null>(null);
  const pendingColorSaveRef = useRef<{ name: string | null; className: string; colors: Record<string, string> } | null>(null);
  const colorSaveChainRef = useRef<Promise<boolean> | null>(null);

  const savedPresets = Array.isArray(data.savedFilters) ? data.savedFilters : [];
  const allPresetActive = data.activePresetName === ALL_PRESET;
  const activePresetFilter = data.activePresetName && data.activePresetName !== ALL_PRESET
    ? savedPresets.find(filter => filter.name === data.activePresetName) ?? null
    : null;
  const activePreset = activePresetFilter?.name ?? '';
  const activePresetLabel = allPresetActive ? 'Alle'
    : activePresetFilter ? `${activePresetFilter.name} · ${activePresetFilter.class_name}`
      : 'Standard';
  const activeSubjectColors = allPresetActive || !activePresetFilter
    ? data.standardColors ?? {}
    : activePresetFilter.subject_colors ?? {};
  const previewingDraftColors = presetEditor?.mode === 'standard'
    ? !allPresetActive && !activePresetFilter
    : presetEditor?.mode === 'edit'
      ? Boolean(activePresetFilter && (activePresetFilter.name === presetEditor.originalName || activePresetFilter.name === presetEditor.name))
      : false;
  const summarySubjectColors = previewingDraftColors ? presetDraftColors : activeSubjectColors;
  useEffect(() => {
    notifyVpSubjectColorsChange(summarySubjectColors);
  }, [summarySubjectColors]);
  const subjectOptionsForClass = (className: string) => {
    const byClass = data.subjectOptionsByClass?.[className];
    if (byClass) return byClass;
    return className === data.selectedClass ? data.subjectOptions : [];
  };
  const editorClassOptions = [...new Set([
    ...Object.entries(data.subjectOptionsByClass ?? {}).filter(([, options]) => options.length > 0).map(([name]) => name),
    ...data.availableClasses,
    ...savedPresets.map(filter => filter.class_name),
    ...(data.selectedClass ? [data.selectedClass] : []),
  ])].filter(Boolean).sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));

  useEffect(() => {
    if (!presetMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!presetMenuRef.current?.contains(event.target as Node)) setPresetMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPresetMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [presetMenuOpen]);

  useEffect(() => {
    if (!deleteTarget) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !deleteBusy) setDeleteTarget(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [deleteTarget, deleteBusy]);

  const runColorSaveQueue = (): Promise<boolean> => {
    if (colorSaveChainRef.current) return colorSaveChainRef.current;
    const run = (async () => {
      let hadError = false;
      while (pendingColorSaveRef.current) {
        const pending = pendingColorSaveRef.current;
        pendingColorSaveRef.current = null;
        try {
          await onPresetColorsSave(pending.name, pending.className, pending.colors);
          if (hadError) {
            hadError = false;
            setPresetError('');
          }
        } catch (reason) {
          hadError = true;
          setPresetError(reason instanceof Error ? reason.message : 'Die Farben konnten nicht gespeichert werden.');
          if (!pendingColorSaveRef.current) {
            pendingColorSaveRef.current = pending;
            return false;
          }
          // A newer color change arrived while this request failed. Try it next.
        }
      }
      return true;
    })();
    colorSaveChainRef.current = run;
    void run.then(() => {
      if (colorSaveChainRef.current === run) colorSaveChainRef.current = null;
    });
    return run;
  };

  const savePresetColors = (name: string | null, className: string, colors: Record<string, string>) => {
    pendingColorSaveRef.current = { name, className, colors };
    void runColorSaveQueue();
  };

  const flushPendingColorSave = async (): Promise<boolean> => {
    while (colorSaveChainRef.current) {
      const ok = await colorSaveChainRef.current;
      if (!ok) return false;
    }
    if (pendingColorSaveRef.current) return runColorSaveQueue();
    return true;
  };

  const closePresetEditor = async () => {
    if (presetEditor?.mode === 'edit') {
      const saved = await savePresetRename();
      if (!saved) return;
    }
    if (!(await flushPendingColorSave())) return;
    setPresetEditor(null);
    setPresetError('');
  };
  const choosePreset = (value: string | null) => {
    setPresetMenuOpen(false);
    void Promise.resolve(onPresetSelect(value));
  };
  const subjectLabelParts = (label: string): [string, string] => {
    const match = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(label);
    return match ? [match[1], match[2]] : [label, ''];
  };
  const openStandardEditor = () => {
    setPresetMenuOpen(false);
    setDeleteTarget(null);
    setPresetDraftName('Standard');
    setPresetDraftClass(data.selectedClass ?? '');
    setPresetDraftSubjects(data.selectedSubjects);
    const optionKeys = new Set(data.subjectOptions.map(option => option.key));
    setPresetDraftColors(Object.fromEntries(
      Object.entries(data.standardColors ?? {}).filter(([key]) => optionKeys.has(key)),
    ));
    setPresetError('');
    setPresetEditor({ mode: 'standard' });
  };
  useEffect(() => {
    if (!pendingStandardEdit) return;
    if (data.selectedClass === accountClassName && !data.activePresetName) {
      setPendingStandardEdit(false);
      openStandardEditor();
    }
  }, [pendingStandardEdit, data.selectedClass, data.activePresetName, accountClassName]); // eslint-disable-line react-hooks/exhaustive-deps
  const requestStandardEditor = () => {
    setPresetMenuOpen(false);
    if (accountClassName && data.selectedClass !== accountClassName) {
      setPendingStandardEdit(true);
      void Promise.resolve(onPresetSelect(null));
      return;
    }
    openStandardEditor();
  };
  const openPresetEditor = (filter: PlanFilterPreset) => {
    setPresetMenuOpen(false);
    setDeleteTarget(null);
    const options = subjectOptionsForClass(filter.class_name);
    const labels = new Map(options.map(option => [option.key, option.label]));
    const optionKeys = new Set(options.map(option => option.key));
    setPresetDraftName(filter.name);
    setPresetDraftClass(filter.class_name);
    setPresetDraftSubjects(filter.subject_keys.flatMap(key => labels.has(key) ? [labels.get(key)!] : []));
    setPresetDraftColors(Object.fromEntries(
      Object.entries(filter.subject_colors ?? {}).filter(([key]) => optionKeys.has(key)),
    ));
    setPresetError('');
    setPresetEditor({ mode: 'edit', name: filter.name, originalName: filter.name, className: filter.class_name });
  };
  const openNewPresetEditor = async () => {
    setPresetMenuOpen(false);
    setDeleteTarget(null);
    setPresetError('');
    const targetClass = data.selectedClass;
    if (!targetClass) return;
    let index = savedPresets.length + 1;
    let suggested = `Preset ${index}`;
    while (savedPresets.some(filter => filter.name.toLocaleLowerCase('de') === suggested.toLocaleLowerCase('de'))) {
      index += 1;
      suggested = `Preset ${index}`;
    }
    setPresetBusy(true);
    try {
      await onPresetCreate(suggested, targetClass, [], {});
      setPresetDraftName(suggested);
      setPresetDraftClass(targetClass);
      setPresetDraftSubjects([]);
      setPresetDraftColors({});
      setPresetEditor({ mode: 'edit', name: suggested, originalName: suggested, className: targetClass });
    } catch (reason) {
      setPresetError(reason instanceof Error ? reason.message : 'Das Preset konnte nicht erstellt werden.');
    } finally {
      setPresetBusy(false);
    }
  };
  const toggleDraftSubject = (label: string) => {
    if (!presetEditor) return;
    const next = presetDraftSubjects.includes(label)
      ? presetDraftSubjects.filter(item => item !== label)
      : [...presetDraftSubjects, label];
    setPresetDraftSubjects(next);
    setPresetError('');
    if (presetEditor.mode === 'standard') {
      onStandardSave(next);
    } else if (presetEditor.mode === 'edit') {
      const editor = presetEditor;
      const className = presetDraftClass || editor.className;
      void (async () => {
        if (!(await flushPendingColorSave())) return;
        await onPresetUpdate(editor.name, editor.originalName, className, next, presetDraftColors);
      })().catch(reason => {
        setPresetError(reason instanceof Error ? reason.message : 'Das Preset konnte nicht gespeichert werden.');
      });
    }
  };
  const changeDraftSubjectColor = (key: string, color: string) => {
    if (!presetEditor) return;
    const next = { ...presetDraftColors };
    if (color) next[key] = color.toLowerCase();
    else delete next[key];
    setPresetDraftColors(next);
    setPresetError('');
    const presetName = presetEditor.mode === 'edit' ? presetEditor.name : null;
    const className = presetEditor.mode === 'edit'
      ? presetDraftClass || presetEditor.className || ''
      : presetDraftClass || data.selectedClass || '';
    if (!className) return;
    savePresetColors(presetName, className, next);
  };
  const changeDraftClass = async (nextClass: string) => {
    if (!presetEditor || presetEditor.mode !== 'edit' || !nextClass || nextClass === presetDraftClass) return;
    const saved = await savePresetRename();
    if (!saved) return;
    if (!(await flushPendingColorSave())) return;
    const currentName = presetDraftName.trim() || presetEditor.name;
    const oldOptions = subjectOptionsForClass(presetDraftClass || presetEditor.className);
    const selectedKeys = new Set(oldOptions.filter(option => presetDraftSubjects.includes(option.label)).map(option => option.key));
    const newOptions = subjectOptionsForClass(nextClass);
    const nextLabels = newOptions
      .filter(option => selectedKeys.has(option.key) || presetDraftSubjects.includes(option.label))
      .map(option => option.label);
    const nextColorKeys = new Set(newOptions.map(option => option.key));
    const nextColors = Object.fromEntries(Object.entries(presetDraftColors).filter(([key]) => nextColorKeys.has(key)));
    setPresetDraftClass(nextClass);
    setPresetDraftSubjects(nextLabels);
    setPresetDraftColors(nextColors);
    setPresetError('');
    try {
      await onPresetUpdate(currentName, currentName, nextClass, nextLabels, nextColors);
      setPresetEditor(current => current && current.mode === 'edit' ? { ...current, className: nextClass } : current);
    } catch (reason) {
      setPresetDraftClass(presetDraftClass);
      setPresetDraftSubjects(presetDraftSubjects);
      setPresetDraftColors(presetDraftColors);
      setPresetError(reason instanceof Error ? reason.message : 'Das Preset konnte nicht gespeichert werden.');
    }
  };
  const savePresetRename = (): Promise<boolean> => {
    if (!presetEditor || presetEditor.mode !== 'edit') return Promise.resolve(true);
    const name = presetDraftName.trim();
    if (!name) {
      setPresetError('Bitte gib einen Namen für das Preset ein.');
      return Promise.resolve(false);
    }
    const className = presetDraftClass.trim() || presetEditor.className || '';
    if (!className) {
      setPresetError('Bitte wähle eine Klasse für das Preset.');
      return Promise.resolve(false);
    }
    const originalName = presetEditor.originalName;
    if (name === presetEditor.name && className === presetEditor.className) return Promise.resolve(true);
    if (name.toLocaleLowerCase('de') === 'standard' || name === ALL_PRESET) {
      setPresetError('Der Name „Standard“ ist reserviert.');
      return Promise.resolve(false);
    }
    const key = `${originalName}→${name}|${presetEditor.className}→${className}`;
    if (renamePromiseRef.current?.key === key) return renamePromiseRef.current.promise;
    setPresetBusy(true);
    setPresetError('');
    const promise = (async () => {
      try {
        if (!(await flushPendingColorSave())) return false;
        await onPresetUpdate(name, originalName, className, presetDraftSubjects, presetDraftColors);
        setPresetEditor({ mode: 'edit', name, originalName: name, className });
        setPresetDraftName(name);
        setPresetDraftClass(className);
        return true;
      } catch (reason) {
        setPresetError(reason instanceof Error ? reason.message : 'Das Preset konnte nicht gespeichert werden.');
        return false;
      } finally {
        setPresetBusy(false);
        if (renamePromiseRef.current?.key === key) renamePromiseRef.current = null;
      }
    })();
    renamePromiseRef.current = { key, promise };
    return promise;
  };
  const requestDeletePreset = (filter: PlanFilterPreset) => {
    setPresetMenuOpen(false);
    setPresetError('');
    setDeleteTarget(filter);
  };
  const confirmDeletePreset = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setPresetError('');
    try {
      if (!(await flushPendingColorSave())) return;
      await Promise.resolve(onPresetDelete(deleteTarget.name));
      setDeleteTarget(null);
    } catch (reason) {
      setPresetError(reason instanceof Error ? reason.message : 'Das Preset konnte nicht gelöscht werden.');
    } finally {
      setDeleteBusy(false);
    }
  };
  const changeClass = (className: string) => onClassChange(className);
  const pickerClasses = data.selectedClass && !data.availableClasses.includes(data.selectedClass)
    ? [data.selectedClass, ...data.availableClasses]
    : data.availableClasses;
  const editorSubjectOptions = presetEditor?.mode === 'standard'
    ? data.subjectOptions
    : subjectOptionsForClass(presetDraftClass || data.selectedClass || '');

  return (
    <div className="vp-page-content">
      <section className="vp-vp-toolbar vp-plan-toolbar-card">
        <div className="vp-plan-toolbar-row vp-vp-week">
          <WeekControls date={date} onChange={onWeek} />
        </div>
        <div className="vp-vp-controls vp-plan-toolbar-controls">
          <VpEntitySelect
            kind="class"
            current={pickerClass ?? data.selectedClass}
            options={pickerClasses}
            onSelect={changeClass}
          />
          {data.selectedClass && (
            <div className="vp-preset-control" ref={presetMenuRef}>
              <button
                type="button"
                className="vp-preset-button"
                aria-haspopup="menu"
                aria-expanded={presetMenuOpen}
                aria-label={`Preset: ${activePresetLabel}`}
                onClick={() => setPresetMenuOpen(open => !open)}
              >
                <span>{activePresetLabel}</span>
                <ChevronDown aria-hidden="true" />
              </button>
              {presetMenuOpen && (
                <div className="vp-preset-menu" role="menu" aria-label="Preset auswählen">
                  <div className="vp-preset-menu-row">
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={allPresetActive}
                      className={`vp-preset-menu-main${allPresetActive ? ' is-active' : ''}`}
                      onClick={() => choosePreset(ALL_PRESET)}
                    ><span className="vp-preset-name">Alle</span></button>
                    <span className="vp-preset-actions" aria-hidden="true" />
                  </div>
                  <div className="vp-preset-menu-row">
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={!allPresetActive && !activePreset}
                      className={`vp-preset-menu-main${!allPresetActive && !activePreset ? ' is-active' : ''}`}
                      onClick={() => choosePreset(null)}
                    >
                      <span className="vp-preset-name">Standard</span>
                      {(accountClassName || data.selectedClass) && (
                        <small className="vp-preset-class">Klasse {accountClassName || data.selectedClass}</small>
                      )}
                    </button>
                    <span className="vp-preset-actions">
                      <button
                        type="button"
                        className="vp-preset-icon-btn"
                        aria-label="Fächer für Standard einstellen"
                        title="Fächer für Standard einstellen"
                        onClick={requestStandardEditor}
                      ><Pencil aria-hidden="true" /></button>
                    </span>
                  </div>
                  {savedPresets.map(filter => {
                    const inactiveForClass = filter.class_name !== data.selectedClass;
                    return (
                      <div className={`vp-preset-menu-row${inactiveForClass ? ' is-inactive' : ''}`} key={filter.name}>
                        <button
                          type="button"
                          role="menuitemradio"
                          aria-checked={activePreset === filter.name}
                          className={`vp-preset-menu-main${activePreset === filter.name ? ' is-active' : ''}${inactiveForClass ? ' is-inactive' : ''}`}
                          onClick={() => choosePreset(filter.name)}
                        >
                          <span className="vp-preset-name">{filter.name}</span>
                          <small className="vp-preset-class">Klasse {filter.class_name}</small>
                        </button>
                        <span className="vp-preset-actions">
                          <button
                            type="button"
                            className="vp-preset-icon-btn"
                            aria-label={`Fächer für ${filter.name} einstellen`}
                            title="Fächer einstellen"
                            onClick={() => openPresetEditor(filter)}
                          ><Pencil aria-hidden="true" /></button>
                          <button
                            type="button"
                            className="vp-preset-icon-btn is-danger"
                            aria-label={`${filter.name} löschen`}
                            title="Preset löschen"
                            onClick={() => requestDeletePreset(filter)}
                          ><Trash2 aria-hidden="true" /></button>
                        </span>
                      </div>
                    );
                  })}
                  <button
                    type="button"
                    role="menuitem"
                    className="vp-preset-manage"
                    disabled={presetBusy}
                    onClick={() => void openNewPresetEditor()}
                  ><Plus aria-hidden="true" />Preset hinzufügen</button>
                </div>
              )}
            </div>
          )}
          <div className="vp-view-toggle" role="group" aria-label="Ansicht">
            <button type="button" className={desktopView === 'day' ? 'is-active' : ''} aria-pressed={desktopView === 'day'} onClick={() => setDesktopView('day')}>Tag</button>
            <button type="button" className={desktopView === 'week' ? 'is-active' : ''} aria-pressed={desktopView === 'week'} onClick={() => setDesktopView('week')}>Woche</button>
          </div>
        </div>
      </section>
      {data.errorMessage && <p className="vp-error" role="alert">{data.errorMessage}</p>}
      {!data.selectedClass ? (
        <section className="vp-card vp-class-picker"><h2>Klasse auswählen</h2><div className="vp-choice-grid vp-plan-class-grid">{data.availableClasses.map(name => <button key={name} type="button" onClick={() => changeClass(name)}>{name}</button>)}</div></section>
      ) : (
        <>
          <ScheduleTable
            plans={data.weekPlans}
            selected={data.selectedClass}
            mode="class"
            selectedSubjects={data.selectedSubjects}
            filtersActive={data.filtersActive}
            subjectColors={activeSubjectColors}
            blockMode={blockMode}
            showTimes={showLessonTimes}
            desktopView={desktopView}
            onWeek={onWeek}
            defaultDay={data.defaultDay}
            schoolDayEnd={data.schoolDayEnd}
          />
        </>
      )}
      {deleteTarget && (
        <div
          className="vp-preset-confirm-backdrop"
          role="presentation"
          onClick={() => { if (!deleteBusy) setDeleteTarget(null); }}
        >
          <section
            className="vp-preset-confirm-sheet"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="vp-preset-delete-title"
            onClick={event => event.stopPropagation()}
          >
            <h1 id="vp-preset-delete-title">Preset löschen?</h1>
            <p className="vp-preset-confirm-text">
              Möchtest du „{deleteTarget.name}“ wirklich löschen? Die Fächer-Auswahl dieses Presets wird entfernt.
            </p>
            {presetError && <p className="vp-preset-dialog-error" role="alert">{presetError}</p>}
            <div className="vp-preset-dialog-actions">
              <button type="button" disabled={deleteBusy} onClick={() => setDeleteTarget(null)}>Abbrechen</button>
              <button type="button" className="is-danger" disabled={deleteBusy} onClick={() => void confirmDeletePreset()}>
                {deleteBusy ? 'Wird gelöscht …' : 'Löschen'}
              </button>
            </div>
          </section>
        </div>
      )}
      {presetEditor && (
        <div className="vp-sheet-backdrop vp-preset-backdrop" role="presentation" onClick={() => void closePresetEditor()}>
          <section
            className="vp-sheet vp-preset-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={presetEditor.mode === 'standard' ? 'Standard' : 'Preset bearbeiten'}
            onClick={event => event.stopPropagation()}
          >
            <div className="vp-preset-sheet-top">
              <button
                type="button"
                className="vp-preset-back"
                aria-label="Zurück"
                title="Zurück"
                onClick={() => void closePresetEditor()}
              ><ChevronLeft aria-hidden="true" /></button>
              <h1>{presetEditor.mode === 'standard' ? 'Standard' : 'Preset bearbeiten'}</h1>
              <button type="button" className="vp-preset-done" disabled={presetBusy} onClick={() => void closePresetEditor()}>Fertig</button>
            </div>
            {presetEditor.mode !== 'standard' && (
              <>
                <input
                  type="text"
                  className="vp-preset-name-input"
                  aria-label="Name des Presets"
                  placeholder="Name des Presets"
                  maxLength={32}
                  autoComplete="off"
                  value={presetDraftName}
                  onChange={event => { setPresetDraftName(event.target.value); setPresetError(''); }}
                  onBlur={() => { if (presetEditor.mode === 'edit') void savePresetRename(); }}
                  onKeyDown={event => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      if (presetEditor.mode === 'edit') void savePresetRename();
                    }
                  }}
                />
                <label className="vp-preset-class-field">
                  <span>Klasse</span>
                  <select
                    value={presetDraftClass}
                    disabled={presetBusy}
                    onChange={event => void changeDraftClass(event.target.value)}
                  >
                    {presetDraftClass && !editorClassOptions.includes(presetDraftClass) && (
                      <option value={presetDraftClass}>Klasse {presetDraftClass}</option>
                    )}
                    {editorClassOptions.map(name => (
                      <option key={name} value={name}>Klasse {name}</option>
                    ))}
                  </select>
                </label>
              </>
            )}
            {presetError && <p className="vp-preset-dialog-error" role="alert">{presetError}</p>}
            <p className="vp-preset-color-hint">
              {presetEditor.mode === 'standard'
                ? 'Farben gelten nur für das Standard-Preset. Ohne eigene Farbe wird das Fach nicht hervorgehoben.'
                : 'Farben gelten nur für dieses Preset. Ohne eigene Farbe wird das Fach nicht hervorgehoben.'}
            </p>
            <div className="vp-preset-chips">
              {editorSubjectOptions.map(option => {
                const [courseName, teacherName] = subjectLabelParts(option.label);
                const on = presetDraftSubjects.includes(option.label);
                const customColor = presetDraftColors[option.key];
                return (
                  <div
                    key={option.key}
                    className={`vp-preset-chip-wrap${on ? ' is-on' : ''}`}
                  >
                    <button
                      type="button"
                      className={`vp-preset-chip${on ? ' is-on' : ''}`}
                      aria-pressed={on}
                      onClick={() => toggleDraftSubject(option.label)}
                    >
                      <b>{courseName}</b>
                      {teacherName && <small>{teacherName}</small>}
                    </button>
                    {on && (
                      <ColorPicker
                        className="vp-preset-chip-color"
                        value={customColor || accentColor || '#d94f7a'}
                        onChange={color => changeDraftSubjectColor(option.key, color)}
                        label={`Farbe für ${courseName} im Plan`}
                        title={`Farbe für ${courseName} im Plan`}
                      />
                    )}
                    {on && customColor && (
                      <button
                        type="button"
                        className="vp-preset-chip-reset"
                        onClick={() => changeDraftSubjectColor(option.key, '')}
                        aria-label={`Farbe für ${courseName} auf Akzentfarbe zurücksetzen`}
                        title="Akzentfarbe (Standard)"
                      ><RotateCcw aria-hidden="true" /></button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function TeacherView({
  data,
  pickerTeacher = null,
  date,
  blockMode,
  showLessonTimes,
  onWeek,
  onQuery,
  onSelectTarget,
}: {
  data: TeacherPayload;
  pickerTeacher?: string | null;
  date: Date;
  blockMode: boolean;
  showLessonTimes: boolean;
  onWeek: (offset: number) => void;
  onQuery: (values: Record<string, string | null>) => void;
  onSelectTarget: (target: VpEntityTarget) => void;
}) {
  const [desktopView, setDesktopView] = useState<'week' | 'day'>('week');
  const pickerTeachers = [...new Set([
    ...data.availableTeachers.map(name => name.trim()).filter(name => name && !['lehrkräfte', 'lehrkraft'].includes(name.toLocaleLowerCase('de'))),
    ...collectPlanTeachers(data.weekPlans, data.nextWeekPlans),
  ])].sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
  return (
    <div className="vp-page-content">
      <section className="vp-vp-toolbar vp-plan-toolbar-card">
        <div className="vp-plan-toolbar-row vp-vp-week">
          <WeekControls date={date} onChange={onWeek} />
        </div>
        <div className="vp-plan-toolbar-controls">
          <VpEntitySelect
            kind="teacher"
            current={pickerTeacher ?? data.teacher ?? pickerTeachers[0] ?? null}
            options={pickerTeachers}
            onSelect={value => onSelectTarget({ kind: 'teacher', value })}
          />
          <div className="vp-view-toggle" role="group" aria-label="Ansicht">
            <button type="button" className={desktopView === 'day' ? 'is-active' : ''} aria-pressed={desktopView === 'day'} onClick={() => setDesktopView('day')}>Tag</button>
            <button type="button" className={desktopView === 'week' ? 'is-active' : ''} aria-pressed={desktopView === 'week'} onClick={() => setDesktopView('week')}>Woche</button>
          </div>
        </div>
      </section>
      {data.errorMessage && <p className="vp-error" role="alert">{data.errorMessage}</p>}
      {data.teacher
        ? <ScheduleTable plans={data.weekPlans} selected={data.teacher} mode="teacher" blockMode={blockMode} showTimes={showLessonTimes} teacherLessons={data.teacherLessons} desktopView={desktopView} onWeek={onWeek} defaultDay={data.defaultDay} schoolDayEnd={data.schoolDayEnd} />
        : !data.errorMessage && pickerTeachers.length === 0 && <p className="vp-empty">Für diese Woche liegen keine Plandaten vor.</p>}
    </div>
  );
}

function RoomsView({
  data,
  pickerRoom = null,
  date,
  blockMode,
  showLessonTimes,
  schedule,
  onWeek,
  onQuery,
  onRetry,
  onSelectTarget,
  onOpenRoomPlan,
  refreshing,
}: {
  data: RoomsPayload;
  pickerRoom?: string | null;
  date: Date;
  blockMode: boolean;
  showLessonTimes: boolean;
  schedule: boolean;
  onWeek: (offset: number) => void;
  onQuery: (values: Record<string, string | null>) => void;
  onRetry: () => void;
  onSelectTarget: (target: VpEntityTarget) => void;
  onOpenRoomPlan: (room: string, dateValue: string) => void;
  refreshing: boolean;
}) {
  const rooms = useMemo(() => data.availableRooms ?? allRooms(
    data.weekPlans,
    data.nextWeekPlans,
    ...(data.officialWeeklyPlans ?? []),
    data.subjectCatalogPlans,
  ), [data]);
  const [desktopView, setDesktopView] = useState<'week' | 'day'>('week');
  const [freeDate, setFreeDate] = useState(data.date);
  const [hour, setHour] = useState(data.hour ?? 1);
  useEffect(() => { setFreeDate(data.date); setHour(data.hour ?? 1); }, [data.date, data.hour]);
  const applyFreeRoomSelection = (nextDate: string, nextHour: number) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) return;
    onQuery({ frei: '1', datum: nextDate, stunde: String(nextHour) });
  };
  const selectionMatchesData = data.date === freeDate && (data.hour ?? 1) === hour;
  const loadingFreeRooms = Boolean(data.loading) || refreshing;
  const showFreeRoomLoading = loadingFreeRooms || !selectionMatchesData;
  const freeDateLabel = /^\d{4}-\d{2}-\d{2}$/.test(freeDate)
    ? format(new Date(`${freeDate}T12:00:00`), 'EEEE, d. MMMM yyyy', { locale: de })
    : '';
  const freeRoomDetails = useMemo<FreeRoomDetail[]>(() => {
    const source: FreeRoomDetail[] = Array.isArray(data.freeRoomDetails) && data.freeRoomDetails.length
      ? data.freeRoomDetails
      : (data.freeRooms ?? []).map(room => ({
        room,
        category: 'unknown' as const,
        baseCategory: 'unknown' as const,
        consecutive: 1,
        nextLesson: false,
      }));
    return [...source].sort((a, b) => {
      const categoryOrder = FREE_ROOM_CATEGORIES.indexOf(a.category) - FREE_ROOM_CATEGORIES.indexOf(b.category);
      return categoryOrder || b.consecutive - a.consecutive || a.room - b.room;
    });
  }, [data.freeRoomDetails, data.freeRooms]);
  const groupedFreeRooms = useMemo(() => FREE_ROOM_CATEGORIES.flatMap(category => {
    const entries = freeRoomDetails.filter(detail => detail.category === category);
    return entries.length ? [{ category, entries }] : [];
  }), [freeRoomDetails]);
  return (
    <div className="vp-page-content">
      {schedule ? (
        <>
          <section className="vp-vp-toolbar vp-plan-toolbar-card">
            <div className="vp-plan-toolbar-row vp-vp-week">
              <WeekControls date={date} onChange={onWeek}>
              <button type="button" className="vp-today-button is-current-week vp-free-rooms-link" onClick={() => onQuery({ frei: '1', datum: null, stunde: null })}>Freie Räume</button>
              </WeekControls>
              {data.missingWeekData && <small>Nicht alle Plandaten sind verfügbar.</small>}
            </div>
            <div className="vp-plan-toolbar-controls">
              <VpEntitySelect
                kind="room"
                current={pickerRoom ?? data.room ?? rooms[0] ?? null}
                options={rooms}
                onSelect={value => onSelectTarget({ kind: 'room', value })}
              />
              <div className="vp-view-toggle" role="group" aria-label="Ansicht">
                <button type="button" className={desktopView === 'day' ? 'is-active' : ''} aria-pressed={desktopView === 'day'} onClick={() => setDesktopView('day')}>Tag</button>
                <button type="button" className={desktopView === 'week' ? 'is-active' : ''} aria-pressed={desktopView === 'week'} onClick={() => setDesktopView('week')}>Woche</button>
              </div>
              <div className="vp-room-mode-toggle" role="group" aria-label="Raumansicht">
                <button type="button" className="is-active" onClick={() => onQuery({ frei: null, datum: null, stunde: null })}>Raumplan</button>
                <button type="button" onClick={() => onQuery({ frei: '1', datum: null, stunde: null })}>Freie Räume</button>
              </div>
            </div>
          </section>
          {data.errorMessage && <p className="vp-error" role="alert">{data.errorMessage}</p>}
          {data.room
            ? <ScheduleTable plans={data.weekPlans ?? {}} selected={data.room} mode="room" blockMode={blockMode} showTimes={showLessonTimes} desktopView={desktopView} onWeek={onWeek} defaultDay={data.defaultDay} schoolDayEnd={data.schoolDayEnd} />
            : !data.errorMessage && rooms.length === 0 && <p className="vp-empty">Für diese Woche liegen keine Plandaten vor.</p>}
        </>
      ) : (
        <>
          <section className="vp-card vp-plan-toolbar-card vp-free-room-hero">
            <div className="vp-free-room-head">
              <p className="vp-eyebrow">Raumplan</p>
              <h2>Freie Räume</h2>
              <div className="vp-room-mode-toggle" role="group" aria-label="Raumansicht">
                <button type="button" onClick={() => onQuery({ frei: null, datum: null, stunde: null })}>Raumplan</button>
                <button type="button" className="is-active" onClick={() => onQuery({ frei: '1', datum: null, stunde: null })}>Freie Räume</button>
              </div>
            </div>
            <div className="vp-free-room-form">
              <label>
                <span className="vp-free-room-label"><CalendarDays aria-hidden="true" />Datum</span>
                <input type="date" value={freeDate} onChange={event => {
                  const nextDate = event.target.value;
                  setFreeDate(nextDate);
                  applyFreeRoomSelection(nextDate, hour);
                }} />
              </label>
              <label>
                <span className="vp-free-room-label"><Clock aria-hidden="true" />Stunde</span>
                <select value={hour} onChange={event => {
                  const nextHour = Number(event.target.value);
                  setHour(nextHour);
                  applyFreeRoomSelection(freeDate, nextHour);
                }}>{Array.from({ length: 8 }, (_, i) => <option value={i + 1} key={i}>{i + 1}. Stunde</option>)}</select>
              </label>
            </div>
            <div className="vp-free-room-actions">
              <button type="button" className="vp-free-room-refresh" onClick={onRetry} disabled={loadingFreeRooms}>
                <RefreshCw aria-hidden="true" />
                {loadingFreeRooms ? 'Lädt …' : 'Aktualisieren'}
              </button>
              <button type="button" className="vp-secondary-button vp-free-room-back" onClick={() => onQuery({ frei: null, datum: null, stunde: null })}>
                <CalendarDays aria-hidden="true" />
                Zum Raumplan
              </button>
            </div>
          </section>
          {showFreeRoomLoading ? (
            <section className="vp-card vp-free-room-results is-loading" aria-label="Freie Räume" aria-busy={loadingFreeRooms}>
              <div className="vp-free-room-results-head">
                <div>
                  <p className="vp-eyebrow">{freeDateLabel || 'Ergebnis'}</p>
                  <h2>Freie Räume · {hour}. Stunde</h2>
                </div>
              </div>
              <div className="vp-room-grid" aria-hidden="true">
                {[0, 1, 2, 3, 4, 5].map(index => <span className="vp-room-card vp-room-skeleton" key={index} />)}
              </div>
              <span className="vp-free-room-loading-text">{loadingFreeRooms ? 'Freie Räume werden geladen …' : 'Bitte aktualisieren.'}</span>
            </section>
          ) : data.errorMessage ? (
            <section className="vp-room-error vp-free-room-error" role="alert">
              <span className="vp-free-room-error-icon" aria-hidden="true"><DoorOpen /></span>
              <div>
                <strong>Freie Räume konnten nicht geladen werden</strong>
                <p>{data.errorMessage}</p>
              </div>
              <button type="button" onClick={onRetry}>Erneut versuchen</button>
            </section>
          ) : (
            <section className="vp-card vp-free-room-results">
              <div className="vp-free-room-results-head">
                <div>
                  <p className="vp-eyebrow">{freeDateLabel}</p>
                  <h2>Freie Räume · {hour}. Stunde</h2>
                </div>
                <span className="vp-free-room-count">{freeRoomDetails.length} frei</span>
              </div>
              {freeRoomDetails.length ? (
                <div className="vp-free-room-groups">
                  {groupedFreeRooms.map(group => (
                    <section
                      className={`vp-free-room-group room-tone--${group.category}`}
                      key={group.category}
                      aria-label={`Kategorie ${FREE_ROOM_CATEGORY_LABELS[group.category]}`}
                    >
                      <header className="vp-free-room-group-head">
                        <span className="vp-free-room-group-title">
                          <i aria-hidden="true" />
                          {FREE_ROOM_CATEGORY_LABELS[group.category]}
                        </span>
                        <span className="vp-free-room-group-count">{group.entries.length}</span>
                      </header>
                      <div className="vp-room-grid">
                        {group.entries.map(room => (
                          <button
                            type="button"
                            className={`vp-room-card room-tone--${room.category}${room.nextLesson ? ' is-next-lesson' : ''}`}
                            key={room.room}
                            onClick={() => onOpenRoomPlan(String(room.room), freeDate)}
                            aria-label={`Raum ${room.room}, ${FREE_ROOM_CATEGORY_LABELS[room.category]}${room.nextLesson ? ', in der Folgestunde Unterricht' : ''}. Raumplan öffnen`}
                            title={`Raum ${room.room} im Raumplan öffnen`}
                          >
                            <span className="vp-room-card-top">
                              <small>{FREE_ROOM_CATEGORY_LABELS[room.category]}</small>
                              {room.nextLesson && <span className="vp-room-next-badge">Folgestunde</span>}
                            </span>
                            <strong>{room.room}</strong>
                            <small className="vp-room-card-free">{room.consecutive === 1 ? '1 Stunde frei' : `${room.consecutive} Stunden frei`}</small>
                          </button>
                        ))}
                      </div>
                    </section>
                  ))}
                </div>
              ) : (
                <div className="vp-free-room-empty">
                  <span className="vp-free-room-empty-icon" aria-hidden="true"><DoorOpen /></span>
                  <strong>Keine freien Räume</strong>
                  <p>In dieser Stunde wurde kein freier Raum gefunden.</p>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}

function SubscriptionsView({
  data,
  showCalendar,
  csrfToken,
  onSave,
  onTest,
}: {
  data: SubscriptionPayload;
  showCalendar: boolean;
  csrfToken: string;
  onSave: (body: URLSearchParams) => Promise<void>;
  onTest: () => Promise<void>;
}) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [copiedTopic, setCopiedTopic] = useState(false);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({ stunden: true, faecher: false, kalender: false, ntfy: false });
  const [mobileSheet, setMobileSheet] = useState<'subjects' | 'ntfy' | null>(null);
  const [copiedField, setCopiedField] = useState('');
  const [mobileLessonEnabled, setMobileLessonEnabled] = useState(data.settings.lesson_notifications_enabled);
  const [mobileCalendarEnabled, setMobileCalendarEnabled] = useState(data.settings.calendar_notifications_enabled);
  const [mobileCalendarTypes, setMobileCalendarTypes] = useState<string[]>(() => [...data.settings.calendar_notification_types]);
  const [mobileSubjectSelections, setMobileSubjectSelections] = useState<Record<string, string[]>>(() => Object.fromEntries(data.classOptions.map(name => [name, [...(data.selectedSubjectsByClass[name] ?? [])]])));
  const [mobileTeacherSelections, setMobileTeacherSelections] = useState<string[]>(() => [...data.selectedTeachers]);
  const mobileFormRef = useRef<HTMLFormElement>(null);
  const mobileSaveTimer = useRef<number | null>(null);
  const [selectedClassesForPanel, setSelectedClassesForPanel] = useState(data.selectedClasses);
  const [activeNotifyTarget, setActiveNotifyTarget] = useState(data.selectedClasses[0] ?? '__teachers__');
  const toggleSection = (key: string) => setOpenSections(prev => ({ ...prev, [key]: !prev[key] }));
  useEffect(() => {
    setSelectedClassesForPanel(data.selectedClasses);
    setActiveNotifyTarget(current => data.selectedClasses.includes(current) || current === '__teachers__' ? current : data.selectedClasses[0] ?? '__teachers__');
  }, [data.selectedClasses]);
  useEffect(() => {
    setMobileLessonEnabled(data.settings.lesson_notifications_enabled);
    setMobileCalendarEnabled(data.settings.calendar_notifications_enabled);
    setMobileCalendarTypes([...data.settings.calendar_notification_types]);
    setMobileSubjectSelections(Object.fromEntries(data.classOptions.map(name => [name, [...(data.selectedSubjectsByClass[name] ?? [])]])));
    setMobileTeacherSelections([...data.selectedTeachers]);
  }, [data.settings, data.classOptions, data.selectedSubjectsByClass, data.selectedTeachers]);
  useEffect(() => () => {
    if (mobileSaveTimer.current !== null) window.clearTimeout(mobileSaveTimer.current);
  }, []);
  const scheduleMobileSave = () => {
    if (mobileSaveTimer.current !== null) window.clearTimeout(mobileSaveTimer.current);
    mobileSaveTimer.current = window.setTimeout(() => {
      mobileSaveTimer.current = null;
      mobileFormRef.current?.requestSubmit();
    }, 500);
  };
  const copyField = async (label: string, value: string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('keine Zwischenablage');
      await navigator.clipboard.writeText(value);
      setCopiedField(label);
      window.setTimeout(() => setCopiedField(current => current === label ? '' : current), 1800);
    } catch {
      setMessage('Konnte nicht kopiert werden.');
    }
  };

  const toggleNotifyClass = (name: string, checked: boolean) => {
    const next = checked
      ? [...selectedClassesForPanel.filter(item => item !== name), name]
      : selectedClassesForPanel.filter(item => item !== name);
    setSelectedClassesForPanel(next);
    if (!checked && activeNotifyTarget === name) setActiveNotifyTarget(next[0] ?? '__teachers__');
    if (checked && activeNotifyTarget === '__teachers__' && !data.selectedClasses.includes(name)) setActiveNotifyTarget(name);
  };

  const submit = async (event: FormEvent<HTMLFormElement>, silent = false) => {
    event.preventDefault();
    setBusy(true);
    if (!silent) setMessage('');
    try {
      const body = formBody(event.currentTarget);
      body.set('csrf_token', csrfToken);
      await onSave(body);
      if (!silent) setMessage('Deine Auswahl wurde gespeichert.');
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : 'Einstellungen konnten nicht gespeichert werden.');
    } finally {
      setBusy(false);
    }
  };
  const messageIsSuccess = message.includes('gespeichert') || message.includes('gesendet');
  const renderMessage = (extraClass = '') => message ? (
    <p className={`vp-feedback ${messageIsSuccess ? 'is-success' : 'is-error'}${extraClass ? ` ${extraClass}` : ''}`} role="status">
      <span className="vp-feedback-icon" aria-hidden="true">{messageIsSuccess ? <Check /> : <X />}</span>
      <span>{message}</span>
    </p>
  ) : null;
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
    <div className="vp-page-content vp-msg-page">
      {renderMessage()}
      {data.error && <p className="vp-error" role="alert">{data.error}</p>}
      <form className="vp-settings-form vp-desk-form" onSubmit={event => void submit(event)}>
        <input type="hidden" name="csrf_token" value={csrfToken} />
        <div className="vp-settings-top">
          <section className={`vp-card vp-settings-card ${openSections.stunden ? 'is-open' : ''}`}>
            <button type="button" className="vp-card-heading vp-collapse-trigger" onClick={() => toggleSection('stunden')} aria-expanded={openSections.stunden}>
              <div><p className="vp-eyebrow">Stunden</p><strong>Benachrichtigungen</strong></div>
              <svg className="vp-collapse-chevron" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>
            </button>
            <div className="vp-collapse-body">
            <label className="vp-checkbox-row"><input type="checkbox" name="lesson_notifications_enabled" defaultChecked={data.settings.lesson_notifications_enabled} /><span>Stundenbenachrichtigungen aktiv</span></label>
            <div className="vp-time-grid">
              {data.settings.lesson_notification_times.map((time, index) => (
                <label className="vp-time-entry" key={`${index}-${time}`}><span>{index === 0 ? 'Tagesübersicht' : `Nächste Stunde ${index}`}</span>
                  <input type="time" name="lesson_notification_time" defaultValue={time} required step="60" />
                  {index === 0
                    ? <span className="vp-checkbox-row vp-highlight-row vp-day-before"><input type="checkbox" name="daily_summary_day_before" defaultChecked={data.settings.daily_summary_day_before} /><span>Am Vortag erinnern</span></span>
                    : null}
                </label>
              ))}
            </div>
            </div>
          </section>
          {showCalendar && !data.user?.vpOnly && (
            <section className={`vp-card vp-settings-card ${openSections.kalender ? 'is-open' : ''}`}>
              <button type="button" className="vp-card-heading vp-collapse-trigger" onClick={() => toggleSection('kalender')} aria-expanded={openSections.kalender}>
                <div><p className="vp-eyebrow">Kalender</p><strong>Erinnerungen</strong></div>
                <svg className="vp-collapse-chevron" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>
              </button>
              <div className="vp-collapse-body">
              <label className="vp-checkbox-row"><input type="checkbox" name="calendar_notifications_enabled" defaultChecked={data.settings.calendar_notifications_enabled} /><span>Kalender-Benachrichtigungen aktiv</span></label>
              {data.eventTypeOptions.map(option => (
                <div className="vp-event-setting" key={option.id}>
                  <label className="vp-checkbox-row"><input type="checkbox" name="calendar_event_type" value={option.id} defaultChecked={data.settings.calendar_notification_types.includes(option.id)} /><span>{option.label}</span></label>
                  <label>Uhrzeit<input type="time" name={`calendar_notification_time__${encodeURIComponent(option.id)}`} defaultValue={data.settings.calendar_notification_times?.[option.id] ?? data.settings.calendar_notification_time} required step="60" /></label>
                  <label>Tage vorher<input type="number" min="0" max="30" name={`calendar_notification_days_before__${encodeURIComponent(option.id)}`} defaultValue={data.settings.calendar_notification_days_before_by_type?.[option.id] ?? data.settings.calendar_notification_days_before} required /></label>
                </div>
              ))}
              </div>
            </section>
          )}
        </div>
        <section className={`vp-card vp-settings-card vp-notify-card ${openSections.faecher ? 'is-open' : ''}`}>
          <button type="button" className="vp-card-heading vp-collapse-trigger" onClick={() => toggleSection('faecher')} aria-expanded={openSections.faecher}>
            <div><p className="vp-eyebrow">Fächer</p><strong>Je Klasse</strong></div>
            <svg className="vp-collapse-chevron" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>
          </button>
          <div className="vp-collapse-body vp-notify-body">
            <p className="vp-muted">Wähle die Klassen und Fächer aus, für die du Mitteilungen erhalten möchtest.</p>
            <div className="vp-notify-layout">
              <div className="vp-notify-classes">
                <div className="vp-class-picker-head"><strong>Klassen auswählen</strong><span>{selectedClassesForPanel.length ? `${selectedClassesForPanel.length} ausgewählt` : 'Noch keine Klasse ausgewählt'}</span></div>
                <div className="vp-choice-grid vp-class-choice-grid">
                  {data.classOptions.map(name => {
                    const selectedClass = selectedClassesForPanel.includes(name);
                    return (
                      <label className={`vp-choice vp-class-choice${selectedClass ? ' is-selected' : ''}`} key={name} title={selectedClass ? `${name} ausgewählt` : `${name} für Mitteilungen auswählen`}>
                        <input type="checkbox" name="class_name" value={name} checked={selectedClass} onChange={event => toggleNotifyClass(name, event.target.checked)} />
                        <span>{name}</span>
                        <i aria-hidden="true">{selectedClass ? '✓' : '+'}</i>
                      </label>
                    );
                  })}
                </div>
              </div>
              <div className="vp-notify-subjects">
                <div className="vp-subject-picker">
                  <div className="vp-subject-picker-heading"><div><strong>Benachrichtigungen anpassen</strong><span>Wähle eine Klasse und markiere die gewünschten Fächer.</span></div></div>
                  <div className="vp-subject-targets" role="group" aria-label="Fächer-Einstellungen auswählen">
                    {selectedClassesForPanel.map(name => <button key={name} type="button" className={`vp-subject-target${activeNotifyTarget === name ? ' is-active' : ''}`} aria-pressed={activeNotifyTarget === name} onClick={() => setActiveNotifyTarget(name)}>{name}<span>{activeNotifyTarget === name ? 'Aktiv' : 'Fächer'}</span></button>)}
                    <button type="button" className={`vp-subject-target vp-teacher-target${activeNotifyTarget === '__teachers__' ? ' is-active' : ''}`} aria-pressed={activeNotifyTarget === '__teachers__'} onClick={() => setActiveNotifyTarget('__teachers__')}>Lehrer<span>Stundenplan</span></button>
                  </div>
                </div>
                {data.classOptions.filter(name => selectedClassesForPanel.includes(name)).map(name => (
                  <fieldset className="vp-option-group vp-notification-options" key={name} hidden={activeNotifyTarget !== name}>
                    <legend>{name} · Fächer</legend>
                    {data.subjectOptionsByClass[name]?.length ? data.subjectOptionsByClass[name].map(option => (
                      <label className="vp-checkbox-row" key={option.key}>
                        <input type="checkbox" name={`subject__${encodeURIComponent(name)}`} value={option.key} defaultChecked={data.selectedSubjectsByClass[name]?.includes(option.key)} />
                        <span>{option.label}</span>
                      </label>
                    )) : <p className="vp-muted">Für diese Klasse sind keine Fächer verfügbar.</p>}
                  </fieldset>
                ))}
                <fieldset className="vp-option-group vp-notification-options" hidden={activeNotifyTarget !== '__teachers__'}>
                  <legend>Lehrer · Stundenplan</legend>
                  {data.teacherOptions.map(name => <label className="vp-checkbox-row" key={name}><input type="checkbox" name="teacher_name" value={name} defaultChecked={data.selectedTeachers.includes(name)} /><span>{name}</span></label>)}
                </fieldset>
              </div>
            </div>
          </div>
        </section>
        <section className={`vp-card vp-settings-card ${openSections.ntfy ? 'is-open' : ''}`}>
          <button type="button" className="vp-card-heading vp-collapse-trigger" onClick={() => toggleSection('ntfy')} aria-expanded={openSections.ntfy}>
            <div><p className="vp-eyebrow">ntfy</p><strong>App verbinden</strong></div>
            <svg className="vp-collapse-chevron" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>
          </button>
          <div className="vp-collapse-body">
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
          </div>
        </section>
        <div className="vp-save-row"><button type="submit" disabled={busy}>{busy ? 'Wird gespeichert …' : 'Änderungen speichern'}</button></div>
      </form>

      <form ref={mobileFormRef} className="vp-mobile-msg" onSubmit={event => void submit(event, true)} onChange={scheduleMobileSave}>
        <input type="hidden" name="csrf_token" value={csrfToken} />
        {selectedClassesForPanel.map(name => <input key={`mclass-${name}`} type="hidden" name="class_name" value={name} />)}
        {selectedClassesForPanel.flatMap(name => (mobileSubjectSelections[name] ?? []).map(key => (
          <input key={`msubject-${name}-${key}`} type="hidden" name={`subject__${encodeURIComponent(name)}`} value={key} />
        )))}
        {mobileTeacherSelections.map(name => <input key={`mteacher-${name}`} type="hidden" name="teacher_name" value={name} />)}
        <h2 className="vmsg-heading">Stunden</h2>
        <div className="vmsg-group">
          <label className="vmsg-row">
            Stundenbenachrichtigungen
            <input type="checkbox" className="vmsg-sw" name="lesson_notifications_enabled" checked={mobileLessonEnabled} onChange={event => setMobileLessonEnabled(event.target.checked)} />
          </label>
          <div className={`vmsg-details${mobileLessonEnabled ? '' : ' is-hidden'}`}>
            <label className="vmsg-row">
              Tagesübersicht
              <input type="time" className="vmsg-field" name="lesson_notification_time" defaultValue={data.settings.lesson_notification_times[0]} required step="60" />
            </label>
            <label className="vmsg-row">
              Am Vortag senden
              <input type="checkbox" className="vmsg-sw" name="daily_summary_day_before" defaultChecked={data.settings.daily_summary_day_before} />
            </label>
            <div className="vmsg-block">
              Nächste Stunde
              <div className="vmsg-times">
                {data.settings.lesson_notification_times.slice(1).map((time, index) => (
                  <input key={`${index}-${time}`} type="time" className="vmsg-field" name="lesson_notification_time" defaultValue={time} required step="60" aria-label={`Nächste Stunde ${index + 1}`} />
                ))}
              </div>
            </div>
          </div>
        </div>

        {showCalendar && !data.user?.vpOnly && (
          <>
            <h2 className="vmsg-heading">Kalender</h2>
            <div className="vmsg-group">
              <label className="vmsg-row">
                Erinnerungen
                <input type="checkbox" className="vmsg-sw" name="calendar_notifications_enabled" checked={mobileCalendarEnabled} onChange={event => setMobileCalendarEnabled(event.target.checked)} />
              </label>
              <div className={`vmsg-details${mobileCalendarEnabled ? '' : ' is-hidden'}`}>
                {data.eventTypeOptions.map(option => {
                  const typeOn = mobileCalendarTypes.includes(option.id);
                  return (
                    <div className="vmsg-cat" key={option.id}>
                      <label className="vmsg-row">
                        {option.label}
                        <input
                          type="checkbox"
                          className="vmsg-sw"
                          name="calendar_event_type"
                          value={option.id}
                          checked={typeOn}
                          onChange={event => setMobileCalendarTypes(current => event.target.checked ? [...current.filter(id => id !== option.id), option.id] : current.filter(id => id !== option.id))}
                        />
                      </label>
                      <div className={`vmsg-when${typeOn ? '' : ' is-hidden'}`}>
                        <input
                          type="number"
                          className="vmsg-field"
                          min="0"
                          max="30"
                          name={`calendar_notification_days_before__${encodeURIComponent(option.id)}`}
                          defaultValue={data.settings.calendar_notification_days_before_by_type?.[option.id] ?? data.settings.calendar_notification_days_before}
                          required
                          aria-label={`Tage vorher für ${option.label}`}
                        />
                        <span>Tage vorher um</span>
                        <input
                          type="time"
                          className="vmsg-field"
                          name={`calendar_notification_time__${encodeURIComponent(option.id)}`}
                          defaultValue={data.settings.calendar_notification_times?.[option.id] ?? data.settings.calendar_notification_time}
                          required
                          step="60"
                          aria-label={`Uhrzeit für ${option.label}`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}

        <h2 className="vmsg-heading">Einrichtung</h2>
        <div className="vmsg-group">
          <button type="button" className="vmsg-row vmsg-chev" onClick={() => setMobileSheet('subjects')}>Klassen und Fächer</button>
          <button type="button" className="vmsg-row vmsg-chev" onClick={() => setMobileSheet('ntfy')}>ntfy-App verbinden</button>
        </div>

        {mobileSheet === 'subjects' && (
          <section className="vmsg-sheet" role="dialog" aria-modal="true" aria-label="Klassen und Fächer">
            <div className="vmsg-sheet-top">
              <h1>Klassen und Fächer</h1>
              <button type="button" onClick={() => setMobileSheet(null)}>Fertig</button>
            </div>
            <h2 className="vmsg-heading">Abonnieren (mehrere möglich)</h2>
            <div className="vmsg-classes">
              {data.classOptions.map(name => {
                const selectedClass = selectedClassesForPanel.includes(name);
                return (
                  <label key={name} className={`vmsg-class${selectedClass ? ' is-on' : ''}`}>
                    <input
                      type="checkbox"
                      checked={selectedClass}
                      onChange={event => toggleNotifyClass(name, event.target.checked)}
                    />
                    <span>{name}</span>
                  </label>
                );
              })}
              <label className={`vmsg-class${activeNotifyTarget === '__teachers__' ? ' is-on' : ''}`} onClick={() => setActiveNotifyTarget('__teachers__')}>
                <span>Lehrer</span>
              </label>
            </div>
            <div className="vmsg-tabs">
              {selectedClassesForPanel.map(name => (
                <button key={name} type="button" className={activeNotifyTarget === name ? 'is-on' : ''} onClick={() => setActiveNotifyTarget(name)}>
                  {name} ({(mobileSubjectSelections[name] ?? []).length})
                </button>
              ))}
              <button type="button" className={activeNotifyTarget === '__teachers__' ? 'is-on' : ''} onClick={() => setActiveNotifyTarget('__teachers__')}>Lehrer</button>
            </div>
            <h2 className="vmsg-heading">
              {activeNotifyTarget === '__teachers__' ? 'Welche Lehrkräfte?' : `Fächer für ${activeNotifyTarget}`}
            </h2>
            {activeNotifyTarget === '__teachers__' ? (
              <div className="vmsg-chips">
                {data.teacherOptions.map(name => (
                  <label key={name} className="vmsg-chip">
                    <input
                      type="checkbox"
                      checked={mobileTeacherSelections.includes(name)}
                      onChange={event => setMobileTeacherSelections(current => event.target.checked ? [...current.filter(item => item !== name), name] : current.filter(item => item !== name))}
                    />
                    <span><b>{name}</b><small>Lehrkraft</small></span>
                  </label>
                ))}
              </div>
            ) : (
              <div className="vmsg-chips">
                {(data.subjectOptionsByClass[activeNotifyTarget] ?? []).map(option => (
                  <label key={option.key} className="vmsg-chip">
                    <input
                      type="checkbox"
                      checked={(mobileSubjectSelections[activeNotifyTarget] ?? []).includes(option.key)}
                      onChange={event => setMobileSubjectSelections(current => ({
                        ...current,
                        [activeNotifyTarget]: event.target.checked
                          ? [...(current[activeNotifyTarget] ?? []).filter(key => key !== option.key), option.key]
                          : (current[activeNotifyTarget] ?? []).filter(key => key !== option.key),
                      }))}
                    />
                    <span><b>{option.label}</b><small>Fach</small></span>
                  </label>
                ))}
              </div>
            )}
          </section>
        )}

        {mobileSheet === 'ntfy' && (
          <section className="vmsg-sheet" role="dialog" aria-modal="true" aria-label="ntfy verbinden">
            <div className="vmsg-sheet-top">
              <h1>ntfy verbinden</h1>
              <button type="button" onClick={() => setMobileSheet(null)}>Fertig</button>
            </div>
            <div className="vmsg-group">
              {([
                ['Topic', data.ntfy.topic],
                ['Server', data.ntfy.publicUrl],
                ['Benutzer', data.ntfy.username],
                ['Passwort', data.ntfy.password],
              ] as const).map(([label, value]) => (
                <div className="vmsg-row vmsg-cred" key={label}>
                  <div><small>{label}</small><span>{value}</span></div>
                  <button type="button" onClick={() => void copyField(label, value)}>
                    {copiedField === label ? 'Kopiert' : 'Kopieren'}
                  </button>
                </div>
              ))}
            </div>
            {renderMessage('vmsg-feedback')}
            <a className="vmsg-big" href={`${data.ntfy.publicUrl.replace(/\/+$/, '')}/${encodeURIComponent(data.ntfy.topic)}`} target="_blank" rel="noreferrer">In ntfy abonnieren</a>
            <button type="button" className="vmsg-big alt" disabled={busy} onClick={() => void sendTest()}>Testbenachrichtigung senden</button>
          </section>
        )}
      </form>
    </div>
  );
}
