import { createServer, type Server } from 'node:http';
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { collectTeacherLessons, getAvailableTeachers } from './pages/teacher-page.ts';
import { availableRooms } from './pages/room-schedule-page.ts';
import type { TimetablePlan, WeekPlans } from './pages/schedule-utils.ts';
import { appendVary, compressHttpBody, selectHttpEncoding, type HttpEncoding } from './httpCompression.ts';
import { normalizeUsernameRoute } from '../usernameRoute.ts';
import { CALENDAR_SESSION_COOKIE, VP_SESSION_COOKIE, clearCookieFor, sessionTokensFromCookieHeader } from '../sessionCookies.ts';
import {
  ADMIN_MODE_DURATION_MS,
  adminModeCookie,
  adminModeTokenFromCookie,
  adminPasswordMatches,
  clearAdminModeCookie,
  adminPlanPresetCookieName,
  clearAdminPlanPresetCookie,
  createAdminModeToken,
  verifyAdminModeToken,
} from '../adminMode.ts';
import type { SavedPlanFilter } from './types.ts';
import { resolveUserFeatures } from '../userFeatures.ts';
import type { UserFeatureKey, UserFeatureOverrides, UserFeatures } from '../userFeatures.ts';
import {
  buildFreeRoomDetails,
  findClassLessonRoomsInPlan,
  roomCategorySetsFromEnv,
  type FreeRoomDetail,
  type LessonRoomFilter,
} from './roomCategories.ts';

export const SESSION_COOKIE = VP_SESSION_COOKIE;
export const SESSION_MAX_AGE_SECONDS = 14 * 24 * 60 * 60;
const FORM_BODY_LIMIT = 16_384;
const DEFAULT_FREE_ROOM_HOUR_ENDS = ['08:30', '09:15', '10:20', '11:05', '12:35', '13:20', '14:30', '15:15'];
const VP_ASSETS = new Set([
  '/icons/favicon.png',
]);

export interface VPUser {
  id: number;
  username: string;
  class_name: string;
  active: boolean;
  ntfy_topic: string;
  ntfy_username: string;
  ntfy_password: string;
  vp_only: boolean;
  must_change_pin: boolean;
  info_acknowledged?: boolean;
  vp_block_mode?: boolean;
  vp_show_times?: boolean;
  onboarding_done?: boolean;
  features?: UserFeatures;
}

type VPRequest = Request & { vpPathUsername?: string };

export interface VPSession {
  user: VPUser;
  csrf_token: string;
}

export interface CalendarEventTypeOption {
  id: string;
  label: string;
}

export interface SubjectOption {
  key: string;
  label: string;
}

type MaybePromise<T> = T | Promise<T>;

export interface NotifySettings {
  lesson_notifications_enabled: boolean;
  lesson_notification_times: readonly string[];
  daily_summary_day_before: boolean;
  calendar_notifications_enabled: boolean;
  calendar_notification_time: string;
  calendar_notification_times?: Readonly<Record<string, string>> | null;
  calendar_notification_days_before: number;
  calendar_notification_days_before_by_type?: Readonly<Record<string, number>> | null;
  calendar_notification_types: readonly string[];
}

export interface LoginLockError extends Error {
  remaining_seconds: number;
}

function serializePlanFilter(filter: SavedPlanFilter) {
  const subjectColors = filter.subject_colors && Object.keys(filter.subject_colors).length ? filter.subject_colors : null;
  return {
    name: filter.name,
    class_name: filter.class_name,
    subject_keys: [...filter.subject_keys],
    ...(subjectColors ? { subject_colors: { ...subjectColors } } : {}),
  };
}

function serializePlanFilters(filters: readonly SavedPlanFilter[]) {
  return filters.map(serializePlanFilter);
}

function normalizePresetSubjectColors(raw: unknown, allowedKeys: ReadonlySet<string>): Record<string, string> | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 128) return null;
  const colors: Record<string, string> = {};
  for (const [key, color] of entries) {
    if (!allowedKeys.has(key) || typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) return null;
    colors[key] = color.toLowerCase();
  }
  return colors;
}

function parsePresetSubjectColorsField(raw: string, allowedKeys: ReadonlySet<string>): Record<string, string> | null | undefined {
  if (raw === '') return undefined;
  try {
    return normalizePresetSubjectColors(JSON.parse(raw), allowedKeys);
  } catch {
    return null;
  }
}

export interface VPStore {
  isAdmin?(username: string): boolean | Promise<boolean>;
  getSession(token: string): VPSession | null | Promise<VPSession | null>;
  getUserFeatures?(username: string): UserFeatureOverrides | Promise<UserFeatureOverrides>;
  ipLockRemainingSeconds(ip: string): number | Promise<number>;
  getLoginIdentity(username: string): Promise<[resolvedUsername: string, requiresPin: boolean]>;
  recordFailedLoginAttempt(username: string, ip: string): void | Promise<void>;
  authenticate(username: string, pin: string, ip: string): Promise<VPUser | null>;
  createSession(userId: number): Promise<[token: string, csrfToken: string]>;
  deleteSession(token: string): void | Promise<void>;
  deleteUserSessions(username: string): void | Promise<void>;
  acknowledgeInfo(username: string): void | Promise<void>;
  changeVpOnlyPin(username: string, pin: string): void | Promise<void>;
  saveVpDisplayPreferences?(username: string, preferences: { vpBlockMode: boolean; vpShowTimes: boolean; onboardingDone?: boolean }): void | Promise<void>;
  setRequiredCalendarPin(username: string, pin: string): void | Promise<void>;
  getCalendarEventTypes(username: string): CalendarEventTypeOption[] | Promise<CalendarEventTypeOption[]>;
  getSelectedClasses(userId: number, defaultClass: string): Promise<[readonly string[], boolean]>;
  getSelectedTeachers(userId: number): Promise<readonly string[]>;
  getSubjectSelections(userId: number, defaultClass: string): Promise<[Record<string, Set<string>>, boolean]>;
  getCalendarCourseIds(username: string): Promise<Set<string>>;
  getCalendarCourseColors?(username: string): Promise<Record<string, string>>;
  loadNotifySettings(userId: number): Promise<[NotifySettings, boolean]>;
  infoAcknowledged(username: string): boolean | Promise<boolean>;
  replaceSubjects(userId: number, subjectsByClass: Record<string, Set<string>>): void | Promise<void>;
  getSavedPlanFilters(userId: number): Promise<SavedPlanFilter[]>;
  savePlanFilter(userId: number, filter: SavedPlanFilter): void | Promise<void>;
  deletePlanFilter(userId: number, name: string): void | Promise<void>;
  getStandardPlanColors?(userId: number, className: string): Promise<Record<string, string>>;
  saveStandardPlanColors?(userId: number, className: string, colors: Record<string, string>): void | Promise<void>;
  replaceCalendarCourseIds(username: string, courseIds: Set<string>): void | Promise<void>;
  saveSubscriptionPreferences(
    userId: number,
    classes: Set<string>,
    subjectsByClass: Record<string, Set<string>>,
    settings: NotifySettings,
    teachers: Set<string>,
  ): void | Promise<void>;
}

export interface VPPlan {
  [key: string]: unknown;
}

export interface VPData {
  refreshSchoolWeeks?(): void | Promise<void>;
  schoolWeek?(week: Date): Date | Promise<Date>;
  adjacentSchoolWeek?(week: Date, direction: -1 | 1): Date | Promise<Date>;
  getWeekPlansForPage(week: Date): MaybePromise<unknown>;
  getWeekVersion(plans: unknown): string;
  getSubjectCatalogPlans(): MaybePromise<unknown>;
  getSubjectCatalogPlansForPage?(): MaybePromise<unknown>;
  getOfficialWeeklyPlansForPage?(week: Date): MaybePromise<readonly unknown[]>;
  getNormalWeekFor?(date: Date): unknown;
  loadPlanPageData?(week: Date): MaybePromise<VPPlanPageData>;
  loadTeacherPageData?(week: Date): MaybePromise<VPTeacherPageData>;
  loadRoomSchedulePageData?(week: Date): MaybePromise<VPRoomSchedulePageData>;
  availableClasses(plans: unknown): readonly string[];
  availableTeachers(plans: unknown): readonly string[];
  subjectOptions(plans: unknown, className: string): readonly SubjectOption[];
  subjectKey(courseId: string): string;
  getRoomPlanForPage(date: Date, options?: { refresh?: boolean }): MaybePromise<unknown>;
  getRoomPlanError?(date: Date): string | null;
  getRoomPlanVersion(plan: unknown, date: Date): string;
  getFreeRooms(plan: unknown, date: Date, hour: number): MaybePromise<unknown>;
  describeRoomPlan?(plan: unknown): string;
  getCachedPlanForWorker?(date: Date): unknown | null;
  getKnownFreeSchoolDates?(): unknown;
  isInstructionalWeek?(date: Date): boolean | null;
}

export interface FreeRoomSelection {
  date: Date;
  hour: number;
}

export function parseFreeRoomHourEnds(value?: string): number[] {
  const entries = value === undefined || value.trim() === ''
    ? DEFAULT_FREE_ROOM_HOUR_ENDS
    : value.split(',').map((entry) => entry.trim());
  if (entries.length !== 8) throw new RangeError('FREE_ROOM_HOUR_ENDS must contain eight HH:MM times.');
  const minutes = entries.map((entry) => {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(entry);
    if (!match) throw new RangeError(`Invalid time in FREE_ROOM_HOUR_ENDS: ${entry}`);
    return Number(match[1]) * 60 + Number(match[2]);
  });
  if (minutes.some((minute, index) => index > 0 && minute <= minutes[index - 1]!)) {
    throw new RangeError('FREE_ROOM_HOUR_ENDS must be in strictly increasing order.');
  }
  return minutes;
}

function zonedDateAndMinute(now: Date, timeZone: string): { date: Date; minuteOfDay: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes): number => {
    const value = parts.find((entry) => entry.type === type)?.value;
    if (!value) throw new RangeError(`Unable to resolve ${type} in timezone ${timeZone}.`);
    return Number(value);
  };
  return {
    date: new Date(part('year'), part('month') - 1, part('day')),
    minuteOfDay: part('hour') * 60 + part('minute'),
  };
}

export function defaultVpTargetDate(
  now: Date,
  data: VPData,
  hourEnds: readonly number[],
  timeZone = 'Europe/Berlin',
): Date {
  const { date, minuteOfDay } = zonedDateAndMinute(now, timeZone);
  const lastLessonEnd = hourEnds[hourEnds.length - 1] ?? 0;
  if (minuteOfDay < lastLessonEnd && isInstructionalDate(date, data)) return date;
  const nextDate = addDays(date, 1);
  for (let offset = 0; offset < 370; offset += 1) {
    if (isInstructionalDate(nextDate, data)) return nextDate;
    nextDate.setDate(nextDate.getDate() + 1);
  }
  return addDays(date, 1);
}

export function defaultFreeRoomSelection(
  now: Date,
  data: VPData,
  hourEnds: readonly number[],
  timeZone = 'Europe/Berlin',
): FreeRoomSelection {
  const { date, minuteOfDay } = zonedDateAndMinute(now, timeZone);
  const hourIndex = hourEnds.findIndex((end) => minuteOfDay < end);
  if (hourIndex >= 0 && isInstructionalDate(date, data)) return { date, hour: hourIndex + 1 };

  const nextDate = new Date(date);
  nextDate.setDate(nextDate.getDate() + 1);
  for (let offset = 0; offset < 370; offset += 1) {
    if (isInstructionalDate(nextDate, data)) return { date: nextDate, hour: 1 };
    nextDate.setDate(nextDate.getDate() + 1);
  }
  throw new RangeError('No instructional day was found in the next 370 days.');
}

function isInstructionalDate(date: Date, data: VPData): boolean {
  if (date.getDay() === 0 || date.getDay() === 6 || data.isInstructionalWeek?.(date) === false) return false;
  const dateKey = formatLocalDate(date);
  const freeDates = data.getKnownFreeSchoolDates?.();
  if (freeDates instanceof Set && freeDates.has(dateKey)) return false;
  if (Array.isArray(freeDates) && freeDates.includes(dateKey)) return false;
  const plan = data.getCachedPlanForWorker?.(date);
  if (!plan || typeof plan !== 'object') return true;
  const record = plan as { unterrichtsfrei?: unknown; freieTage?: unknown };
  if (record.unterrichtsfrei === true) return false;
  return !Array.isArray(record.freieTage) || !record.freieTage.includes(dateKey);
}

export interface VPPlanPageData {
  weekPlans: unknown;
  cataloguePlans?: readonly unknown[];
  normalWeekFor?: (date: Date) => unknown;
}

export interface VPTeacherPageData {
  weekPlans: unknown;
  nextWeekPlans: unknown;
  cataloguePlans?: readonly unknown[];
  normalWeekFor?: (date: Date) => unknown;
}

export interface VPRoomSchedulePageData {
  weekPlans: unknown;
  nextWeekPlans: unknown;
  officialWeeklyPlans?: readonly unknown[];
  subjectCatalogPlans?: readonly unknown[];
  missingWeekData?: boolean;
}

type RenderedHtml = MaybePromise<string>;

export interface PlanPageOptions {
  filters_active: boolean;
  block_mode: boolean;
  logout_csrf_token?: string | null;
  can_change_pin?: boolean;
  force_pin_change?: boolean;
  session_username?: string;
  is_admin?: boolean;
  admin_mode?: boolean;
  admin_mode_expires_at?: number | null;
  error_message?: string;
  pin_modal_error?: string;
  pin_modal_changed?: boolean;
  selected_subject_keys?: readonly string[];
  saved_filters?: readonly SavedPlanFilter[];
  active_filter_name?: string | null;
  show_filter_presets?: boolean;
  data: VPPlanPageData;
}

export interface VPPageRenderers {
  renderLogin(options: {
    error?: string;
    username?: string;
    pin_step?: boolean;
    locked_seconds?: number;
  }): RenderedHtml;
  renderSubscriptions(options: {
    user: VPUser;
    class_options: readonly string[];
    selected_classes: readonly string[];
    subject_options_by_class: Readonly<Record<string, readonly SubjectOption[]>>;
    selected_subjects_by_class: Readonly<Record<string, ReadonlySet<string>>>;
    settings: NotifySettings;
    event_type_options: readonly CalendarEventTypeOption[];
    csrf_token: string;
    ntfy_public_url: string;
    saved?: boolean;
    error?: string;
    test_sent?: boolean;
    teacher_options: readonly string[];
    selected_teachers: readonly string[];
    can_change_pin?: boolean;
    force_pin_change?: boolean;
    session_username?: string;
    is_admin?: boolean;
    admin_mode?: boolean;
    admin_mode_expires_at?: number | null;
  }): RenderedHtml;
  renderRequiredPin(session: VPSession, error?: string): RenderedHtml;
  renderPlanPage(
    week: Date,
    selectedClass: string | null,
    selectedSubjects: readonly string[],
    options: PlanPageOptions,
  ): RenderedHtml;
  renderTeacherPage(
    week: Date,
    teacher: string | null,
    options: {
      block_mode: boolean;
      logout_csrf_token?: string | null;
      can_change_pin?: boolean;
      force_pin_change?: boolean;
      session_username?: string;
      is_admin?: boolean;
      admin_mode?: boolean;
      admin_mode_expires_at?: number | null;
      error_message?: string;
      data: VPTeacherPageData;
    },
  ): RenderedHtml;
  renderRoomsPage(
    date: Date,
    hour: number,
    freeRooms: unknown,
    options: {
      loading?: boolean;
      plan_version: string;
      plan_description?: string;
      logout_csrf_token?: string | null;
      can_change_pin?: boolean;
      force_pin_change?: boolean;
      session_username?: string;
      is_admin?: boolean;
      admin_mode?: boolean;
      admin_mode_expires_at?: number | null;
      error_message?: string;
      free_room_details?: readonly FreeRoomDetail[] | null;
    },
  ): RenderedHtml;
  renderRoomSchedulePage(
    week: Date,
    room: string | null,
    options: {
      block_mode: boolean;
      logout_csrf_token?: string | null;
      can_change_pin?: boolean;
      force_pin_change?: boolean;
      session_username?: string;
      is_admin?: boolean;
      admin_mode?: boolean;
      admin_mode_expires_at?: number | null;
      error_message?: string;
      data: VPRoomSchedulePageData;
    },
  ): RenderedHtml;
  renderLegalPage(options: { info?: boolean; imprint?: boolean; info_ack_required?: boolean; info_csrf_token?: string }): RenderedHtml;
  // Adds the shared CSS, legal/info chrome, and session-watch script; app.ts applies CSP nonces.
  renderHtmlResponse(html: string, options: { path: string; nonce: string; basePath?: string }): RenderedHtml;
}

export interface VPNotifier {
  ensureReaderCredentials(user: VPUser): void | Promise<void>;
  sendUserTest(user: VPUser): void | Promise<void>;
}

export interface VPNotificationWorker {
  run(signal: AbortSignal): void | Promise<void>;
}

export interface VPLifecycle {
  initialize?(): void | Promise<void>;
  warmPageCachesFromDisk?(): void | Promise<void>;
  warmFreeRoomResultsFromCache?(): void | Promise<void>;
  notificationWorker?: VPNotificationWorker;
  onWorkerError?(error: unknown): void;
  close?(): void | Promise<void>;
}

export interface VPDependencies {
  store: VPStore;
  pages: VPPageRenderers;
  data: VPData;
  notifier: VPNotifier;
  lifecycle?: VPLifecycle;
  rootDir?: string;
  env?: NodeJS.ProcessEnv;
  basePath?: string;
  clientIp?: (request: Request) => string;
  trustedProxyAddresses?: ReadonlySet<string>;
  logError?: (error: unknown) => void;
}

export interface VpServerHandle {
  app: Express;
  server: Server;
  close(): Promise<void>;
}

export interface VpAppRuntimeHandle {
  app: Express;
  close(): Promise<void>;
}

export class ResourceNotFoundError extends Error {}
export class UnauthorizedError extends Error {}
export class VPValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValueError';
  }
}

type FormData = Record<string, string[]>;
type QueryData = Record<string, string[]>;

function first(values: QueryData | FormData, key: string, fallback = ''): string {
  return values[key]?.[0] ?? fallback;
}

function queryValues(query: QueryData, key: string): string[] {
  return query[key] ?? [];
}

function parseQuery(search: string): QueryData {
  const result: QueryData = {};
  for (const [key, value] of new URLSearchParams(search)) (result[key] ??= []).push(value);
  return result;
}

function parseForm(body: string): FormData {
  const result: FormData = {};
  for (const [key, value] of new URLSearchParams(body)) (result[key] ??= []).push(value);
  return result;
}

function parseDate(value: string | undefined, now = new Date()): Date {
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-').map(Number);
    const parsed = new Date(0);
    parsed.setFullYear(year!, month! - 1, day!);
    parsed.setHours(0, 0, 0, 0);
    if (year! >= 1 && parsed.getFullYear() === year && parsed.getMonth() === month! - 1 && parsed.getDate() === day) return parsed;
  }
  return defaultSchoolDate(now);
}

function defaultSchoolDate(now = new Date()): Date {
  const result = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (result.getDay() === 6) result.setDate(result.getDate() + 2);
  else if (result.getDay() === 0) result.setDate(result.getDate() + 1);
  return result;
}

function parseWeek(value: string | undefined, now = new Date()): Date {
  if (value && /^(\d{4})-W(\d{2})$/.test(value)) {
    const [, yearText, weekText] = value.match(/^(\d{4})-W(\d{2})$/)!;
    const year = Number(yearText);
    const week = Number(weekText);
    if (year < 1) return defaultSchoolWeekStart(now);
    const jan4 = new Date(0);
    jan4.setFullYear(year, 0, 4);
    jan4.setHours(0, 0, 0, 0);
    const monday = new Date(year, 0, 4 - ((jan4.getDay() + 6) % 7) + (week - 1) * 7);
    if (week >= 1 && monday.getFullYear() <= year + 1) {
      const iso = isoWeek(monday);
      if (iso.year === year && iso.week === week) return monday;
    }
  }
  const current = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  current.setDate(current.getDate() - ((current.getDay() + 6) % 7));
  return current;
}

function defaultSchoolWeekStart(now = new Date()): Date {
  const current = defaultSchoolDate(now);
  current.setDate(current.getDate() - ((current.getDay() + 6) % 7));
  return current;
}

function defaultInstructionalWeekStart(
  data: VPData,
  now = new Date(),
  hourEnds: readonly number[] = parseFreeRoomHourEnds(undefined),
  timeZone = 'Europe/Berlin',
): Date {
  const target = defaultVpTargetDate(now, data, hourEnds, timeZone);
  const monday = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return monday;
}

function formatMinuteOfDay(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

async function adjacentWeeks(data: VPData, week: Date): Promise<{ previousWeek: string; nextWeek: string }> {
  const [previous, next] = await Promise.all([
    data.adjacentSchoolWeek ? data.adjacentSchoolWeek(week, -1) : addDays(week, -7),
    data.adjacentSchoolWeek ? data.adjacentSchoolWeek(week, 1) : addDays(week, 7),
  ]);
  return { previousWeek: formatWeek(previous), nextWeek: formatWeek(next) };
}

function addDays(date: Date, days: number): Date {
  const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  result.setDate(result.getDate() + days);
  return result;
}

function requireWeekPlans(value: unknown): WeekPlans {
  if (value instanceof Map || (value !== null && typeof value === 'object' && !Array.isArray(value))) return value as WeekPlans;
  throw new TypeError('Expected a week-plan map or record.');
}

function plansInWeek(value: unknown): Array<TimetablePlan | null> {
  const week = requireWeekPlans(value);
  return week instanceof Map ? [...week.values()] : Object.values(week);
}

function planList(value: readonly unknown[]): Array<TimetablePlan | null> {
  return value.map((plan) => {
    if (plan === null) return null;
    if (plan !== null && typeof plan === 'object' && !Array.isArray(plan)) return plan as TimetablePlan;
    throw new TypeError('Expected catalogue plan data.');
  });
}

function isoWeek(date: Date): { year: number; week: number } {
  const target = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  target.setUTCDate(target.getUTCDate() + 4 - (target.getUTCDay() || 7));
  const year = target.getUTCFullYear();
  const firstDay = new Date(Date.UTC(year, 0, 1));
  return { year, week: Math.ceil((((target.getTime() - firstDay.getTime()) / 86400000) + 1) / 7) };
}

function formatWeek(date: Date): string {
  const { year, week } = isoWeek(date);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

function formatLocalDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function parseHour(value: string | undefined): number {
  const cleaned = value?.trim() || '1';
  if (!/^[+-]?\d+$/.test(cleaned)) return 1;
  const hour = Number(cleaned);
  return Number.isInteger(hour) && hour >= 1 && hour <= 8 ? hour : 1;
}

function queryString(params: Record<string, string | readonly string[]>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) for (const part of value) query.append(key, part);
    else query.set(key, value as string);
  }
  return query.toString();
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;',
  })[character]!);
}

function errorResponse(response: Response, status: number, message: string): void {
  response.status(status).set({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  }).type('html').send(
    `<!DOCTYPE html><html><head><title>Error response</title></head><body>` +
    `<h1>Error response</h1><p>Error code: ${status}</p><p>Message: ${escapeHtml(message)}</p></body></html>`,
  );
}

function resolveCookieDomain(env: NodeJS.ProcessEnv): string | undefined {
  const configured = (env.COOKIE_DOMAIN ?? '').trim().replace(/^\.+/, '').toLowerCase();
  const hosts = ['CALENDAR_PUBLIC_URL'].map((name) => {
    try { return new URL(env[name] ?? '').hostname.toLowerCase(); } catch { return ''; }
  });
  if (configured) {
    if (hosts.some((host) => host && host !== configured && !host.endsWith(`.${configured}`))) {
      throw new Error('COOKIE_DOMAIN passt nicht zu den öffentlichen Kalender-/VP-URLs.');
    }
    return configured;
  }
  return undefined;
}

function cookieSecure(env: NodeJS.ProcessEnv): boolean {
  return ['1', 'true', 'yes'].includes((env.COOKIE_SECURE ?? 'true').toLowerCase())
    || (env.CALENDAR_PUBLIC_URL ?? '').startsWith('https://');
}

function makeCookie(
  name: string,
  value: string,
  options: { maxAge?: number; httpOnly?: boolean; secure?: boolean; domain?: string } = {},
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', `Max-Age=${options.maxAge ?? 15552000}`, 'SameSite=Lax'];
  if (options.httpOnly) parts.push('HttpOnly');
  if (options.secure) parts.push('Secure');
  if (options.domain) parts.push(`Domain=${options.domain}`);
  return parts.join('; ');
}

function sessionCookieHeaders(token: string, maxAge: number, env: NodeJS.ProcessEnv): string[] {
  const domain = resolveCookieDomain(env);
  const secure = cookieSecure(env);
  const shared = makeCookie(SESSION_COOKIE, token, { maxAge, httpOnly: true, secure, domain });
  const headers = domain ? [
    makeCookie(SESSION_COOKIE, '', { maxAge: 0, httpOnly: true, secure }),
    shared,
  ] : [shared];
  headers.push(clearCookieFor(CALENDAR_SESSION_COOKIE, secure));
  if (domain) headers.push(clearCookieFor(CALENDAR_SESSION_COOKIE, secure, domain));
  return headers;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    try { result[name] = decodeURIComponent(part.slice(index + 1).trim()); } catch { /* malformed cookie ignored */ }
  }
  return result;
}

function splitCookieList(value: string | undefined): string[] {
  return (value ?? '').split('|').filter(Boolean);
}

function joinCookieList(values: readonly string[]): string {
  return values.join('|');
}

function csrfMatches(expected: string, actual: string): boolean {
  const expectedBuffer = Buffer.from(expected);
  const actualBuffer = Buffer.from(actual);
  return expectedBuffer.length === actualBuffer.length && timingSafeEqual(expectedBuffer, actualBuffer);
}

function lockError(error: unknown): error is LoginLockError {
  return error instanceof Error && typeof (error as Partial<LoginLockError>).remaining_seconds === 'number';
}

function makeLockError(remainingSeconds: number): LoginLockError {
  const error = new Error(`Anmeldung gesperrt. Bitte warte ${remainingSeconds} Sekunden.`) as LoginLockError;
  error.remaining_seconds = remainingSeconds;
  return error;
}

function isValueError(error: unknown): error is Error {
  return error instanceof Error && (error.name === 'ValueError' || error.constructor.name === 'ValueError');
}

function exceptionText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeIp(value: string): string | undefined {
  const trimmed = value.trim().replace(/^\[|\]$/g, '');
  if (!isIP(trimmed)) return undefined;
  if (trimmed.toLowerCase().startsWith('::ffff:') && isIP(trimmed.slice(7)) === 4) return trimmed.slice(7);
  return trimmed.toLowerCase();
}

function ipInCidr(address: string, cidr: string): boolean {
  const [networkRaw, prefixRaw] = cidr.split('/');
  const network = normalizeIp(networkRaw ?? '');
  if (!network || (address.includes(':') !== network.includes(':'))) return false;
  if (!prefixRaw) return address === network;
  const prefix = Number(prefixRaw);
  const bits = address.includes(':') ? 128 : 32;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return false;
  const toInteger = (ip: string): bigint => {
    if (!ip.includes(':')) return ip.split('.').reduce((result, part) => (result << 8n) | BigInt(Number(part)), 0n);
    const halves = ip.split('::');
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves[1] ? halves[1].split(':') : [];
    const words = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
    return words.reduce((result, part) => (result << 16n) | BigInt(Number.parseInt(part || '0', 16)), 0n);
  };
  const shift = BigInt(bits - prefix);
  return (toInteger(address) >> shift) === (toInteger(network) >> shift);
}

function clientIpFromRequest(request: Request, env: NodeJS.ProcessEnv, extraTrusted: ReadonlySet<string>): string {
  const peer = normalizeIp(request.socket.remoteAddress ?? '') ?? request.socket.remoteAddress ?? '';
  const proxies = (env.TRUSTED_PROXIES ?? '127.0.0.1,::1').split(',').map((part) => part.trim()).filter(Boolean);
  const trusted = (ip: string) => extraTrusted.has(ip) || proxies.some((proxy) => ipInCidr(ip, proxy));
  const forwarded = request.headers['x-forwarded-for'];
  if (!trusted(peer) || typeof forwarded !== 'string') return peer;
  const chain = forwarded.split(',').map((part) => normalizeIp(part));
  if (chain.some((part) => !part)) return peer;
  let current = peer;
  for (const candidate of chain.reverse() as string[]) {
    if (!trusted(current)) break;
    current = candidate;
  }
  return current;
}

function userNavFlags(session: VPSession): Pick<PlanPageOptions, 'can_change_pin' | 'force_pin_change' | 'session_username'> {
  return {
    can_change_pin: session.user.vp_only || session.user.must_change_pin,
    force_pin_change: session.user.must_change_pin,
    session_username: session.user.username,
  };
}

function userNtfyUrl(env: NodeJS.ProcessEnv, username: string): string {
  const configured = new URL(env.NTFY_PUBLIC_URL ?? 'http://localhost:3000/ntfy');
  return `${configured.origin}/${encodeURIComponent(username)}/ntfy`;
}

function splitTimeList(value: string): string[] {
  return value.replace(/\n/g, ',').split(',').map((part) => part.trim()).filter(Boolean);
}

function subjectFieldName(className: string): string {
  return `subject__${quoteComponent(className)}`;
}

function quoteComponent(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function removePrefix(value: string, prefix: string): string {
  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

function hasCatalogPlans(plans: unknown): boolean {
  return Array.isArray(plans) ? plans.length > 0 : Boolean(plans);
}

function catalogPlanList(plans: unknown): readonly unknown[] {
  return Array.isArray(plans) ? plans : [];
}

function parseRequestForm(request: Request): Promise<FormData> {
  return new Promise((resolve, reject) => {
    const declaredLength = Number.parseInt(request.headers['content-length'] ?? '0', 10);
    if (declaredLength > FORM_BODY_LIMIT || declaredLength < 0) {
      reject(new Error('Ungültige Formulargröße.'));
      request.resume();
      return;
    }
    if (!(request.headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded')) {
      reject(new Error('Ungültiger Formulartyp.'));
      request.resume();
      return;
    }
    const chunks: Buffer[] = [];
    let length = 0;
    let tooLarge = false;
    request.on('data', (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      length += buffer.length;
      if (length > FORM_BODY_LIMIT) {
        if (!tooLarge) reject(new Error('Ungültige Formulargröße.'));
        tooLarge = true;
        return;
      }
      if (tooLarge) return;
      chunks.push(buffer);
    });
    request.on('end', () => {
      if (tooLarge) return;
      try {
        const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        resolve(parseForm(body));
      } catch {
        reject(new Error('Ungültige Anfrage'));
      }
    });
    request.on('error', reject);
  });
}

async function htmlResponse(
  response: Response,
  pages: VPPageRenderers,
  requestPath: string,
  html: string,
  cookies: readonly string[] = [],
  pathPrefix?: string,
): Promise<void> {
  const nonce = randomBytes(16).toString('base64url');
  let content = await pages.renderHtmlResponse(html, { path: requestPath, nonce, basePath: pathPrefix });
  content = content.replace(/<(script|style)\b([^>]*)>/gi, (_tag, name: string, attributes: string) => {
    const withoutNonce = attributes.replace(/\s+nonce\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    return `<${name}${withoutNonce} nonce="${nonce}">`;
  });
  response.status(200);
  response.set({
    'Content-Type': 'text/html; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': `default-src 'self'; style-src 'self' 'nonce-${nonce}'; script-src 'self' 'nonce-${nonce}'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`,
    'Cache-Control': 'no-store',
  });
  for (const cookie of cookies) response.append('Set-Cookie', cookie);
  sendCompressedBody(response, content);
}

function sendCompressedBody(response: Response, body: string | Buffer): void {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  response.setHeader('Vary', appendVary(response.getHeader('Vary'), 'Accept-Encoding'));
  const encoding = buffer.length >= 512 ? selectHttpEncoding(response.req.headers['accept-encoding']) : null;
  if (!encoding) {
    response.send(buffer);
    return;
  }
  response.setHeader('Content-Encoding', encoding);
  response.removeHeader('Content-Length');
  void compressHttpBody(buffer, encoding).then((compressed) => {
    if (!response.headersSent && !response.destroyed) response.send(compressed);
  }).catch(() => {
    if (!response.headersSent && !response.destroyed) {
      response.removeHeader('Content-Encoding');
      response.send(buffer);
    }
  });
}

function redirect(response: Response, location: string, cookies: readonly string[] = []): void {
  const prefix = response.locals.vpPathPrefix as string | undefined;
  response.status(303).set('Location', prefix && location.startsWith('/') ? `${prefix}${location}` : location);
  for (const cookie of cookies) response.append('Set-Cookie', cookie);
  response.end();
}

function prefixBasePath(location: string, basePath: string): string {
  if (!basePath || !location.startsWith('/') || location.startsWith('//')) return location;
  if (location === basePath || location.startsWith(`${basePath}/`)) return location;
  return `${basePath}${location}`;
}

function redirectToSharedLogin(response: Response, username?: string, cookies: readonly string[] = []): void {
  const query = new URLSearchParams({ target: 'vp' });
  if (username) query.set('username', username);
  response.status(303).set('Location', `/login?${query.toString()}`);
  for (const cookie of cookies) response.append('Set-Cookie', cookie);
  response.end();
}

const PRIVATE_PAYLOAD_CACHE_CONTROL = 'private, max-age=15, stale-while-revalidate=45';
const COMPRESSED_BODY_CACHE_LIMIT = 256;
const compressedBodyCache = new Map<string, Map<HttpEncoding, Buffer>>();

interface JsonResponseOptions {
  cacheControl?: string;
  etag?: boolean;
}

function cachedCompressedBody(
  key: string,
  encoding: HttpEncoding,
  create: () => Promise<Buffer>,
): Promise<Buffer> {
  let entry = compressedBodyCache.get(key);
  if (entry?.has(encoding)) {
    const cached = entry.get(encoding)!;
    compressedBodyCache.delete(key);
    compressedBodyCache.set(key, entry);
    return Promise.resolve(cached);
  }
  return create().then(compressed => {
    if (!entry) {
      entry = new Map();
      compressedBodyCache.set(key, entry);
      if (compressedBodyCache.size > COMPRESSED_BODY_CACHE_LIMIT) {
        const oldest = compressedBodyCache.keys().next().value;
        if (oldest !== undefined) compressedBodyCache.delete(oldest);
      }
    }
    entry.set(encoding, compressed);
    return compressed;
  });
}

function jsonResponse(
  response: Response,
  payload: unknown,
  status = 200,
  cookies: readonly string[] = [],
  options: JsonResponseOptions = {},
): void {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const hash = options.etag ? createHash('sha1').update(body).digest('base64url') : null;
  const etag = hash ? `W/"${hash}"` : null;
  response.status(status).set({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': options.cacheControl ?? 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(etag ? { ETag: etag } : {}),
  });
  response.setHeader('Vary', appendVary(response.getHeader('Vary'), 'Accept-Encoding'));
  if (options.cacheControl) response.setHeader('Vary', appendVary(response.getHeader('Vary'), 'Cookie'));
  if (status === 200 && etag) {
    const header = response.req.headers['if-none-match'];
    const matches = typeof header === 'string' && header.split(',').some(tag => tag.trim() === etag);
    if (matches) {
      response.status(304).end();
      return;
    }
  }
  for (const cookie of cookies) response.append('Set-Cookie', cookie);
  if (status !== 200 || body.length < 512) {
    response.send(body);
    return;
  }
  const encoding = selectHttpEncoding(response.req.headers['accept-encoding']);
  if (!encoding) {
    response.send(body);
    return;
  }
  response.setHeader('Content-Encoding', encoding);
  response.removeHeader('Content-Length');
  const compressed = hash
    ? cachedCompressedBody(hash, encoding, () => compressHttpBody(body, encoding))
    : compressHttpBody(body, encoding);
  void compressed.then(result => {
    if (!response.headersSent && !response.destroyed) response.send(result);
  }).catch(() => {
    if (!response.headersSent && !response.destroyed) {
      response.removeHeader('Content-Encoding');
      response.send(body);
    }
  });
}

const jsonSafeCache = new WeakMap<object, unknown>();

function jsonSafe(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Map) {
    if (jsonSafeCache.has(value)) return jsonSafeCache.get(value);
    const converted = Object.fromEntries([...value].map(([key, item]) => [
      key instanceof Date ? formatLocalDate(key) : String(key),
      jsonSafe(item),
    ]));
    jsonSafeCache.set(value, converted);
    return converted;
  }
  if (value instanceof Set) {
    if (jsonSafeCache.has(value)) return jsonSafeCache.get(value);
    const converted = [...value].map(jsonSafe);
    jsonSafeCache.set(value, converted);
    return converted;
  }
  if (Array.isArray(value)) {
    if (jsonSafeCache.has(value)) return jsonSafeCache.get(value);
    const converted = value.map(jsonSafe);
    jsonSafeCache.set(value, converted);
    return converted;
  }
  if (value && typeof value === 'object') {
    if (jsonSafeCache.has(value)) return jsonSafeCache.get(value);
    const converted = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsonSafe(item)]));
    jsonSafeCache.set(value, converted);
    return converted;
  }
  return value;
}

const PLAN_META_KEYS = [
  'datum', 'dateiname', 'zeitstempel', 'zeitplan', 'zusatzinfo', 'unterrichtsfrei', 'freieTage', 'week_type',
] as const;

function planMeta(source: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of PLAN_META_KEYS) {
    if (Object.hasOwn(source, key)) result[key] = source[key];
  }
  return result;
}

function mapWeekEntries(
  weekPlans: unknown,
  transform: (plan: unknown) => unknown,
): unknown {
  if (weekPlans instanceof Map) return new Map([...weekPlans].map(([key, plan]) => [key, transform(plan)]));
  if (weekPlans && typeof weekPlans === 'object' && !Array.isArray(weekPlans)) {
    return Object.fromEntries(Object.entries(weekPlans).map(([key, plan]) => [key, transform(plan)]));
  }
  return weekPlans;
}

function recordValue(value: unknown): Record<string, unknown> | null {
  if (value instanceof Map) return Object.fromEntries(value);
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}

function shapeClassWeekPlans(weekPlans: unknown, selectedClass: string | null): unknown {
  return mapWeekEntries(weekPlans, (plan) => {
    if (!plan || typeof plan !== 'object') return plan;
    const source = plan as Record<string, unknown>;
    const shaped = planMeta(source);
    if (selectedClass) {
      const classes = recordValue(source.klassen);
      shaped.klassen = classes && Object.hasOwn(classes, selectedClass)
        ? { [selectedClass]: classes[selectedClass] }
        : {};
    }
    return shaped;
  });
}

function shapeTeacherWeekPlans(weekPlans: unknown): unknown {
  return mapWeekEntries(weekPlans, (plan) => {
    if (!plan || typeof plan !== 'object') return plan;
    return planMeta(plan as Record<string, unknown>);
  });
}

function filterRoomSchedule(schedule: unknown, room: string): Record<string, unknown> | undefined {
  const items = recordValue(schedule);
  if (!items) return undefined;
  const filtered: Record<string, unknown> = {};
  for (const [name, rawItem] of Object.entries(items)) {
    const item = recordValue(rawItem);
    if (!item) continue;
    const periods = recordValue(item.stunden);
    if (!periods) continue;
    const stunden: Record<string, unknown> = {};
    for (const [period, rawLessons] of Object.entries(periods)) {
      if (!Array.isArray(rawLessons)) continue;
      const matching = rawLessons.filter((lesson) => {
        if (!lesson || typeof lesson !== 'object') return false;
        const rooms = (lesson as { räume?: unknown }).räume;
        return Array.isArray(rooms) && rooms.some((value) => String(value).trim() === room);
      });
      if (matching.length) stunden[period] = matching;
    }
    if (Object.keys(stunden).length) filtered[name] = { ...item, stunden };
  }
  return Object.keys(filtered).length ? filtered : undefined;
}

function shapeRoomWeekPlans(weekPlans: unknown, room: string | null): unknown {
  return mapWeekEntries(weekPlans, (plan) => {
    if (!plan || typeof plan !== 'object') return plan;
    const source = plan as Record<string, unknown>;
    const shaped = planMeta(source);
    if (!room) return shaped;
    const classes = recordValue(source.klassen);
    if (classes && Object.keys(classes).length) {
      shaped.klassen = filterRoomSchedule(classes, room) ?? {};
    } else {
      const teachers = filterRoomSchedule(source.lehrer, room);
      if (teachers) shaped.lehrer = teachers;
    }
    return shaped;
  });
}

function sendUnauthorized(response: Response): void {
  response.status(401).set({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  }).end();
}

function sendLoginApiError(response: Response, status: number, message: string, retryAfter?: number): void {
  response.status(status).set({
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    ...(retryAfter ? { 'Retry-After': String(retryAfter) } : {}),
  }).json({ error: message, ...(retryAfter ? { retryAfter } : {}) });
}

function isSameOriginLoginRequest(request: Request, env: NodeJS.ProcessEnv): boolean {
  const origin = request.get('Origin');
  if (!origin) return true;
  try {
    const parsedOrigin = new URL(origin);
    if (!['http:', 'https:'].includes(parsedOrigin.protocol)) return false;
    const configuredOrigins = ['CALENDAR_PUBLIC_URL', 'VERTRETUNGSPLAN_PUBLIC_URL']
      .flatMap((key) => {
        try { return [new URL(env[key] ?? '').origin]; } catch { return []; }
      });
    return configuredOrigins.includes(parsedOrigin.origin)
      || parsedOrigin.host.toLowerCase() === (request.get('host') ?? '').toLowerCase();
  } catch {
    return false;
  }
}

function errorStatus(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

function sensitivePath(pathname: string): boolean {
  return /(^|\/)\.(?:env|git|svn|htpasswd|DS_Store)(?:\/|$)/i.test(pathname)
    || /\/(?:actuator|debug|server-status|server-info|phpinfo\.php|web\.config|id_rsa)(?:\/|$)/i.test(pathname)
    || /\.(?:bak|backup|zip|config)$/i.test(pathname)
    || pathname === '/vp-nutzer'
    || pathname.startsWith('/vp-nutzer/')
    || pathname === '/admin'
    || pathname.startsWith('/admin/');
}

function numberList(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  return [...new Set(value.map(Number).filter(room => Number.isFinite(room)))];
}

function hasEntries(value: unknown): boolean {
  if (value instanceof Map) return value.size > 0;
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0);
}

function planHasScheduleData(plan: unknown): boolean {
  if (!plan || typeof plan !== 'object') return false;
  const record = plan as { klassen?: unknown; stunden?: unknown };
  return hasEntries(record.klassen) || hasEntries(record.stunden);
}

export function createVpApp(dependencies: VPDependencies): Express {
  const { store, pages, data, notifier } = dependencies;
  const env = dependencies.env ?? process.env;
  const freeRoomHourEnds = parseFreeRoomHourEnds(env.FREE_ROOM_HOUR_ENDS);
  const timeZone = env.APP_TIMEZONE || 'Europe/Berlin';
  const schoolDayEnd = formatMinuteOfDay(freeRoomHourEnds[freeRoomHourEnds.length - 1] ?? 0);
  const vpDayDefaults = () => ({
    defaultDay: formatLocalDate(defaultVpTargetDate(new Date(), data, freeRoomHourEnds, timeZone)),
    schoolDayEnd,
  });
  const roomCategories = roomCategorySetsFromEnv(env);
  const rootDir = dependencies.rootDir ?? process.cwd();
  const basePath = dependencies.basePath?.replace(/\/+$/, '') ?? '';
  const app = express();
  app.disable('x-powered-by');
  // Request-derived identity is handled by the explicit proxy allowlist.
  const getClientIp = dependencies.clientIp ?? ((request: Request) =>
    clientIpFromRequest(request, env, dependencies.trustedProxyAddresses ?? new Set<string>()));

  app.use((request, response, next) => {
    const route = normalizeUsernameRoute(request.url, 'vp');
    if (route) {
      (request as VPRequest).vpPathUsername = route.username;
      response.locals.vpPathPrefix = route.prefix;
      request.url = route.rewrittenUrl;
    }
    next();
  });

  const FEATURE_DISABLED_MESSAGE = 'Diese Funktion ist für dein Konto deaktiviert.';
  const featureOptionsFor = (user: VPUser) => ({
    vpOnly: user.vp_only,
    vpEnabled: env.VP_APP_ENABLED !== 'false',
    calendarEnabled: env.CALENDAR_APP_ENABLED !== 'false',
    notifyEnabled: env.NOTIFY_APP_ENABLED !== 'false',
    notesEnabled: env.NOTES_APP_ENABLED !== 'false',
    converterEnabled: env.CONVERTER_APP_ENABLED !== 'false',
  });
  const resolveFeaturesForUser = async (user: VPUser): Promise<UserFeatures> => {
    const overrides = store.getUserFeatures ? await store.getUserFeatures(user.username) : (user.features ?? {});
    return resolveUserFeatures(overrides, featureOptionsFor(user));
  };
  const enrichSession = async (session: VPSession | null): Promise<VPSession | null> => {
    if (!session) return null;
    const features = await resolveFeaturesForUser(session.user);
    return { ...session, user: { ...session.user, features } };
  };
  const canUseCalendar = (user: VPUser): boolean => user.features ? user.features.calendar : !user.vp_only;
  const denyFeature = (response: Response, asJson: boolean): void => {
    if (asJson) jsonResponse(response, { error: FEATURE_DISABLED_MESSAGE, code: 'FEATURE_DISABLED' }, 403);
    else errorResponse(response, 403, FEATURE_DISABLED_MESSAGE);
  };
  const requiredGetFeature = (pathname: string): UserFeatureKey | null => {
    if (pathname === '/abos' || pathname === '/api/react/subscriptions') return 'notify';
    if (['/', '/lehrer', '/raeume', '/api/react/plan', '/api/react/teacher', '/api/react/rooms', '/api/plan-version', '/api/room-version'].includes(pathname)) return 'vp';
    return null;
  };
  const requiredPostFeature = (pathname: string): UserFeatureKey | null => {
    if (pathname === '/abos' || pathname === '/abos/test') return 'notify';
    if (pathname === '/plan-filters' || pathname === '/filter-preset' || pathname === '/onboarding-done') return 'vp';
    return null;
  };

  const getSession = async (request: Request): Promise<VPSession | null> => {
    const pathUsername = (request as VPRequest).vpPathUsername;
    for (const token of sessionTokensFromCookieHeader(request.headers.cookie)) {
      const rawSession = await store.getSession(token);
      if (!rawSession) continue;
      const session = await enrichSession(rawSession);
      if (session && (!pathUsername || session.user.username.toLowerCase() === pathUsername.toLowerCase())) return session;
    }
    return null;
  };

  const failedAdminUnlocks = new Map<string, { failures: number; lastFailure: number; lockedUntil: number }>();
  const getAdminFlags = async (request: Request, session: VPSession) => {
    const isAdmin = await store.isAdmin?.(session.user.username) ?? false;
    if (!isAdmin) return { is_admin: false, admin_mode: false, admin_mode_expires_at: null };
    const token = adminModeTokenFromCookie(request.headers.cookie);
    const expiresAt = token
      ? verifyAdminModeToken(token, session.user.username, env.APP_ENCRYPTION_KEY ?? '')
      : null;
    return { is_admin: true, admin_mode: expiresAt !== null, admin_mode_expires_at: expiresAt };
  };

  const sendHtml = async (response: Response, request: Request, html: RenderedHtml, cookies: readonly string[] = []) =>
    htmlResponse(response, pages, request.path, await html, cookies, response.locals.vpPathPrefix as string | undefined);
  const sendRedirect = (response: Response, location: string, cookies: readonly string[] = []) =>
    redirect(response, prefixBasePath(location, basePath), cookies);

  const renderPlan = async (
    response: Response,
    request: Request,
    session: VPSession | null,
    query: QueryData,
    extra: Partial<PlanPageOptions> = {},
    asJson = false,
  ): Promise<void> => {
    const selectedDate = parseWeek(first(query, 'woche') || undefined);
    const cookies = parseCookies(request.headers.cookie);
    let pageData: VPPlanPageData = { weekPlans: new Map<string, null>(), cataloguePlans: [] };
    let pageDataError: unknown;
    try {
      pageData = data.loadPlanPageData
        ? await data.loadPlanPageData(selectedDate)
        : { weekPlans: await data.getWeekPlansForPage(selectedDate) };
    } catch (error) {
      pageDataError = error;
    }
    let catalogPlans: unknown = pageData.cataloguePlans ?? [];
    if (pageData.cataloguePlans === undefined) {
      try {
        catalogPlans = await data.getSubjectCatalogPlansForPage?.() ?? await data.getSubjectCatalogPlans();
      } catch (error) {
        pageDataError ??= error;
      }
    }
    const catalogueClasses = data.availableClasses(catalogPlans);
    const availableClassNames = [...new Set([...data.availableClasses(pageData.weekPlans), ...catalogueClasses])];
    const classCookie = session
      ? `selected_class_${session.user.username.toLocaleLowerCase().replace(/[^\p{L}\p{N}_-]/gu, '') || 'user'}`
      : 'selected_class';
    const explicitClass = first(query, 'klasse') || undefined;
    let selectedClass: string | null = explicitClass ?? cookies[classCookie] ?? null;
    let initialClassResolved = false;
    if (!selectedClass && session) {
      try {
        selectedClass = resolveInitialClass(session.user.class_name, availableClassNames);
        initialClassResolved = selectedClass !== null;
      } catch { selectedClass = null; }
    }
    const blockMode = session.user.vp_block_mode ?? true;
    const headers: string[] = [];
    if (selectedClass && availableClassNames.length > 0 && !availableClassNames.includes(selectedClass)) {
      if (!explicitClass && cookies[classCookie]) headers.push(makeCookie(classCookie, '', { maxAge: 0 }));
      selectedClass = null;
      if (session) {
        try {
          selectedClass = resolveInitialClass(session.user.class_name, availableClassNames);
          initialClassResolved = selectedClass !== null;
        } catch { selectedClass = null; }
      }
    }
    if (first(query, 'klasse_clear') === '1') {
      headers.push(
        makeCookie(classCookie, '', { maxAge: 0 }),
        makeCookie('selected_class', '', { maxAge: 0 }),
      );
      sendRedirect(response, `/?woche=${encodeURIComponent(formatWeek(selectedDate))}`, headers);
      return;
    }

    const adminFlags = session ? await getAdminFlags(request, session) : { is_admin: false, admin_mode: false };
    const adminMode = adminFlags.admin_mode;
    const savedFilters = session ? await store.getSavedPlanFilters(session.user.id) : [];
    const presetCookie = session ? selectedPlanPresetCookieName(session.user.username) : null;
    const adminPresetCookie = session ? adminPlanPresetCookieName(session.user.username) : null;
    const activePresetCookie = adminMode ? adminPresetCookie : presetCookie;
    const manualFilterQuery = Object.hasOwn(query, 'fach') || Object.hasOwn(query, 'fach_clear');
    const savedPresetName = session && activePresetCookie
      ? (adminMode && !cookies[activePresetCookie] ? ALL_PLAN_PRESET_NAME : cookies[activePresetCookie])
      : undefined;
    let activePreset: SavedPlanFilter | null = null;
    let allCoursesPreset = false;
    if (savedPresetName === ALL_PLAN_PRESET_NAME && activePresetCookie) {
      const allCookieClass = explicitClass ?? cookies[classCookie] ?? selectedClass;
      if (allCookieClass && availableClassNames.includes(allCookieClass)) {
        selectedClass = allCookieClass;
        allCoursesPreset = true;
        headers.push(makeCookie(activePresetCookie, ALL_PLAN_PRESET_NAME));
        headers.push(makeCookie(classCookie, allCookieClass));
      } else {
        allCoursesPreset = adminMode;
        headers.push(makeCookie(activePresetCookie, '', { maxAge: 0 }));
      }
    } else if (!(adminMode && savedPresetName === ADMIN_STANDARD_PLAN_PRESET_NAME) && savedPresetName && activePresetCookie) {
      const candidate = savedFilters.find((filter) => filter.name.toLocaleLowerCase('de') === savedPresetName.toLocaleLowerCase('de'));
      const presetOptions = candidate ? data.subjectOptions(catalogPlans, candidate.class_name) : [];
      const presetOptionKeys = new Set(presetOptions.map((option) => option.key));
      const presetClassAvailable = candidate ? availableClassNames.includes(candidate.class_name) : false;
      const explicitClassConflict = Boolean(explicitClass && candidate && explicitClass !== candidate.class_name);
      if (!manualFilterQuery && !explicitClassConflict && candidate && presetClassAvailable
        && candidate.subject_keys.every((key) => presetOptionKeys.has(key))) {
        activePreset = candidate;
        selectedClass = candidate.class_name;
        headers.push(makeCookie(activePresetCookie, candidate.name));
        if (selectedClass) headers.push(makeCookie(classCookie, selectedClass));
      } else {
        headers.push(makeCookie(activePresetCookie, '', { maxAge: 0 }));
        if (!manualFilterQuery) {
          const fallbackSubjectClass = candidate?.class_name ?? selectedClass;
          if (fallbackSubjectClass) {
            const staleSubjectCookie = `selected_subjects_${fallbackSubjectClass.replace(/[^\p{L}\p{N}_-]/gu, '')}`;
            delete cookies[staleSubjectCookie];
            headers.push(makeCookie(staleSubjectCookie, '', { maxAge: 0 }));
          }
        }
      }
    }

    const selectedSubjects: string[] = [];
    const subjectCookie = selectedClass
      ? `selected_subjects_${selectedClass.replace(/[^\p{L}\p{N}_-]/gu, '')}`
      : null;
    if (activePreset && selectedClass) {
      const labelsByKey = new Map(data.subjectOptions(catalogPlans, selectedClass).map((option) => [option.key, option.label]));
      selectedSubjects.push(...activePreset.subject_keys.flatMap((key) => {
        const label = labelsByKey.get(key);
        return label === undefined ? [] : [label];
      }));
    } else if (selectedClass && session && catalogPlans !== undefined) {
      const currentOptions = data.subjectOptions(catalogPlans, selectedClass);
      const allowedKeys = new Set(currentOptions.map((option) => option.key));
      const [stored, hasStored] = await store.getSubjectSelections(session.user.id, session.user.class_name);
      if (hasStored && currentOptions.length && selectedClass in stored) {
        const previous = stored[selectedClass];
        const pruned = new Set([...previous].filter((key) => allowedKeys.has(key)));
        if (pruned.size !== previous.size) {
          stored[selectedClass] = pruned;
          await store.replaceSubjects(session.user.id, stored);
        }
      }
      const fromQuery = queryValues(query, 'fach');
      const validLabels = new Set(currentOptions.map((option) => option.label));
      if (fromQuery.length) {
        selectedSubjects.push(...fromQuery.filter((label) => validLabels.has(label)));
      } else {
        // For signed-in users the stored selection (or the calendar courses, if
        // no VP selection was saved yet) is authoritative. The legacy
        // selected_subjects cookie can be stale, for example after courses were
        // changed in the settings, and would otherwise hide every lesson.
        const labelsByKey = new Map(currentOptions.map((option) => [option.key, option.label]));
        let selectedKeys: Set<string>;
        if (hasStored) selectedKeys = new Set([...(stored[selectedClass] ?? [])].filter((key) => labelsByKey.has(key)));
        else selectedKeys = new Set([...(await store.getCalendarCourseIds(session.user.username))].map(data.subjectKey));
        if (hasStored && currentOptions.length) {
          const previous = stored[selectedClass] ?? new Set<string>();
          if (selectedKeys.size !== previous.size || [...selectedKeys].some((key) => !previous.has(key))) {
            stored[selectedClass] = selectedKeys;
            await store.replaceSubjects(session.user.id, stored);
          }
        }
        selectedSubjects.push(...[...selectedKeys].flatMap((key) => {
          const label = labelsByKey.get(key);
          return label === undefined ? [] : [label];
        }));
      }
    } else if (selectedClass && catalogPlans !== undefined) {
      const fromQuery = queryValues(query, 'fach');
      const validLabels = new Set(data.subjectOptions(catalogPlans, selectedClass).map((option) => option.label));
      const cookieLabels = splitCookieList(cookies[subjectCookie!]).filter((label) => validLabels.has(label));
      selectedSubjects.push(...(fromQuery.length ? fromQuery.filter((label) => validLabels.has(label)) : cookieLabels));
    }

    if (first(query, 'fach_clear') === '1') {
      selectedSubjects.length = 0;
      if (subjectCookie) headers.push(makeCookie(subjectCookie, '', { maxAge: 0 }));
    }
    if (!activePreset && selectedClass && (explicitClass || cookies[classCookie] || initialClassResolved)) {
      headers.push(makeCookie(classCookie, selectedClass));
    }
    if (selectedClass && subjectCookie && Object.hasOwn(query, 'fach')) {
      headers.push(makeCookie(subjectCookie, joinCookieList(selectedSubjects)));
      if (session && hasCatalogPlans(catalogPlans)) {
        const keysByLabel = new Map(data.subjectOptions(catalogPlans, selectedClass).map((option) => [option.label, option.key]));
        const selectedKeys = new Set(selectedSubjects.flatMap((label) => keysByLabel.has(label) ? [keysByLabel.get(label)!] : []));
        const [stored] = await store.getSubjectSelections(session.user.id, session.user.class_name);
        stored[selectedClass] = selectedKeys;
        await store.replaceSubjects(session.user.id, stored);
        if (canUseCalendar(session.user)) {
          await store.replaceCalendarCourseIds(session.user.username, new Set([...selectedKeys].map((key) => removePrefix(key, 'subject:'))));
        }
      }
    }

    if (Object.hasOwn(query, 'fach') || Object.hasOwn(query, 'fach_clear')) {
      const cleanQuery = { ...query };
      delete cleanQuery.fach;
      delete cleanQuery.fach_clear;
      if (!asJson) {
        redirect(response, `/?${queryString(cleanQuery)}`, headers);
        return;
      }
    }
    if (session && subjectCookie && selectedClass && !manualFilterQuery) {
      const cookieValue = selectedSubjects.length ? joinCookieList(selectedSubjects) : '';
      if ((cookies[subjectCookie] ?? '') !== cookieValue) {
        headers.push(selectedSubjects.length
          ? makeCookie(subjectCookie, cookieValue)
          : makeCookie(subjectCookie, '', { maxAge: 0 }));
      }
    }

    const selectedSubjectKeys = selectedClass
      ? data.subjectOptions(catalogPlans, selectedClass)
        .filter((option) => selectedSubjects.includes(option.label))
        .map((option) => option.key)
      : [];
    const selectedKeySet = new Set(selectedSubjectKeys);
    const matchingFilterName = selectedClass
      ? savedFilters.find(filter => filter.class_name === selectedClass
        && filter.subject_keys.length === selectedKeySet.size
        && filter.subject_keys.every(key => selectedKeySet.has(key)))?.name ?? null
      : null;
    const activeFilterName = activePreset?.name ?? (allCoursesPreset ? null : matchingFilterName);
    const renderOptions: PlanPageOptions = {
      filters_active: !allCoursesPreset,
      block_mode: blockMode,
      logout_csrf_token: session?.csrf_token,
      ...(session ? userNavFlags(session) : {}),
      ...adminFlags,
      ...extra,
      selected_subject_keys: selectedSubjectKeys,
      saved_filters: savedFilters,
      active_filter_name: activeFilterName,
      show_filter_presets: Boolean(session),
      data: {
        weekPlans: pageData.weekPlans,
        cataloguePlans: Array.isArray(catalogPlans) ? catalogPlans : [],
        normalWeekFor: pageData.normalWeekFor as ((date: Date) => unknown) | undefined,
      },
    };
    if (pageDataError && !renderOptions.error_message) {
      const error = pageDataError as Error;
      renderOptions.error_message = error.name === 'ResourceNotFound'
        ? 'Für diese Woche wurden keine Vertretungsplandaten gefunden.'
        : error.name === 'Unauthorized'
          ? 'Die Zugangsdaten sind ungültig oder haben keinen Zugriff auf diese Daten.'
          : `Beim Laden der Daten ist ein Fehler aufgetreten: ${exceptionText(pageDataError)}`;
    }
    if (asJson) {
      const infoAcknowledged = session ? await store.infoAcknowledged(session.user.username) : true;
      const availableClasses = data.availableClasses(pageData.weekPlans);
      const version = data.getWeekVersion(pageData.weekPlans);
      const standardColors = session && selectedClass && store.getStandardPlanColors
        ? await store.getStandardPlanColors(session.user.id, selectedClass)
        : {};
      jsonResponse(response, {
        selectedDate: formatWeek(selectedDate),
        ...await adjacentWeeks(data, selectedDate),
        ...vpDayDefaults(),
        selectedClass,
        selectedSubjects,
        selectedSubjectKeys,
        savedFilters: serializePlanFilters(savedFilters),
        standardColors,
        activePresetName: activePreset?.name ?? (allCoursesPreset ? ALL_PLAN_PRESET_NAME : null),
        availableClasses,
        subjectOptions: selectedClass ? data.subjectOptions(catalogPlans, selectedClass) : [],
        subjectOptionsByClass: Object.fromEntries(
          availableClassNames.map(name => [name, data.subjectOptions(catalogPlans, name)]),
        ),
        weekPlans: jsonSafe(shapeClassWeekPlans(pageData.weekPlans, selectedClass)),
        version,
        filtersActive: renderOptions.filters_active,
        adminMode: adminFlags.admin_mode,
        blockMode: renderOptions.block_mode,
        errorMessage: renderOptions.error_message ?? null,
        user: session ? {
          username: session.user.username,
          className: session.user.class_name,
          vpOnly: Boolean(session.user.vp_only),
        } : null,
        csrfToken: session?.csrf_token ?? null,
        infoAcknowledged,
      }, 200, headers, { cacheControl: PRIVATE_PAYLOAD_CACHE_CONTROL, etag: true });
      return;
    }
    try {
      const html = await pages.renderPlanPage(selectedDate, selectedClass, selectedSubjects, renderOptions);
      const infoAcknowledged = session ? await store.infoAcknowledged(session.user.username) : true;
      if (session && !infoAcknowledged) {
        const legal = await pages.renderLegalPage({ info_ack_required: true, info_csrf_token: session.csrf_token });
        await sendHtml(response, request, html.replace('</body>', `${legal}</body>`), headers);
      } else {
        await sendHtml(response, request, html, headers);
      }
    } catch (error) {
      const message = error instanceof ResourceNotFoundError || (error as Error)?.name === 'ResourceNotFound'
        ? 'Für diese Woche wurden keine Vertretungsplandaten gefunden.'
        : error instanceof UnauthorizedError || (error as Error)?.name === 'Unauthorized'
          ? 'Die Zugangsdaten sind ungültig oder haben keinen Zugriff auf diese Daten.'
          : `Beim Laden der Daten ist ein Fehler aufgetreten: ${exceptionText(error)}`;
      const html = await pages.renderPlanPage(selectedDate, selectedClass, selectedSubjects, { ...renderOptions, error_message: message });
      await sendHtml(response, request, html, headers);
    }
  };

  // Credentials rarely change. Cache successful ntfy provisioning checks for a
  // short time and deduplicate concurrent loads so the Mitteilungen page does
  // not wait for an external provisioning request on every visit.
  const readerCredentialChecks = new Map<string, number>();
  const readerCredentialPending = new Map<string, Promise<void>>();
  const READER_CREDENTIAL_CACHE_MS = 10 * 60 * 1000;
  const ensureReaderCredentials = (user: VPUser): Promise<void> => {
    const key = `${user.ntfy_topic}\u0000${user.ntfy_username}\u0000${user.ntfy_password}`;
    if ((readerCredentialChecks.get(key) ?? 0) > Date.now()) return Promise.resolve();
    const pending = readerCredentialPending.get(key);
    if (pending) return pending;
    const task = Promise.resolve()
      .then(() => notifier.ensureReaderCredentials(user))
      .then(() => {
        const now = Date.now();
        readerCredentialChecks.set(key, now + READER_CREDENTIAL_CACHE_MS);
        if (readerCredentialChecks.size > 1000) {
          for (const [entryKey, expiresAt] of readerCredentialChecks) {
            if (expiresAt <= now) readerCredentialChecks.delete(entryKey);
          }
        }
      })
      .finally(() => { readerCredentialPending.delete(key); });
    readerCredentialPending.set(key, task);
    return task;
  };

  const renderSubscriptions = async (
    response: Response,
    request: Request,
    session: VPSession,
    result: { saved?: boolean; test_sent?: boolean; error?: string } = {},
    asJson = false,
  ): Promise<void> => {
    const user = session.user;
    let error = result.error;
    const credentialsTask = ensureReaderCredentials(user).catch((cause: unknown) => {
      dependencies.logError?.(cause);
      error ??= 'Der persönliche ntfy-Zugang konnte noch nicht bereitgestellt werden. Bitte versuche es erneut.';
    });
    let classOptions: readonly string[] = [];
    let teacherOptions: readonly string[] = [];
    let subjectOptionsByClass: Record<string, readonly SubjectOption[]> = {};
    let selectedClasses: readonly string[] = [user.class_name];
    let selectedTeachers: readonly string[] = [];
    let selectedSubjectsByClass: Record<string, Set<string>> = {};
    let settings = defaultNotifySettings();
    let eventTypeOptions: readonly CalendarEventTypeOption[] = [];
    try {
      const cachedCatalog = await data.getSubjectCatalogPlansForPage?.();
      const catalog = Array.isArray(cachedCatalog) && cachedCatalog.length
        ? cachedCatalog
        : await data.getSubjectCatalogPlans();
      classOptions = data.availableClasses(catalog);
      teacherOptions = data.availableTeachers(catalog);
      subjectOptionsByClass = Object.fromEntries(classOptions.map((className) => [className, data.subjectOptions(catalog, className)]));
      let hasSelectedClasses = false;
      let hasSubjects = false;
      let hasSettings = false;
      const [
        selectedClassesState,
        selectedTeachersState,
        selectedSubjectsState,
        settingsState,
        eventTypesState,
      ] = await Promise.all([
        store.getSelectedClasses(user.id, user.class_name),
        store.getSelectedTeachers(user.id),
        store.getSubjectSelections(user.id, user.class_name),
        store.loadNotifySettings(user.id),
        !canUseCalendar(user) ? Promise.resolve<readonly CalendarEventTypeOption[]>([]) : store.getCalendarEventTypes(user.username),
      ]);
      [selectedClasses, hasSelectedClasses] = selectedClassesState;
      selectedTeachers = selectedTeachersState;
      [selectedSubjectsByClass, hasSubjects] = selectedSubjectsState;
      [settings, hasSettings] = settingsState;
      eventTypeOptions = eventTypesState;
      const usernameTeacher = teacherOptions.find((name) => name.trim().toLowerCase() === user.username.trim().toLowerCase());
      if (usernameTeacher && !hasSelectedClasses && !selectedTeachers.length) {
        selectedClasses = [];
        selectedTeachers = [usernameTeacher];
      }
      if (!hasSubjects) {
        const calendarCourses = await store.getCalendarCourseIds(user.username);
        selectedSubjectsByClass = {};
        for (const className of selectedClasses) {
          const allowed = new Set((subjectOptionsByClass[className] ?? []).map((option) => option.key));
          selectedSubjectsByClass[className] = new Set([...calendarCourses].map(data.subjectKey).filter((key) => allowed.has(key)));
        }
      }
      if (!canUseCalendar(user)) {
        settings = { ...settings, calendar_notifications_enabled: false, calendar_notification_types: [] };
      } else if (!hasSettings && !settings.calendar_notification_types.length) {
        settings = {
          ...settings,
          calendar_notification_types: eventTypeOptions
            .filter((option) => option.id.trim().toLowerCase() !== 'ferien' && option.label.trim().toLowerCase() !== 'ferien')
            .map((option) => option.id),
        };
      }
    } catch (cause) {
      dependencies.logError?.(cause);
      classOptions = [];
      teacherOptions = [];
      subjectOptionsByClass = {};
      selectedClasses = [user.class_name];
      selectedTeachers = [];
      selectedSubjectsByClass = {};
      settings = defaultNotifySettings();
      eventTypeOptions = [];
      error ??= `Kursliste konnte nicht geladen werden: ${exceptionText(cause)}`;
    }
    await credentialsTask;
    if (asJson) {
      jsonResponse(response, {
        user: { username: user.username, className: user.class_name, vpOnly: user.vp_only, features: user.features },
        classOptions,
        selectedClasses,
        subjectOptionsByClass,
        selectedSubjectsByClass: jsonSafe(selectedSubjectsByClass),
        teacherOptions,
        selectedTeachers,
        settings,
        eventTypeOptions,
        ntfy: {
          publicUrl: userNtfyUrl(env, session.user.username),
          topic: user.ntfy_topic,
          username: user.ntfy_username,
          password: user.ntfy_password,
        },
        csrfToken: session.csrf_token,
        ...result,
        error: error ?? null,
      });
      return;
    }
    await sendHtml(response, request, pages.renderSubscriptions({
      user,
      class_options: classOptions,
      selected_classes: selectedClasses,
      subject_options_by_class: subjectOptionsByClass,
      selected_subjects_by_class: selectedSubjectsByClass,
      settings,
      event_type_options: eventTypeOptions,
      csrf_token: session.csrf_token,
      ntfy_public_url: userNtfyUrl(env, session.user.username),
      ...result,
      error,
      teacher_options: teacherOptions,
      selected_teachers: selectedTeachers,
      ...userNavFlags(session),
      ...await getAdminFlags(request, session),
    }));
  };

  const handleGet = async (request: Request, response: Response): Promise<void> => {
    const pathname = request.path;
    const query = parseQuery(request.url.slice(request.url.indexOf('?') + 1));
    if (pathname === '/api/check') {
      const username = first(query, 'username').trim();
      if (!username) {
        jsonResponse(response, { exists: false });
        return;
      }
      try {
        const [, requiresPin] = await store.getLoginIdentity(username);
        jsonResponse(response, {
          exists: true,
          available: false,
          requiresPin,
          blocked: false,
          status: 'VP_ONLY',
        });
      } catch (error) {
        if (!isValueError(error)) throw error;
        jsonResponse(response, { exists: false, available: true, requiresPin: false });
      }
      return;
    }
    if (pathname === '/api/login-lock') {
      jsonResponse(response, { retryAfter: await store.ipLockRemainingSeconds(getClientIp(request)) });
      return;
    }
    if (sensitivePath(pathname)) {
      errorResponse(response, 404, 'Not Found');
      return;
    }
    if (pathname === '/info') {
      await sendHtml(response, request, pages.renderLegalPage({ info: true }));
      return;
    }
    if (pathname === '/datenschutz' || pathname === '/impressum') {
      await sendHtml(response, request, pages.renderLegalPage({ imprint: pathname === '/impressum' }));
      return;
    }
    if (VP_ASSETS.has(pathname)) {
      const file = join(rootDir, pathname.slice(1));
      if (existsSync(file)) {
        const payload = readFileSync(file);
        response.status(200).set({
          'Content-Type': pathname.endsWith('.png') ? 'image/png' : 'image/webp',
          'Content-Length': String(payload.length),
          'Cache-Control': 'public, max-age=86400',
        }).send(payload);
        return;
      }
    }
    if (pathname === '/api/session-status') {
      const session = await getSession(request);
      if (session) jsonResponse(response, { username: session.user.username });
      else sendUnauthorized(response);
      return;
    }
    if (pathname === '/api/session') {
      const session = await getSession(request);
      if (session) jsonResponse(response, { user: { username: session.user.username, vpOnly: session.user.vp_only, features: session.user.features } });
      else sendUnauthorized(response);
      return;
    }
    if (pathname === '/api/legal') {
      jsonResponse(response, { supportMail: (env.SUPPORT_MAIL ?? '').trim() || 'support@calle.de' });
      return;
    }
    if (pathname === '/api/react/login-lock') {
      jsonResponse(response, { retryAfter: await store.ipLockRemainingSeconds(getClientIp(request)) });
      return;
    }
    if (pathname === '/login') {
      const pathUsername = (request as VPRequest).vpPathUsername;
      if (response.locals.vpPathPrefix) {
        redirectToSharedLogin(response, pathUsername);
        return;
      }
      const session = await getSession(request);
      if (session) sendRedirect(response, '/');
      else {
        const remaining = await store.ipLockRemainingSeconds(getClientIp(request));
        await sendHtml(response, request, pages.renderLogin({ locked_seconds: remaining }));
      }
      return;
    }

    const session = await getSession(request);
    if (!session) {
      if (pathname.startsWith('/api/react/')) {
        jsonResponse(response, { error: 'Anmeldung erforderlich.' }, 401);
        return;
      }
      const pathUsername = (request as VPRequest).vpPathUsername;
      if (pathUsername) {
        redirectToSharedLogin(response, pathUsername);
      } else {
        sendRedirect(response, '/login');
      }
      return;
    }
    if (session.user.must_change_pin) {
      if (pathname.startsWith('/api/react/')) {
        jsonResponse(response, {
          error: 'Bitte ändere zuerst deine PIN.',
          mustChangePin: true,
          csrfToken: session.csrf_token,
          user: { username: session.user.username, className: session.user.class_name, vpOnly: session.user.vp_only, features: session.user.features },
        }, 428);
        return;
      }
      await sendHtml(response, request, pages.renderRequiredPin(session));
      return;
    }
    const requiredFeature = requiredGetFeature(pathname);
    if (requiredFeature && session.user.features && !session.user.features[requiredFeature]) {
      denyFeature(response, pathname.startsWith('/api/react/'));
      return;
    }
    if (['/api/react/plan', '/api/react/teacher', '/api/react/rooms'].includes(pathname)) {
      const roomSchedule = pathname === '/api/react/rooms'
        && first(query, 'frei') !== '1' && !Object.hasOwn(query, 'datum');
      if (pathname !== '/api/react/rooms' || roomSchedule) {
        await data.refreshSchoolWeeks?.();
        if (data.schoolWeek) {
          const weekValue = first(query, 'woche');
          const requested = weekValue ? parseWeek(weekValue) : defaultInstructionalWeekStart(data, new Date(), freeRoomHourEnds, timeZone);
          query.woche = [formatWeek(await data.schoolWeek(requested))];
        }
      }
    }
    if (pathname === '/api/react/session') {
      const courseColors = canUseCalendar(session.user) && store.getCalendarCourseColors
        ? await store.getCalendarCourseColors(session.user.username)
        : null;
      jsonResponse(response, {
        user: {
          username: session.user.username,
          className: session.user.class_name,
          vpOnly: session.user.vp_only,
          features: session.user.features,
          displayPreferences: { vpBlockMode: session.user.vp_block_mode ?? true, vpShowTimes: session.user.vp_show_times ?? false, ...(session.user.vp_only ? { onboardingDone: session.user.onboarding_done === true } : {}) },
          ...(courseColors ? { courseColors } : {}),
        },
        csrfToken: session.csrf_token,
        infoAcknowledged: await store.infoAcknowledged(session.user.username),
      });
      return;
    }
    if (pathname === '/api/react/display-preferences') {
      jsonResponse(response, { displayPreferences: { vpBlockMode: session.user.vp_block_mode ?? true, vpShowTimes: session.user.vp_show_times ?? false, ...(session.user.vp_only ? { onboardingDone: session.user.onboarding_done === true } : {}) } });
      return;
    }
    if (pathname === '/api/react/plan') {
      await renderPlan(response, request, session, query, {}, true);
      return;
    }
    if (pathname === '/api/react/teacher') {
      await handleTeacher(request, response, session, query, true);
      return;
    }
    if (pathname === '/api/react/rooms') {
      await handleRooms(request, response, session, query, true);
      return;
    }
    if (pathname === '/api/react/subscriptions') {
      await renderSubscriptions(response, request, session, {}, true);
      return;
    }
    if (['/', '/lehrer', '/raeume'].includes(pathname)) {
      await data.refreshSchoolWeeks?.();
      if (pathname === '/raeume' && (first(query, 'frei') === '1' || Object.hasOwn(query, 'datum'))) {
        const automaticSelection = defaultFreeRoomSelection(
          new Date(),
          data,
          freeRoomHourEnds,
          env.APP_TIMEZONE || 'Europe/Berlin',
        );
        const selectedDay = Object.hasOwn(query, 'datum')
          ? parseDate(first(query, 'datum'))
          : automaticSelection.date;
        const requestedHour = first(query, 'stunde');
        const selectedHour = requestedHour === undefined
          ? formatLocalDate(selectedDay) === formatLocalDate(automaticSelection.date) ? automaticSelection.hour : 1
          : parseHour(requestedHour);
        const canonical = queryString({
          frei: '1',
          datum: formatLocalDate(selectedDay),
          stunde: String(selectedHour),
        });
        if (request.url.slice(request.url.indexOf('?') + 1) !== canonical) {
          sendRedirect(response, `/raeume?${canonical}`);
          return;
        }
      }
      if (first(query, 'frei') !== '1' && !Object.hasOwn(query, 'datum') && data.schoolWeek) {
        const weekValue = first(query, 'woche');
        const requested = weekValue ? parseWeek(weekValue) : defaultInstructionalWeekStart(data, new Date(), freeRoomHourEnds, timeZone);
        const available = await data.schoolWeek(requested);
        if (available.getTime() !== requested.getTime()) {
          const target = { ...query, woche: [formatWeek(available)] };
          sendRedirect(response, `${pathname}?${queryString(target)}`);
          return;
        }
      }
    }
    if (pathname === '/pin-aendern' || pathname === '/vp-nutzer' || pathname === '/admin' || pathname.startsWith('/admin/')) {
      sendRedirect(response, '/');
      return;
    }
    if (pathname === '/abos') {
      await renderSubscriptions(response, request, session);
      return;
    }
    if (pathname === '/api/plan-version') {
      const week = parseWeek(first(query, 'woche') || undefined);
      const plans = await data.getWeekPlansForPage(week);
      jsonResponse(response, { version: data.getWeekVersion(plans) });
      return;
    }
    if (pathname === '/api/room-version') {
      const date = parseDate(first(query, 'datum') || undefined);
      let plan: unknown = null;
      try { plan = await data.getRoomPlanForPage(date, { refresh: false }); } catch { plan = null; }
      jsonResponse(response, { version: data.getRoomPlanVersion(plan, date), errorMessage: plan ? null : data.getRoomPlanError?.(date) ?? null });
      return;
    }
    if (pathname === '/raeume') {
      await handleRooms(request, response, session, query);
      return;
    }
    if (pathname === '/lehrer') {
      await handleTeacher(request, response, session, query);
      return;
    }
    if (pathname !== '/') {
      errorResponse(response, 404, 'Not Found');
      return;
    }
    await renderPlan(response, request, session, query);
  };

  const handleRooms = async (
    request: Request,
    response: Response,
    session: VPSession,
    query: QueryData,
    asJson = false,
  ) => {
    const adminFlags = await getAdminFlags(request, session);
    if (first(query, 'frei') !== '1' && !Object.hasOwn(query, 'datum')) {
      const week = parseWeek(first(query, 'woche') || undefined);
      const cookies = parseCookies(request.headers.cookie);
      const requestedRoom = first(query, 'raum') || cookies.selected_room || null;
      const room = requestedRoom;
      const blockMode = session.user.vp_block_mode ?? true;
      const headers = room ? [makeCookie('selected_room', room)] : [];
      const options = { block_mode: blockMode, logout_csrf_token: session.csrf_token, ...userNavFlags(session), ...adminFlags };
      let pageData: VPRoomSchedulePageData;
      try {
        pageData = data.loadRoomSchedulePageData
          ? await data.loadRoomSchedulePageData(week)
          : {
            weekPlans: await data.getWeekPlansForPage(week),
            nextWeekPlans: await data.getWeekPlansForPage(addDays(week, 7)),
            officialWeeklyPlans: await data.getOfficialWeeklyPlansForPage?.(week) ?? [],
            subjectCatalogPlans: catalogPlanList(await data.getSubjectCatalogPlans()),
          };
      } catch (cause) {
        pageData = { weekPlans: new Map<string, null>(), nextWeekPlans: new Map<string, null>() };
        if (asJson) {
          jsonResponse(response, {
            date: formatWeek(week),
            ...await adjacentWeeks(data, week),
            ...vpDayDefaults(),
            room,
            blockMode,
            weekPlans: jsonSafe(pageData.weekPlans),
            nextWeekPlans: jsonSafe(pageData.nextWeekPlans),
            availableRooms: [],
            version: data.getWeekVersion(pageData.weekPlans),
            errorMessage: `Beim Laden der Daten ist ein Fehler aufgetreten: ${exceptionText(cause)}`,
          }, 200, headers);
          return;
        }
        const html = await pages.renderRoomSchedulePage(week, room, {
          ...options,
          data: pageData,
          error_message: `Beim Laden der Daten ist ein Fehler aufgetreten: ${exceptionText(cause)}`,
        });
        await sendHtml(response, request, html, headers);
        return;
      }
      if (asJson) {
        const catalogPlans = (pageData.subjectCatalogPlans ?? []).flatMap(plan =>
          plan && typeof plan === 'object' ? [plan as TimetablePlan] : []);
        const availableRoomList = availableRooms(
          requireWeekPlans(pageData.weekPlans),
          requireWeekPlans(pageData.nextWeekPlans),
          ...(pageData.officialWeeklyPlans ?? []).map(requireWeekPlans),
          catalogPlans,
        );
        const effectiveRoom = room ?? availableRoomList[0] ?? null;
        jsonResponse(response, {
          date: formatWeek(week),
          ...await adjacentWeeks(data, week),
          ...vpDayDefaults(),
          room: effectiveRoom,
          blockMode,
          availableRooms: availableRoomList,
          weekPlans: jsonSafe(shapeRoomWeekPlans(pageData.weekPlans, effectiveRoom)),
          missingWeekData: pageData.missingWeekData ?? false,
          planVersion: data.getWeekVersion(pageData.weekPlans),
          csrfToken: session.csrf_token,
        }, 200, headers, { cacheControl: PRIVATE_PAYLOAD_CACHE_CONTROL, etag: true });
        return;
      }
      let html: string;
      try {
        html = await pages.renderRoomSchedulePage(week, room, { ...options, data: pageData });
      } catch (cause) {
        html = await pages.renderRoomSchedulePage(week, room, {
          ...options,
          data: pageData,
          error_message: `Beim Laden der Daten ist ein Fehler aufgetreten: ${exceptionText(cause)}`,
        });
      }
      await sendHtml(response, request, html, headers);
      return;
    }
    const requestedDate = first(query, 'datum');
    const automaticSelection = requestedDate ? null : defaultFreeRoomSelection(
      new Date(),
      data,
      freeRoomHourEnds,
      env.APP_TIMEZONE || 'Europe/Berlin',
    );
    let date = requestedDate ? parseDate(requestedDate) : automaticSelection!.date;
    const requestedHour = first(query, 'stunde');
    const hour = requestedHour ? parseHour(requestedHour) : automaticSelection?.hour ?? 1;
    if (!requestedDate && first(query, 'frei') !== '1' && first(query, 'woche')) date = parseWeek(first(query, 'woche'));
    try {
      const plan = await data.getRoomPlanForPage(date);
      const rawFreeRooms = plan == null ? null : await data.getFreeRooms(plan, date, hour);
      const freeRooms = numberList(rawFreeRooms);
      let freeRoomDetails: FreeRoomDetail[] | null = null;
      if (plan != null && freeRooms !== null) {
        const roomsByHour: Record<number, number[]> = { [hour]: freeRooms };
        if (planHasScheduleData(plan)) {
          for (let period = hour + 1; period <= 8; period += 1) {
            const rooms = numberList(await data.getFreeRooms(plan, date, period));
            if (rooms !== null) roomsByHour[period] = rooms;
          }
        }
        let nextLessonClass = session.user.class_name;
        let nextLessonFilter: LessonRoomFilter = {};
        try {
          if (session.user.vp_only) {
            const cookies = parseCookies(request.headers.cookie);
            nextLessonClass = cookies[selectedClassCookieName(session.user.username)]
              || cookies.selected_class
              || session.user.class_name;
            const [subjectSelections] = await store.getSubjectSelections(session.user.id, session.user.class_name);
            nextLessonFilter = { subjectKeys: subjectKeysForClass(subjectSelections, nextLessonClass) };
          } else {
            nextLessonFilter = { courseIds: await store.getCalendarCourseIds(session.user.username) };
          }
        } catch (cause) {
          dependencies.logError?.(cause);
        }
        freeRoomDetails = buildFreeRoomDetails({
          freeRoomsByHour: roomsByHour,
          selectedPeriod: hour,
          categories: roomCategories,
          nextLessonRooms: findClassLessonRoomsInPlan(plan, nextLessonClass, hour + 1, nextLessonFilter),
        });
      }
      const orderedFreeRooms = freeRoomDetails ? freeRoomDetails.map(detail => detail.room) : freeRooms;
      const roomPlanError = plan == null ? data.getRoomPlanError?.(date) ?? null : null;
      if (asJson) {
        jsonResponse(response, {
          date: formatLocalDate(date),
          hour,
          freeRooms: jsonSafe(orderedFreeRooms),
          freeRoomDetails: jsonSafe(freeRoomDetails),
          loading: plan == null && roomPlanError === null,
          planVersion: data.getRoomPlanVersion(plan, date),
          planDescription: plan == null ? null : data.describeRoomPlan?.(plan) ?? null,
          errorMessage: roomPlanError,
          csrfToken: session.csrf_token,
        }, 200, [], plan != null ? { cacheControl: PRIVATE_PAYLOAD_CACHE_CONTROL, etag: true } : undefined);
        return;
      }
      const html = await pages.renderRoomsPage(date, hour, orderedFreeRooms, {
        loading: plan == null,
        plan_version: data.getRoomPlanVersion(plan, date),
        plan_description: plan == null ? undefined : data.describeRoomPlan?.(plan),
        free_room_details: freeRoomDetails,
        logout_csrf_token: session.csrf_token,
        ...userNavFlags(session),
        ...adminFlags,
      });
      await sendHtml(response, request, html);
    } catch (cause) {
      if (asJson) {
        jsonResponse(response, {
          date: formatLocalDate(date),
          hour,
          freeRooms: null,
          freeRoomDetails: null,
          loading: false,
          planVersion: data.getRoomPlanVersion(null, date),
          errorMessage: `Beim Laden der Daten ist ein Fehler aufgetreten: ${exceptionText(cause)}`,
          csrfToken: session.csrf_token,
        });
        return;
      }
      const html = await pages.renderRoomsPage(date, hour, null, {
        error_message: `Beim Laden der Daten ist ein Fehler aufgetreten: ${exceptionText(cause)}`,
        plan_version: data.getRoomPlanVersion(null, date),
        logout_csrf_token: session.csrf_token,
        ...userNavFlags(session),
        ...adminFlags,
      });
      await sendHtml(response, request, html);
    }
  };

  const handleTeacher = async (
    request: Request,
    response: Response,
    session: VPSession,
    query: QueryData,
    asJson = false,
  ): Promise<void> => {
    const adminFlags = await getAdminFlags(request, session);
    const week = parseWeek(first(query, 'woche') || undefined);
    const cookies = parseCookies(request.headers.cookie);
    let teacher = first(query, 'lehrer') || cookies.selected_teacher || null;
    const blockMode = session.user.vp_block_mode ?? true;
    const headers: string[] = [];
    if (first(query, 'lehrer_clear') === '1') {
      headers.push(makeCookie('selected_teacher', '', { maxAge: 0 }));
      sendRedirect(response, `/lehrer?woche=${encodeURIComponent(formatWeek(week))}`, headers);
      return;
    }
    if (teacher) headers.push(makeCookie('selected_teacher', teacher));
    let pageData: VPTeacherPageData;
    try {
      pageData = data.loadTeacherPageData
        ? await data.loadTeacherPageData(week)
        : {
          weekPlans: await data.getWeekPlansForPage(week),
          nextWeekPlans: await data.getWeekPlansForPage(addDays(week, 7)),
          cataloguePlans: catalogPlanList(await data.getSubjectCatalogPlans()),
          normalWeekFor: data.getNormalWeekFor,
        };
    } catch (cause) {
      pageData = {
        weekPlans: new Map<string, null>(),
        nextWeekPlans: new Map<string, null>(),
      };
      if (asJson) {
        jsonResponse(response, {
          date: formatWeek(week),
          ...await adjacentWeeks(data, week),
          ...vpDayDefaults(),
          teacher,
          blockMode,
          weekPlans: jsonSafe(pageData.weekPlans),
          nextWeekPlans: jsonSafe(pageData.nextWeekPlans),
          availableTeachers: [],
          teacherLessons: {},
          version: data.getWeekVersion(pageData.weekPlans),
          errorMessage: `Beim Laden der Daten ist ein Fehler aufgetreten: ${exceptionText(cause)}`,
          csrfToken: session.csrf_token,
        }, 200, headers);
        return;
      }
      const html = await pages.renderTeacherPage(week, teacher, {
        block_mode: blockMode,
        logout_csrf_token: session.csrf_token,
        ...userNavFlags(session),
        ...adminFlags,
        data: pageData,
        error_message: `Beim Laden der Daten ist ein Fehler aufgetreten: ${exceptionText(cause)}`,
      });
      await sendHtml(response, request, html, headers);
      return;
    }
    if (asJson) {
      const catalog = planList(pageData.cataloguePlans ?? []);
      const normalWeekFor = (date: Date): WeekPlans | undefined => {
        const normal = pageData.normalWeekFor?.(date) ?? data.getNormalWeekFor?.(date);
        return normal == null ? undefined : requireWeekPlans(normal);
      };
      const availableTeachers = getAvailableTeachers(
        requireWeekPlans(pageData.weekPlans),
        [...plansInWeek(pageData.nextWeekPlans), ...catalog],
        normalWeekFor,
      );
      const effectiveTeacher = teacher ?? availableTeachers[0] ?? null;
      jsonResponse(response, {
        date: formatWeek(week),
        ...await adjacentWeeks(data, week),
        ...vpDayDefaults(),
        teacher: effectiveTeacher,
        blockMode,
        weekPlans: jsonSafe(shapeTeacherWeekPlans(pageData.weekPlans)),
        nextWeekPlans: jsonSafe(shapeTeacherWeekPlans(pageData.nextWeekPlans)),
        availableTeachers,
        teacherLessons: effectiveTeacher
          ? jsonSafe(collectTeacherLessons(
            requireWeekPlans(pageData.weekPlans),
            effectiveTeacher,
            normalWeekFor,
          ))
          : {},
        version: data.getWeekVersion(pageData.weekPlans),
        csrfToken: session.csrf_token,
        ...adminFlags,
      }, 200, headers, { cacheControl: PRIVATE_PAYLOAD_CACHE_CONTROL, etag: true });
      return;
    }
    const options = { block_mode: blockMode, logout_csrf_token: session.csrf_token, data: pageData, ...userNavFlags(session), ...adminFlags };
    try { await sendHtml(response, request, await pages.renderTeacherPage(week, teacher, options), headers); }
    catch (cause) {
      await sendHtml(response, request, pages.renderTeacherPage(week, teacher, {
        ...options,
        error_message: `Beim Laden der Daten ist ein Fehler aufgetreten: ${exceptionText(cause)}`,
      }), headers);
    }
  };

  const handleLoginPost = async (
    request: Request,
    response: Response,
    dataForm: FormData,
  ): Promise<void> => {
    if (!isSameOriginLoginRequest(request, env)) {
      errorResponse(response, 403, 'Ungültige Herkunft der Anfrage.');
      return;
    }
    const stages = dataForm.stage ?? [];
    const stage = stages.includes('restart') ? 'restart' : first(dataForm, 'stage');
    const username = first(dataForm, 'username').trim();
    const pathUsername = (request as VPRequest).vpPathUsername;
    if (pathUsername && stage !== 'restart' && username.toLowerCase() !== pathUsername.toLowerCase()) {
      errorResponse(response, 404, 'Not Found');
      return;
    }
    if (stage === 'restart') {
      const remaining = await store.ipLockRemainingSeconds(getClientIp(request));
      await sendHtml(response, request, pages.renderLogin({ username, locked_seconds: remaining }));
      return;
    }
    if (stage === 'username') {
      const loginIp = getClientIp(request);
      try {
        const remaining = await store.ipLockRemainingSeconds(loginIp);
        if (remaining) throw makeLockError(remaining);
      } catch (error) {
        if (!lockError(error)) throw error;
        await sendHtml(response, request, pages.renderLogin({ error: error.message, username, locked_seconds: error.remaining_seconds }));
        return;
      }
      let resolvedUsername: string;
      let requiresPin: boolean;
      try { [resolvedUsername, requiresPin] = await store.getLoginIdentity(username); }
      catch (error) {
        if (!isValueError(error)) throw error;
        await store.recordFailedLoginAttempt(username, loginIp);
        const remaining = await store.ipLockRemainingSeconds(loginIp);
        if (remaining) await sendHtml(response, request, pages.renderLogin({ error: 'Zu viele Fehlversuche', username, locked_seconds: remaining }));
        else await sendHtml(response, request, pages.renderLogin({ error: 'Dieser Benutzername existiert nicht.', username }));
        return;
      }
      if (!requiresPin) {
        const user = await store.authenticate(resolvedUsername, '', getClientIp(request));
        if (!user) {
          await sendHtml(response, request, pages.renderLogin({ error: 'Anmeldung momentan nicht möglich.', username: resolvedUsername }));
          return;
        }
        const [token] = await store.createSession(user.id);
        sendRedirect(response, '/', sessionCookieHeaders(token, SESSION_MAX_AGE_SECONDS, env));
        return;
      }
      await sendHtml(response, request, pages.renderLogin({ username: resolvedUsername, pin_step: true }));
      return;
    }
    const pin = first(dataForm, 'pin');
    const loginIp = getClientIp(request);
    try {
      const remaining = await store.ipLockRemainingSeconds(loginIp);
      if (remaining) throw makeLockError(remaining);
    } catch (error) {
      if (!lockError(error)) throw error;
      await sendHtml(response, request, pages.renderLogin({ error: error.message, username, pin_step: true, locked_seconds: error.remaining_seconds }));
      return;
    }
    if (!/^[0-9]{4}$/.test(pin)) {
      await store.recordFailedLoginAttempt(username, loginIp);
      const remaining = await store.ipLockRemainingSeconds(loginIp);
      if (remaining) await sendHtml(response, request, pages.renderLogin({ error: 'Zu viele Fehlversuche', username, pin_step: true, locked_seconds: remaining }));
      else await sendHtml(response, request, pages.renderLogin({ error: 'Die PIN muss aus genau vier Ziffern.', username, pin_step: true }));
      return;
    }
    let user: VPUser | null;
    try { user = await store.authenticate(username, pin, loginIp); }
    catch (error) {
      if (!lockError(error)) throw error;
      await sendHtml(response, request, pages.renderLogin({ error: error.message, username, pin_step: true, locked_seconds: error.remaining_seconds }));
      return;
    }
    if (!user) {
      await sendHtml(response, request, pages.renderLogin({ error: 'PIN falsch.', username, pin_step: true }));
      return;
    }
    const [token] = await store.createSession(user.id);
    sendRedirect(response, '/', sessionCookieHeaders(token, SESSION_MAX_AGE_SECONDS, env));
  };

  const handleReactLoginPost = async (
    request: Request,
    response: Response,
    dataForm: FormData,
  ): Promise<void> => {
    const stage = first(dataForm, 'stage');
    const username = first(dataForm, 'username').trim();
    const pathUsername = (request as VPRequest).vpPathUsername;
    const loginIp = getClientIp(request);
    if (!isSameOriginLoginRequest(request, env)) {
      jsonResponse(response, { error: 'Ungültige Herkunft der Anfrage.' }, 403);
      return;
    }
    if (!pathUsername || username.toLowerCase() !== pathUsername.toLowerCase()) {
      jsonResponse(response, { error: 'Not Found' }, 404);
      return;
    }
    if (stage === 'restart') {
      jsonResponse(response, { username, needsPin: false });
      return;
    }
    const reject = (message: string, status: number, retryAfter?: number) => {
      jsonResponse(response, { error: message, retryAfter }, status);
    };
    const retryAfter = await store.ipLockRemainingSeconds(loginIp);
    if (retryAfter) {
      reject('Zu viele Fehlversuche', 429, retryAfter);
      return;
    }
    if (stage === 'username') {
      if (!username) {
        reject('Bitte gib deinen Benutzernamen ein.', 400);
        return;
      }
      let resolvedUsername: string;
      let requiresPin: boolean;
      try {
        [resolvedUsername, requiresPin] = await store.getLoginIdentity(username);
      } catch (error) {
        if (!isValueError(error)) throw error;
        await store.recordFailedLoginAttempt(username, loginIp);
        const remaining = await store.ipLockRemainingSeconds(loginIp);
        reject(remaining ? 'Zu viele Fehlversuche' : 'Dieser Benutzername existiert nicht.', remaining ? 429 : 404, remaining || undefined);
        return;
      }
      if (resolvedUsername.toLowerCase() !== pathUsername.toLowerCase()) {
        reject('Not Found', 404);
        return;
      }
      if (requiresPin) {
        jsonResponse(response, { username: resolvedUsername, needsPin: true });
        return;
      }
      const user = await store.authenticate(resolvedUsername, '', loginIp);
      if (!user) {
        reject('Anmeldung momentan nicht möglich.', 401);
        return;
      }
      const [token, csrfToken] = await store.createSession(user.id);
      const infoAcknowledged = await store.infoAcknowledged(user.username);
      jsonResponse(response, {
        user: {
          username: user.username,
          className: user.class_name,
          vpOnly: user.vp_only,
          mustChangePin: user.must_change_pin,
          features: await resolveFeaturesForUser(user),
        },
        csrfToken,
        infoAcknowledged,
      }, 200, sessionCookieHeaders(token, SESSION_MAX_AGE_SECONDS, env));
      return;
    }
    if (stage !== 'pin') {
      reject('Ungültiger Anmeldeschritt.', 400);
      return;
    }
    const pin = first(dataForm, 'pin');
    if (!/^[0-9]{4}$/.test(pin)) {
      await store.recordFailedLoginAttempt(username, loginIp);
      const remaining = await store.ipLockRemainingSeconds(loginIp);
      reject(remaining ? 'Zu viele Fehlversuche' : 'Die PIN muss aus genau vier Ziffern bestehen.', remaining ? 429 : 400, remaining || undefined);
      return;
    }
    let user: VPUser | null;
    try {
      user = await store.authenticate(username, pin, loginIp);
    } catch (error) {
      if (!lockError(error)) throw error;
      reject(error.message, 429, error.remaining_seconds);
      return;
    }
    if (!user) {
      reject('PIN falsch.', 401);
      return;
    }
    const [token, csrfToken] = await store.createSession(user.id);
    const infoAcknowledged = await store.infoAcknowledged(user.username);
    jsonResponse(response, {
      user: {
        username: user.username,
        className: user.class_name,
        vpOnly: user.vp_only,
        mustChangePin: user.must_change_pin,
        features: await resolveFeaturesForUser(user),
      },
      csrfToken,
      infoAcknowledged,
    }, 200, sessionCookieHeaders(token, SESSION_MAX_AGE_SECONDS, env));
  };

  const handleApiLogin = async (request: Request, response: Response, dataForm: FormData): Promise<void> => {
    const username = first(dataForm, 'username').trim();
    const pin = first(dataForm, 'pin');
    const pathUsername = (request as VPRequest).vpPathUsername;
    if (!isSameOriginLoginRequest(request, env)) {
      sendLoginApiError(response, 403, 'Ungültige Herkunft der Anfrage.');
      return;
    }
    if (!pathUsername || username.toLowerCase() !== pathUsername.toLowerCase()) {
      sendLoginApiError(response, 404, 'Not Found');
      return;
    }

    const loginIp = getClientIp(request);
    const lockedSeconds = await store.ipLockRemainingSeconds(loginIp);
    if (lockedSeconds) {
      sendLoginApiError(response, 429, 'Zu viele Fehlversuche', lockedSeconds);
      return;
    }

    let resolvedUsername: string;
    let requiresPin: boolean;
    try {
      [resolvedUsername, requiresPin] = await store.getLoginIdentity(username);
    } catch (error) {
      if (!isValueError(error)) throw error;
      await store.recordFailedLoginAttempt(username, loginIp);
      sendLoginApiError(response, 401, 'Benutzername oder PIN ungültig.');
      return;
    }
    if (resolvedUsername.toLowerCase() !== pathUsername.toLowerCase()) {
      sendLoginApiError(response, 404, 'Not Found');
      return;
    }
    if ((requiresPin && !/^[0-9]{4}$/.test(pin)) || (!requiresPin && pin !== '' && !/^[0-9]{4}$/.test(pin))) {
      await store.recordFailedLoginAttempt(resolvedUsername, loginIp);
      sendLoginApiError(response, 401, 'Benutzername oder PIN ungültig.');
      return;
    }

    let user: VPUser | null;
    try {
      user = await store.authenticate(resolvedUsername, pin, loginIp);
    } catch (error) {
      if (!lockError(error)) throw error;
      sendLoginApiError(response, 429, error.message, error.remaining_seconds);
      return;
    }
    if (!user) {
      sendLoginApiError(response, 401, 'Benutzername oder PIN ungültig.');
      return;
    }

    const [token] = await store.createSession(user.id);
    for (const cookie of sessionCookieHeaders(token, SESSION_MAX_AGE_SECONDS, env)) {
      response.append('Set-Cookie', cookie);
    }
    response.status(200).set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    }).json({ user: { username: user.username, features: await resolveFeaturesForUser(user) } });
  };

  const handlePost = async (request: Request, response: Response, dataForm: FormData): Promise<void> => {
    const requestedPath = request.path;
    const reactApi = requestedPath.startsWith('/api/react/');
    const pathname = reactApi ? ({
      '/api/react/login': '/login',
      '/api/react/logout': '/logout',
      '/api/react/info/acknowledge': '/info/gelesen',
      '/api/react/pin': '/pin-aendern',
      '/api/react/display-preferences': '/vp-display-preferences',
      '/api/react/onboarding-done': '/onboarding-done',
      '/api/react/plan-filters': '/plan-filters',
      '/api/react/filter-preset': '/filter-preset',
      '/api/react/preset-colors': '/filter-preset',
      '/api/react/subscriptions': '/abos',
      '/api/react/subscriptions/test': '/abos/test',
    } as Record<string, string>)[requestedPath] : requestedPath;
    if (!pathname) {
      errorResponse(response, 404, 'Not Found');
      return;
    }
    if (sensitivePath(pathname)) {
      errorResponse(response, 404, 'Not Found');
      return;
    }
    if (pathname === '/login') {
      if (reactApi) {
        await handleReactLoginPost(request, response, dataForm);
        return;
      }
      await handleLoginPost(request, response, dataForm);
      return;
    }
    if (pathname === '/api/login') {
      await handleApiLogin(request, response, dataForm);
      return;
    }
    let session: VPSession | null = null;
    for (const token of sessionTokensFromCookieHeader(request.headers.cookie)) {
      session = await enrichSession(await store.getSession(token));
      if (session) break;
    }
    const pathUsername = (request as VPRequest).vpPathUsername;
    if (session && pathUsername && session.user.username.toLowerCase() !== pathUsername.toLowerCase()) {
      errorResponse(response, 404, 'Not Found');
      return;
    }
    if (!session) {
      if (reactApi) {
        jsonResponse(response, { error: 'Anmeldung erforderlich.' }, 401);
        return;
      }
      sendRedirect(response, '/login');
      return;
    }
    if (!csrfMatches(session.csrf_token, first(dataForm, 'csrf_token'))) {
      if (reactApi) {
        jsonResponse(response, { error: 'Ungültige Sicherheitsprüfung.' }, 403);
        return;
      }
      errorResponse(response, 403, 'Ungültige Sicherheitsprüfung');
      return;
    }
    if (pathname === '/vp-display-preferences') {
      if (!session.user.vp_only) {
        errorResponse(response, 403, 'Diese Einstellung wird über dein Benutzerprofil gespeichert.');
        return;
      }
      const preferences = {
        vpBlockMode: first(dataForm, 'vp_block_mode') === '1',
        vpShowTimes: first(dataForm, 'vp_show_times') === '1',
      };
      try {
        if (!store.saveVpDisplayPreferences) throw new Error('VP-Einstellungen können hier nicht gespeichert werden.');
        await store.saveVpDisplayPreferences(session.user.username, preferences);
        jsonResponse(response, { ok: true, displayPreferences: preferences });
      } catch (error) {
        const message = isValueError(error) ? error.message : 'VP-Einstellungen konnten nicht gespeichert werden.';
        jsonResponse(response, { error: message }, isValueError(error) ? 400 : 500);
      }
      return;
    }
    if (pathname === '/admin-mode/unlock') {
      if (session.user.must_change_pin) {
        errorResponse(response, 403, 'Bitte ändere zuerst deine PIN.');
        return;
      }
      if (!await store.isAdmin?.(session.user.username)) {
        errorResponse(response, 403, 'Keine Administratorberechtigung.');
        return;
      }
      const password = env.ADMIN_PANEL_PASSWORD ?? '';
      if (password.length < 12 || !env.APP_ENCRYPTION_KEY) {
        errorResponse(response, 503, 'Der Adminmodus ist nicht korrekt konfiguriert.');
        return;
      }
      const ip = getClientIp(request);
      const attemptKey = `${session.user.username.toLowerCase()}\u0000${ip}`;
      const now = Date.now();
      const attempt = failedAdminUnlocks.get(attemptKey);
      if (attempt && attempt.lockedUntil > now) {
        response.setHeader('Retry-After', String(Math.ceil((attempt.lockedUntil - now) / 1000)));
        errorResponse(response, 429, 'Zu viele Fehlversuche. Bitte später erneut versuchen.');
        return;
      }
      if (!adminPasswordMatches(first(dataForm, 'admin_password'), password)) {
        const failures = attempt && now - attempt.lastFailure < ADMIN_MODE_DURATION_MS ? attempt.failures + 1 : 1;
        failedAdminUnlocks.set(attemptKey, {
          failures,
          lastFailure: now,
          lockedUntil: failures >= 5 ? now + ADMIN_MODE_DURATION_MS : 0,
        });
        errorResponse(response, 401, 'Admin-Passwort falsch.');
        return;
      }
      failedAdminUnlocks.delete(attemptKey);
      const { token } = createAdminModeToken(session.user.username, env.APP_ENCRYPTION_KEY);
      redirect(response, '/', [
        adminModeCookie(token, cookieSecure(env)),
        clearAdminPlanPresetCookie(session.user.username, cookieSecure(env)),
      ]);
      return;
    }
    if (pathname === '/admin-mode/exit') {
      redirect(response, '/', [
        clearAdminModeCookie(cookieSecure(env)),
        clearAdminPlanPresetCookie(session.user.username, cookieSecure(env)),
      ]);
      return;
    }
    if (pathname === '/logout') {
      for (const token of sessionTokensFromCookieHeader(request.headers.cookie)) await store.deleteSession(token);
      await store.deleteUserSessions(session.user.username);
      if (reactApi) {
        jsonResponse(response, { ok: true }, 200, [
          ...sessionCookieHeaders('', 0, env),
          clearAdminModeCookie(cookieSecure(env)),
        ]);
        return;
      }
      redirectToSharedLogin(response, undefined, [...sessionCookieHeaders('', 0, env), clearAdminModeCookie(cookieSecure(env))]);
      return;
    }
    if (pathname === '/info/gelesen') {
      await store.acknowledgeInfo(session.user.username);
      if (reactApi) {
        jsonResponse(response, { ok: true });
        return;
      }
      sendRedirect(response, '/');
      return;
    }
    if (pathname === '/pin-aendern') {
      if (!session.user.vp_only && !session.user.must_change_pin) {
        errorResponse(response, 403, 'Nur VP-only-Nutzer können ihre PIN hier ändern.');
        return;
      }
      try {
        const pin = first(dataForm, 'pin');
        if (pin !== first(dataForm, 'pin_confirm')) throw new VPValueError('Die PIN-Wiederholung stimmt nicht überein.');
        if (session.user.vp_only) await store.changeVpOnlyPin(session.user.username, pin);
        else await store.setRequiredCalendarPin(session.user.username, pin);
        await store.deleteUserSessions(session.user.username);
        const [token] = await store.createSession(session.user.id);
        if (reactApi) {
          jsonResponse(response, { ok: true }, 200, sessionCookieHeaders(token, SESSION_MAX_AGE_SECONDS, env));
          return;
        }
        sendRedirect(response, '/', sessionCookieHeaders(token, SESSION_MAX_AGE_SECONDS, env));
      } catch (error) {
        const message = isValueError(error) ? error.message : 'PIN konnte nicht gespeichert werden. Bitte versuche es erneut.';
        if (reactApi) {
          jsonResponse(response, { error: message }, isValueError(error) ? 400 : 500);
          return;
        }
        if (session.user.must_change_pin) await sendHtml(response, request, pages.renderRequiredPin(session, message));
        else await renderPlan(response, request, session, {}, { pin_modal_error: message });
      }
      return;
    }
    if (session.user.must_change_pin && pathname !== '/info/gelesen') {
      if (reactApi) {
        jsonResponse(response, { error: 'Bitte ändere zuerst deine PIN.', mustChangePin: true }, 428);
        return;
      }
      sendRedirect(response, '/');
      return;
    }
    const requiredFeature = requiredPostFeature(pathname);
    if (requiredFeature && session.user.features && !session.user.features[requiredFeature]) {
      denyFeature(response, reactApi);
      return;
    }
    if (pathname === '/onboarding-done') {
      if (!session.user.vp_only) {
        jsonResponse(response, { error: 'Diese Aktion ist nur für VP-only-Konten verfügbar.' }, 403);
        return;
      }
      try {
        if (!store.saveVpDisplayPreferences) throw new Error('Einführung konnte nicht gespeichert werden.');
        await store.saveVpDisplayPreferences(session.user.username, {
          vpBlockMode: session.user.vp_block_mode ?? true,
          vpShowTimes: session.user.vp_show_times ?? false,
          onboardingDone: true,
        });
        jsonResponse(response, { ok: true });
      } catch (error) {
        const message = isValueError(error) ? error.message : 'Einführung konnte nicht gespeichert werden.';
        jsonResponse(response, { error: message }, isValueError(error) ? 400 : 500);
      }
      return;
    }
    if (reactApi && requestedPath === '/api/react/plan-filters') {
      const className = first(dataForm, 'class_name').trim();
      const subjectKeys = [...new Set(dataForm.subject_key ?? [])];
      const presetName = first(dataForm, 'preset_name').trim();
      if (!className || className.length > 64 || subjectKeys.length > 128 || subjectKeys.some(key => !key.startsWith('subject:') || key.length > 160)) {
        jsonResponse(response, { error: 'Ungültige Fachauswahl.' }, 400);
        return;
      }
      const catalog = await data.getSubjectCatalogPlansForPage?.() ?? await data.getSubjectCatalogPlans();
      const options = data.subjectOptions(catalog, className);
      const labelsByKey = new Map(options.map(option => [option.key, option.label]));
      if (!data.availableClasses(catalog).includes(className) || subjectKeys.some(key => !labelsByKey.has(key))) {
        jsonResponse(response, { error: 'Die Fachauswahl passt nicht zum aktuellen Stundenplan.' }, 400);
        return;
      }
      const selectedSubjects = subjectKeys.map(key => labelsByKey.get(key)!);
      const userKey = session.user.username.toLocaleLowerCase().replace(/[^\p{L}\p{N}_-]/gu, '') || 'user';
      const classKey = className.replace(/[^\p{L}\p{N}_-]/gu, '');
      const subjectCookie = `selected_subjects_${classKey}`;
      const presetCookie = selectedPlanPresetCookieName(session.user.username);
      const classCookies = [
        makeCookie(`selected_class_${userKey}`, className),
        makeCookie('selected_class', className),
        makeCookie(subjectCookie, joinCookieList(selectedSubjects)),
      ];
      if (presetName) {
        if (presetName.length > 32) {
          jsonResponse(response, { error: 'Das Filter-Preset ist ungültig.' }, 400);
          return;
        }
        const saved = await store.getSavedPlanFilters(session.user.id);
        const preset = saved.find(filter => filter.name.toLocaleLowerCase('de') === presetName.toLocaleLowerCase('de'));
        if (!preset) {
          jsonResponse(response, { error: 'Das Filter-Preset wurde nicht gefunden.' }, 404);
          return;
        }
        if (preset.class_name !== className) {
          jsonResponse(response, { error: 'Die Klasse passt nicht zum aktiven Filter-Preset.' }, 400);
          return;
        }
        await store.savePlanFilter(session.user.id, {
          name: preset.name,
          class_name: className,
          subject_keys: subjectKeys,
          ...(preset.subject_colors && Object.keys(preset.subject_colors).length ? { subject_colors: preset.subject_colors } : {}),
        });
        const updated = await store.getSavedPlanFilters(session.user.id);
        jsonResponse(response, {
          ok: true,
          activePresetName: preset.name,
          selectedSubjects,
          savedFilters: serializePlanFilters(updated),
        }, 200, [makeCookie(presetCookie, preset.name), ...classCookies]);
        return;
      }
      const [stored] = await store.getSubjectSelections(session.user.id, session.user.class_name);
      stored[className] = new Set(subjectKeys);
      await store.replaceSubjects(session.user.id, stored);
      const preserveCourses = first(dataForm, 'preserve_courses') === '1';
      if (canUseCalendar(session.user) && !preserveCourses) {
        await store.replaceCalendarCourseIds(session.user.username, new Set(subjectKeys.map(key => removePrefix(key, 'subject:'))));
      }
      const keepPreset = first(dataForm, 'keep_preset') === '1';
      jsonResponse(response, { ok: true, activePresetName: presetName || null, selectedSubjects }, 200, [
        ...(keepPreset ? [] : [makeCookie(presetCookie, '', { maxAge: 0 })]),
        ...classCookies,
      ]);
      return;
    }
    if (reactApi && requestedPath === '/api/react/filter-preset') {
      const intent = first(dataForm, 'intent');
      const presetName = first(dataForm, 'preset_name').trim();
      const className = first(dataForm, 'class_name').trim();
      const catalog = await data.getSubjectCatalogPlansForPage?.() ?? await data.getSubjectCatalogPlans();
      const availableClasses = new Set(data.availableClasses(catalog));
      const userKey = session.user.username.toLocaleLowerCase().replace(/[^\p{L}\p{N}_-]/gu, '') || 'user';
      const presetCookie = selectedPlanPresetCookieName(session.user.username);
      const adminFlags = await getAdminFlags(request, session);
      const adminMode = adminFlags.admin_mode;
      const activePresetCookie = adminMode ? adminPlanPresetCookieName(session.user.username) : presetCookie;
      const activePresetSetCookie = (value: string) => adminMode
        ? makeCookie(adminPlanPresetCookieName(session.user.username), value)
        : makeCookie(presetCookie, value);
      const classCookie = `selected_class_${userKey}`;
      const subjectCookieFor = (name: string) => `selected_subjects_${name.replace(/[^\p{L}\p{N}_-]/gu, '')}`;
      const standardColorsFor = async (targetClass: string | null) => session && targetClass && store.getStandardPlanColors
        ? await store.getStandardPlanColors(session.user.id, targetClass)
        : {};
      const subjectSelectionForClass = async (targetClass: string): Promise<string[]> => {
        const optionsByKey = new Map(data.subjectOptions(catalog, targetClass).map(option => [option.key, option.label]));
        const [stored, hasStored] = await store.getSubjectSelections(session!.user.id, session!.user.class_name);
        let keys: Set<string>;
        if (hasStored) keys = new Set([...(stored[targetClass] ?? [])].filter(key => optionsByKey.has(key)));
        else keys = new Set([...(await store.getCalendarCourseIds(session!.user.username))].map(key => data.subjectKey(key)).filter(key => optionsByKey.has(key)));
        return [...keys].flatMap(key => optionsByKey.has(key) ? [optionsByKey.get(key)!] : []);
      };
      if (intent === 'save') {
        if (!presetName || presetName.length > 32) {
          jsonResponse(response, { error: 'Der Preset-Name muss zwischen 1 und 32 Zeichen lang sein.' }, 400);
          return;
        }
        if (presetName.toLocaleLowerCase('de') === 'standard' || presetName === ALL_PLAN_PRESET_NAME) {
          jsonResponse(response, { error: 'Der Name „Standard“ ist reserviert.' }, 400);
          return;
        }
        if (!availableClasses.has(className)) {
          jsonResponse(response, { error: 'Die ausgewählte Klasse ist im aktuellen Stundenplan nicht verfügbar.' }, 400);
          return;
        }
        const allowedKeys = new Set(data.subjectOptions(catalog, className).map(option => option.key));
        const subjectKeys = [...new Set(dataForm.subject_key ?? [])];
        if (subjectKeys.length > 128 || subjectKeys.some(key => !allowedKeys.has(key))) {
          jsonResponse(response, { error: 'Die Fachauswahl passt nicht zum aktuellen Stundenplan.' }, 400);
          return;
        }
        const saved = await store.getSavedPlanFilters(session.user.id);
        const existing = saved.find(filter => filter.name.toLocaleLowerCase('de') === presetName.toLocaleLowerCase('de'));
        const finalName = existing?.name ?? presetName;
        const parsedColors = parsePresetSubjectColorsField(first(dataForm, 'subject_colors'), allowedKeys);
        if (parsedColors === null) {
          jsonResponse(response, { error: 'Die Farben des Presets sind ungültig.' }, 400);
          return;
        }
        const subjectColors = parsedColors ?? existing?.subject_colors ?? {};
        await store.savePlanFilter(session.user.id, { name: finalName, class_name: className, subject_keys: subjectKeys, subject_colors: subjectColors });
        const updated = await store.getSavedPlanFilters(session.user.id);
        const optionsByKey = new Map(data.subjectOptions(catalog, className).map(option => [option.key, option.label]));
        const selectedSubjects = subjectKeys.flatMap(key => optionsByKey.has(key) ? [optionsByKey.get(key)!] : []);
        jsonResponse(response, {
          ok: true,
          activePresetName: finalName,
          selectedClass: className,
          selectedSubjects,
          savedFilters: serializePlanFilters(updated),
          standardColors: await standardColorsFor(className),
          filtersActive: true,
        }, 200, [
          activePresetSetCookie(finalName),
          makeCookie(classCookie, className),
          makeCookie('selected_class', className),
          makeCookie(subjectCookieFor(className), joinCookieList(selectedSubjects)),
        ]);
        return;
      }
      if (intent === 'update') {
        const originalName = first(dataForm, 'original_name').trim() || presetName;
        if (!presetName || presetName.length > 32 || !originalName || originalName.length > 32) {
          jsonResponse(response, { error: 'Der Preset-Name muss zwischen 1 und 32 Zeichen lang sein.' }, 400);
          return;
        }
        if (presetName.toLocaleLowerCase('de') === 'standard' || presetName === ALL_PLAN_PRESET_NAME) {
          jsonResponse(response, { error: 'Der Name „Standard“ ist reserviert.' }, 400);
          return;
        }
        if (!availableClasses.has(className)) {
          jsonResponse(response, { error: 'Die ausgewählte Klasse ist im aktuellen Stundenplan nicht verfügbar.' }, 400);
          return;
        }
        const allowedKeys = new Set(data.subjectOptions(catalog, className).map(option => option.key));
        const subjectKeys = [...new Set(dataForm.subject_key ?? [])];
        if (subjectKeys.length > 128 || subjectKeys.some(key => !allowedKeys.has(key))) {
          jsonResponse(response, { error: 'Die Fachauswahl passt nicht zum aktuellen Stundenplan.' }, 400);
          return;
        }
        const saved = await store.getSavedPlanFilters(session.user.id);
        const existing = saved.find(filter => filter.name.toLocaleLowerCase('de') === originalName.toLocaleLowerCase('de'));
        if (!existing) {
          jsonResponse(response, { error: 'Das Filter-Preset wurde nicht gefunden.' }, 404);
          return;
        }
        const conflict = saved.find(filter => filter.name !== existing.name && filter.name.toLocaleLowerCase('de') === presetName.toLocaleLowerCase('de'));
        if (conflict) {
          jsonResponse(response, { error: 'Ein Preset mit diesem Namen existiert schon.' }, 409);
          return;
        }
        const parsedColors = parsePresetSubjectColorsField(first(dataForm, 'subject_colors'), allowedKeys);
        if (parsedColors === null) {
          jsonResponse(response, { error: 'Die Farben des Presets sind ungültig.' }, 400);
          return;
        }
        const subjectColors = parsedColors ?? existing.subject_colors ?? {};
        if (existing.name !== presetName) await store.deletePlanFilter(session.user.id, existing.name);
        await store.savePlanFilter(session.user.id, { name: presetName, class_name: className, subject_keys: subjectKeys, subject_colors: subjectColors });
        const updated = await store.getSavedPlanFilters(session.user.id);
        const optionsByKey = new Map(data.subjectOptions(catalog, className).map(option => [option.key, option.label]));
        const selectedSubjects = subjectKeys.flatMap(key => optionsByKey.has(key) ? [optionsByKey.get(key)!] : []);
        const activeCookieValue = parseCookies(request.headers.cookie)[activePresetCookie];
        const isActivePreset = Boolean(activeCookieValue && activeCookieValue.toLocaleLowerCase('de') === originalName.toLocaleLowerCase('de'));
        const headersOut: string[] = [];
        if (isActivePreset) {
          headersOut.push(
            activePresetSetCookie(presetName),
            makeCookie(classCookie, className),
            makeCookie('selected_class', className),
            makeCookie(subjectCookieFor(className), joinCookieList(selectedSubjects)),
          );
        }
        jsonResponse(response, {
          ok: true,
          savedFilters: serializePlanFilters(updated),
          ...(isActivePreset ? {
            activePresetName: presetName,
            selectedClass: className,
            selectedSubjects,
            standardColors: await standardColorsFor(className),
            filtersActive: true,
          } : {}),
        }, 200, headersOut);
        return;
      }
      if (intent === 'delete') {
        if (!presetName || presetName.length > 32) {
          jsonResponse(response, { error: 'Das Preset ist ungültig.' }, 400);
          return;
        }
        const saved = await store.getSavedPlanFilters(session.user.id);
        const existing = saved.find(filter => filter.name.toLocaleLowerCase('de') === presetName.toLocaleLowerCase('de'));
        if (existing) await store.deletePlanFilter(session.user.id, existing.name);
        const updated = await store.getSavedPlanFilters(session.user.id);
        const currentPresetCookie = parseCookies(request.headers.cookie)[activePresetCookie];
        const deletedActivePreset = Boolean(existing && currentPresetCookie
          && currentPresetCookie.toLocaleLowerCase('de') === existing.name.toLocaleLowerCase('de'));
        const cookiesToSet: string[] = [];
        if (deletedActivePreset && existing) {
          cookiesToSet.push(adminMode
            ? clearAdminPlanPresetCookie(session.user.username, cookieSecure(env))
            : makeCookie(presetCookie, '', { maxAge: 0 }));
          cookiesToSet.push(makeCookie(subjectCookieFor(existing.class_name), '', { maxAge: 0 }));
        }
        jsonResponse(response, {
          ok: true,
          activePresetName: deletedActivePreset || currentPresetCookie === ADMIN_STANDARD_PLAN_PRESET_NAME ? null : currentPresetCookie ?? null,
          savedFilters: serializePlanFilters(updated),
          filtersActive: true,
        }, 200, cookiesToSet);
        return;
      }
      if (intent === 'class') {
        if (!className || className.length > 64 || !availableClasses.has(className)) {
          jsonResponse(response, { error: 'Die ausgewählte Klasse ist im aktuellen Stundenplan nicht verfügbar.' }, 400);
          return;
        }
        const saved = await store.getSavedPlanFilters(session.user.id);
        const currentPresetValue = parseCookies(request.headers.cookie)[activePresetCookie] ?? '';
        const keepAll = adminMode || currentPresetValue === ALL_PLAN_PRESET_NAME;
        const optionsByKey = new Map(data.subjectOptions(catalog, className).map(option => [option.key, option.label]));
        const classPresets = saved.filter(filter => filter.class_name === className);
        const uniquePreset = !keepAll && classPresets.length === 1 ? classPresets[0] : null;
        if (uniquePreset && uniquePreset.subject_keys.every(key => optionsByKey.has(key))) {
          const selectedSubjects = uniquePreset.subject_keys.map(key => optionsByKey.get(key)!);
          jsonResponse(response, {
            ok: true,
            activePresetName: uniquePreset.name,
            selectedClass: className,
            selectedSubjects,
            savedFilters: serializePlanFilters(saved),
            standardColors: await standardColorsFor(className),
            filtersActive: true,
          }, 200, [
            activePresetSetCookie(uniquePreset.name),
            makeCookie(classCookie, className),
            makeCookie('selected_class', className),
            makeCookie(subjectCookieFor(className), joinCookieList(selectedSubjects)),
          ]);
          return;
        }
        const selectedSubjects = await subjectSelectionForClass(className);
        jsonResponse(response, {
          ok: true,
          activePresetName: ALL_PLAN_PRESET_NAME,
          selectedClass: className,
          selectedSubjects,
          savedFilters: serializePlanFilters(saved),
          standardColors: await standardColorsFor(className),
          filtersActive: false,
        }, 200, [
          activePresetSetCookie(ALL_PLAN_PRESET_NAME),
          makeCookie(classCookie, className),
          makeCookie('selected_class', className),
          makeCookie(subjectCookieFor(className), joinCookieList(selectedSubjects)),
        ]);
        return;
      }
      if (intent === 'apply') {
        if (!presetName || presetName.length > 32) {
          jsonResponse(response, { error: 'Ungültige Filteraktion.' }, 400);
          return;
        }
        if (presetName === ALL_PLAN_PRESET_NAME) {
          let targetClass = className || session.user.class_name;
          if (!availableClasses.has(targetClass)) targetClass = data.availableClasses(catalog)[0] ?? session.user.class_name;
          const optionsByKey = new Map(data.subjectOptions(catalog, targetClass).map(option => [option.key, option.label]));
          const [stored, hasStored] = await store.getSubjectSelections(session.user.id, session.user.class_name);
          let keys: Set<string>;
          if (hasStored) keys = new Set([...(stored[targetClass] ?? [])].filter(key => optionsByKey.has(key)));
          else keys = new Set([...(await store.getCalendarCourseIds(session.user.username))].map(key => data.subjectKey(key)).filter(key => optionsByKey.has(key)));
          const selectedSubjects = [...keys].flatMap(key => optionsByKey.has(key) ? [optionsByKey.get(key)!] : []);
          jsonResponse(response, {
            ok: true,
            activePresetName: ALL_PLAN_PRESET_NAME,
            selectedClass: targetClass,
            selectedSubjects,
            savedFilters: serializePlanFilters(await store.getSavedPlanFilters(session.user.id)),
            standardColors: await standardColorsFor(targetClass),
            filtersActive: false,
          }, 200, [
            activePresetSetCookie(ALL_PLAN_PRESET_NAME),
            makeCookie(classCookie, targetClass),
            makeCookie('selected_class', targetClass),
            makeCookie(subjectCookieFor(targetClass), joinCookieList(selectedSubjects)),
          ]);
          return;
        }
        const saved = (await store.getSavedPlanFilters(session.user.id))
          .find(filter => filter.name.toLocaleLowerCase('de') === presetName.toLocaleLowerCase('de'));
        if (!saved) {
          jsonResponse(response, { error: 'Das Filter-Preset wurde nicht gefunden.' }, 404);
          return;
        }
        if (!availableClasses.has(saved.class_name)) {
          jsonResponse(response, { error: 'Die gespeicherte Klasse ist nicht mehr verfügbar. Bitte speichere das Filter-Preset erneut.' }, 409);
          return;
        }
        const optionsByKey = new Map(data.subjectOptions(catalog, saved.class_name).map(option => [option.key, option.label]));
        if (saved.subject_keys.some(key => !optionsByKey.has(key))) {
          jsonResponse(response, { error: 'Gespeicherte Fächer sind nicht mehr verfügbar. Bitte speichere das Filter-Preset erneut.' }, 409);
          return;
        }
        const selectedSubjects = saved.subject_keys.map(key => optionsByKey.get(key)!);
        jsonResponse(response, {
          ok: true,
          activePresetName: saved.name,
          selectedClass: saved.class_name,
          selectedSubjects,
          savedFilters: serializePlanFilters(await store.getSavedPlanFilters(session.user.id)),
          standardColors: await standardColorsFor(saved.class_name),
          filtersActive: true,
        }, 200, [
          activePresetSetCookie(saved.name),
          makeCookie(classCookie, saved.class_name),
          makeCookie('selected_class', saved.class_name),
          makeCookie(subjectCookieFor(saved.class_name), joinCookieList(selectedSubjects)),
        ]);
        return;
      }
      if (intent === 'standard') {
        const accountClass = session.user.class_name;
        const targetClass = availableClasses.has(accountClass)
          ? accountClass
          : resolveInitialClass(accountClass, data.availableClasses(catalog)) ?? data.availableClasses(catalog)[0] ?? accountClass;
        const optionsByKey = new Map(data.subjectOptions(catalog, targetClass).map(option => [option.key, option.label]));
        const [stored, hasStored] = await store.getSubjectSelections(session.user.id, session.user.class_name);
        let keys: Set<string>;
        if (hasStored) keys = new Set([...(stored[targetClass] ?? [])].filter(key => optionsByKey.has(key)));
        else keys = new Set([...(await store.getCalendarCourseIds(session.user.username))].map(key => data.subjectKey(key)).filter(key => optionsByKey.has(key)));
        const selectedSubjects = [...keys].flatMap(key => optionsByKey.has(key) ? [optionsByKey.get(key)!] : []);
        jsonResponse(response, {
          ok: true,
          activePresetName: null,
          selectedClass: targetClass,
          selectedSubjects,
          savedFilters: serializePlanFilters(await store.getSavedPlanFilters(session.user.id)),
          standardColors: await standardColorsFor(targetClass),
          filtersActive: true,
        }, 200, [
          adminMode
            ? makeCookie(adminPlanPresetCookieName(session.user.username), ADMIN_STANDARD_PLAN_PRESET_NAME)
            : makeCookie(presetCookie, '', { maxAge: 0 }),
          makeCookie(classCookie, targetClass),
          makeCookie('selected_class', targetClass),
          makeCookie(subjectCookieFor(targetClass), joinCookieList(selectedSubjects)),
        ]);
        return;
      }
      jsonResponse(response, { error: 'Ungültige Filteraktion.' }, 400);
      return;
    }
    if (reactApi && requestedPath === '/api/react/preset-colors') {
      const presetName = first(dataForm, 'preset_name').trim();
      const className = first(dataForm, 'class_name').trim();
      const rawColors = first(dataForm, 'colors');
      const catalog = await data.getSubjectCatalogPlansForPage?.() ?? await data.getSubjectCatalogPlans();
      const availableClasses = new Set(data.availableClasses(catalog));
      if (!rawColors || rawColors.length > 20_000) {
        jsonResponse(response, { error: 'Die Farben des Presets sind ungültig.' }, 400);
        return;
      }
      if (presetName) {
        if (presetName.length > 32) {
          jsonResponse(response, { error: 'Das Preset ist ungültig.' }, 400);
          return;
        }
        const saved = await store.getSavedPlanFilters(session.user.id);
        const existing = saved.find(filter => filter.name.toLocaleLowerCase('de') === presetName.toLocaleLowerCase('de'));
        if (!existing) {
          jsonResponse(response, { error: 'Das Filter-Preset wurde nicht gefunden.' }, 404);
          return;
        }
        const allowedKeys = new Set(data.subjectOptions(catalog, existing.class_name).map(option => option.key));
        const colors = parsePresetSubjectColorsField(rawColors, allowedKeys);
        if (!colors) {
          jsonResponse(response, { error: 'Die Farben des Presets sind ungültig.' }, 400);
          return;
        }
        await store.savePlanFilter(session.user.id, {
          name: existing.name,
          class_name: existing.class_name,
          subject_keys: existing.subject_keys,
          subject_colors: colors,
        });
        jsonResponse(response, {
          ok: true,
          savedFilters: serializePlanFilters(await store.getSavedPlanFilters(session.user.id)),
        });
        return;
      }
      if (!availableClasses.has(className)) {
        jsonResponse(response, { error: 'Die ausgewählte Klasse ist im aktuellen Stundenplan nicht verfügbar.' }, 400);
        return;
      }
      const allowedKeys = new Set(data.subjectOptions(catalog, className).map(option => option.key));
      const colors = parsePresetSubjectColorsField(rawColors, allowedKeys);
      if (!colors) {
        jsonResponse(response, { error: 'Die Farben des Presets sind ungültig.' }, 400);
        return;
      }
      if (!store.saveStandardPlanColors) {
        jsonResponse(response, { error: 'Farben können derzeit nicht gespeichert werden.' }, 503);
        return;
      }
      await store.saveStandardPlanColors(session.user.id, className, colors);
      jsonResponse(response, { ok: true, standardColors: colors });
      return;
    }
    if (pathname === '/filter-preset') {
      const week = parseWeek(first(dataForm, 'woche') || undefined);
      const className = first(dataForm, 'class_name').trim();
      const intent = first(dataForm, 'intent');
      const presetName = first(dataForm, 'preset_name').trim();
      const blockMode = first(dataForm, 'block_mode') === '1';
      const catalog = await data.getSubjectCatalogPlans();
      const availableClasses = new Set(data.availableClasses(catalog));
      const target = new URLSearchParams({ woche: formatWeek(week) });
      if (className) target.set('klasse', className);
      if (blockMode) target.set('block', '1');

      if (intent === 'save') {
        if (!presetName || presetName.length > 32) {
          errorResponse(response, 400, 'Der Preset-Name muss zwischen 1 und 32 Zeichen lang sein.');
          return;
        }
        if (!availableClasses.has(className)) {
          errorResponse(response, 400, 'Die ausgewählte Klasse ist im aktuellen Stundenplan nicht verfügbar.');
          return;
        }
        const allowedKeys = new Set(data.subjectOptions(catalog, className).map((option) => option.key));
        const subjectKeys = [...new Set(dataForm.subject_key ?? [])];
        if (subjectKeys.length > 128 || subjectKeys.some((key) => !allowedKeys.has(key))) {
          errorResponse(response, 400, 'Die Fachauswahl passt nicht zum aktuellen Stundenplan.');
          return;
        }
        await store.savePlanFilter(session.user.id, { name: presetName, class_name: className, subject_keys: subjectKeys });
        redirect(response, `/?${target.toString()}`);
        return;
      }

      if (intent === 'delete') {
        if (!presetName || presetName.length > 32) {
          errorResponse(response, 400, 'Das Preset ist ungültig.');
          return;
        }
        await store.deletePlanFilter(session.user.id, presetName);
        redirect(response, `/?${target.toString()}`);
        return;
      }

      if (intent !== 'apply' || !presetName || presetName.length > 32) {
        errorResponse(response, 400, 'Ungültige Filteraktion.');
        return;
      }
      const saved = (await store.getSavedPlanFilters(session.user.id))
        .find(filter => filter.name.toLocaleLowerCase() === presetName.toLocaleLowerCase());
      if (!saved) {
        redirect(response, `/?${target.toString()}`);
        return;
      }
      if (!availableClasses.has(saved.class_name)) {
        errorResponse(response, 409, 'Die gespeicherte Klasse ist nicht mehr verfügbar. Bitte speichere den Filter erneut.');
        return;
      }
      const subjectOptions = data.subjectOptions(catalog, saved.class_name);
      const labelsByKey = new Map(subjectOptions.map((option) => [option.key, option.label]));
      if (saved.subject_keys.some((key) => !labelsByKey.has(key))) {
        errorResponse(response, 409, 'Gespeicherte Fächer sind nicht mehr verfügbar. Bitte speichere den Filter erneut.');
        return;
      }
      target.set('klasse', saved.class_name);
      for (const key of saved.subject_keys) target.append('fach', labelsByKey.get(key)!);
      redirect(response, `/?${target.toString()}`);
      return;
    }
    if (pathname === '/abos/test') {
      try {
        await notifier.sendUserTest(session.user);
        if (reactApi) {
          jsonResponse(response, { ok: true, testSent: true });
          return;
        }
        await renderSubscriptions(response, request, session, { test_sent: true });
      } catch (error) {
        const message = errorStatus(error) === 429
          ? 'ntfy begrenzt gerade die Anfragen (HTTP 429). Bitte versuche es später erneut.'
          : 'Die Testbenachrichtigung konnte nicht gesendet werden. Prüfe die ntfy-Verbindung.';
        if (reactApi) {
          jsonResponse(response, { error: message }, 502);
          return;
        }
        await renderSubscriptions(response, request, session, { error: message });
      }
      return;
    }
    if (pathname === '/abos') {
      try {
        const catalog = await data.getSubjectCatalogPlans();
        const availableClasses = new Set(data.availableClasses(catalog));
        const availableTeachers = new Set(data.availableTeachers(catalog));
        const selectedClasses = new Set(dataForm.class_name ?? []);
        if ([...selectedClasses].some((value) => !availableClasses.has(value))) {
          throw new Error('Die Klassenauswahl passt nicht zum aktuellen Stundenplan.');
        }
        const subjectSelections: Record<string, Set<string>> = {};
        for (const className of selectedClasses) {
          const allowed = new Set(data.subjectOptions(catalog, className).map((option) => option.key));
          const selected = new Set(dataForm[subjectFieldName(className)] ?? []);
          if ([...selected].some((value) => !allowed.has(value))) {
            throw new Error(`Die Fachauswahl für Klasse ${className} passt nicht zum aktuellen Stundenplan.`);
          }
          subjectSelections[className] = selected;
        }
        const selectedTeachers = new Set(dataForm.teacher_name ?? []);
        if ([...selectedTeachers].some((value) => !availableTeachers.has(value))) {
          throw new Error('Die Lehrerauswahl passt nicht zum aktuellen Stundenplan.');
        }
        if (!selectedClasses.size && !selectedTeachers.size) throw new Error('Bitte wähle mindestens eine Klasse oder Lehrkraft aus.');
        let lessonTimes = (dataForm.lesson_notification_time ?? []).map((value) => value.trim()).filter(Boolean);
        if (!lessonTimes.length) lessonTimes = splitTimeList(first(dataForm, 'lesson_notification_times'));
        if (!lessonTimes.length) throw new Error('Bitte hinterlege mindestens eine Uhrzeit für Stundenbenachrichtigungen.');

        const eventTypeOptions = !canUseCalendar(session.user) ? [] : await store.getCalendarEventTypes(session.user.username);
        let selectedEventTypes: string[] = [];
        let categoryTimes: Record<string, string> = {};
        let categoryDays: Record<string, number> = {};
        let calendarNotificationsEnabled = false;
        if (canUseCalendar(session.user)) {
          const allowed = new Set(eventTypeOptions.map((option) => option.id));
          selectedEventTypes = [...new Set(dataForm.calendar_event_type ?? [])];
          if (selectedEventTypes.some((type) => !allowed.has(type))) throw new Error('Die ausgewählten Kalender-Kategorien sind ungültig.');
          categoryTimes = Object.fromEntries(eventTypeOptions.map((option) => [
            option.id,
            first(dataForm, `calendar_notification_time__${quoteComponent(option.id)}`).trim() || '16:00',
          ]));
          categoryDays = Object.fromEntries(eventTypeOptions.map((option) => [
            option.id,
            parseInteger(first(dataForm, `calendar_notification_days_before__${quoteComponent(option.id)}`, '1')),
          ]));
          calendarNotificationsEnabled = first(dataForm, 'calendar_notifications_enabled') === 'on';
        }
        const settings: NotifySettings = {
          lesson_notifications_enabled: first(dataForm, 'lesson_notifications_enabled') === 'on',
          lesson_notification_times: lessonTimes,
          daily_summary_day_before: first(dataForm, 'daily_summary_day_before') === 'on',
          calendar_notifications_enabled: calendarNotificationsEnabled,
          calendar_notification_time: first(dataForm, 'calendar_notification_time').trim() || '16:00',
          calendar_notification_times: categoryTimes,
          calendar_notification_days_before: parseInteger(first(dataForm, 'calendar_notification_days_before', '1')),
          calendar_notification_days_before_by_type: categoryDays,
          calendar_notification_types: selectedEventTypes,
        };
        if (settings.calendar_notifications_enabled && !settings.calendar_notification_types.length) {
          throw new Error('Bitte wähle mindestens eine Kalender-Kategorie aus.');
        }
        await store.saveSubscriptionPreferences(session.user.id, selectedClasses, subjectSelections, settings, selectedTeachers);
        if (reactApi) {
          jsonResponse(response, { ok: true, saved: true });
          return;
        }
        await renderSubscriptions(response, request, session, { saved: true });
      } catch (error) {
        if (reactApi) {
          jsonResponse(response, { error: exceptionText(error) }, 400);
          return;
        }
        await renderSubscriptions(response, request, session, { error: exceptionText(error) });
      }
      return;
    }
    errorResponse(response, 404, 'Not Found');
  };

  const unsupportedMethod: express.RequestHandler = (request, response) => {
    errorResponse(response, 501, `Unsupported method ('${request.method}')`);
  };
  app.head('*', unsupportedMethod);
  app.get('*', (request, response, next) => {
    void handleGet(request, response).catch(next);
  });
  app.post('*', (request, response, next) => {
    void parseRequestForm(request)
      .then((form) => handlePost(request, response, form))
      .catch((error: unknown) => {
        if (response.headersSent || request.destroyed) return;
        if (error instanceof Error && ['Ungültige Formulargröße.', 'Ungültiger Formulartyp.', 'Ungültige Anfrage'].includes(error.message)) {
          errorResponse(response, 400, 'Ungültige Anfrage');
          return;
        }
        next(error);
      });
  });
  app.all('*', unsupportedMethod);

  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    dependencies.logError?.(error);
    if (response.headersSent) return;
    errorResponse(response, 500, 'Internal Server Error');
  });
  return app;
}

function selectedClassCookieName(username: string): string {
  return `selected_class_${username.toLocaleLowerCase().replace(/[^\p{L}\p{N}_-]/gu, '') || 'user'}`;
}

const ALL_PLAN_PRESET_NAME = '__all__';
const ADMIN_STANDARD_PLAN_PRESET_NAME = '__admin_standard__';

function selectedPlanPresetCookieName(username: string): string {
  return `selected_plan_preset_${username.toLocaleLowerCase().replace(/[^\p{L}\p{N}_-]/gu, '') || 'user'}`;
}

function subjectKeysForClass(selections: Record<string, Set<string>>, className: string): Set<string> {
  const normalized = className.trim().toLocaleLowerCase('de');
  for (const [name, keys] of Object.entries(selections)) {
    if (name.trim().toLocaleLowerCase('de') === normalized) return keys;
  }
  return new Set();
}

function resolveInitialClass(userClass: string, available: readonly string[]): string | null {
  if (!available.length) return null;
  const preferred = userClass.trim();
  const byNormalizedName = new Map(available.map((className) => [className.toLocaleLowerCase(), className]));
  const exact = byNormalizedName.get(preferred.toLocaleLowerCase());
  if (exact) return exact;
  const grade = preferred.match(/^\s*(\d+)/)?.[1];
  if (grade) {
    const gradeClasses = available.filter((className) => new RegExp(`^${grade}(?:\\D|$)`, 'i').test(className));
    if (gradeClasses.length) return byNormalizedName.get(`${grade}a`) ?? gradeClasses[0]!;
  }
  return available[0]!;
}

function defaultNotifySettings(): NotifySettings {
  return {
    lesson_notifications_enabled: true,
    lesson_notification_times: ['07:00', '09:10', '11:00', '13:15'],
    daily_summary_day_before: false,
    calendar_notifications_enabled: false,
    calendar_notification_time: '16:00',
    calendar_notification_days_before: 1,
    calendar_notification_types: [],
  };
}

function parseInteger(value: string): number {
  const cleaned = value.trim();
  if (!/^[+-]?\d+$/.test(cleaned)) {
    const error = new Error(`invalid literal for int(): ${JSON.stringify(value)}`);
    error.name = 'ValueError';
    throw error;
  }
  return Number(cleaned);
}

export async function prepareVpApp(dependencies: VPDependencies): Promise<VpAppRuntimeHandle> {
  const lifecycle = dependencies.lifecycle;
  await lifecycle?.initialize?.();
  await lifecycle?.warmPageCachesFromDisk?.();
  const trustedProxyAddresses = new Set<string>();
  const refreshTrustedProxies = async () => {
    const refreshed = await resolveExtraTrustedProxyAddresses(dependencies.env ?? process.env);
    trustedProxyAddresses.clear();
    for (const address of refreshed) trustedProxyAddresses.add(address);
  };
  await refreshTrustedProxies();
  const app = createVpApp({ ...dependencies, trustedProxyAddresses });
  const proxyRefreshTimer = setInterval(() => {
    void refreshTrustedProxies().catch((error) => dependencies.logError?.(error));
  }, 10_000);
  proxyRefreshTimer.unref();
  void Promise.resolve(lifecycle?.warmFreeRoomResultsFromCache?.()).catch((error) => dependencies.logError?.(error));
  const abortController = new AbortController();
  let workerPromise: Promise<void> | undefined;
  if (lifecycle?.notificationWorker) {
    workerPromise = Promise.resolve()
      .then(() => lifecycle.notificationWorker!.run(abortController.signal))
      .catch((error) => lifecycle.onWorkerError?.(error));
  }
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      abortController.abort();
      clearInterval(proxyRefreshTimer);
      await workerPromise;
      await lifecycle?.close?.();
    })();
    return closing;
  };
  return { app, close };
}

export async function startVpServer(
  dependencies: VPDependencies,
  options: { host?: string; port?: number } = {},
): Promise<VpServerHandle> {
  const runtime = await prepareVpApp(dependencies);
  const server = createServer(runtime.app);
  const host = options.host ?? resolveBindHost(dependencies.env ?? process.env);
  const port = options.port ?? Number((dependencies.env ?? process.env).VP_PORT ?? (dependencies.env ?? process.env).PORT ?? '8000');
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
  } catch (error) {
    await runtime.close();
    throw error;
  }
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closing) return closing;
    closing = new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }).then(() => runtime.close());
    return closing;
  };
  const onSignal = () => {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    void close().catch((error) => dependencies.logError?.(error));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  server.on('error', (error) => dependencies.logError?.(error));
  const closeWithSignalCleanup = (): Promise<void> => {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    return close();
  };
  return { app: runtime.app, server, close: closeWithSignalCleanup };
}

async function resolveExtraTrustedProxyAddresses(env: NodeJS.ProcessEnv): Promise<Set<string>> {
  const result = new Set<string>();
  if (env.TRUST_DOCKER_GATEWAY === 'true' && existsSync('/.dockerenv')) {
    try {
      for (const line of readFileSync('/proc/net/route', 'utf8').split('\n')) {
        const fields = line.trim().split(/\s+/);
        if (fields[1] !== '00000000' || !/^[0-9a-f]{8}$/i.test(fields[2] ?? '') || !(Number.parseInt(fields[3] ?? '0', 16) & 2)) continue;
        result.add(Buffer.from(fields[2]!, 'hex').reverse().join('.'));
      }
    } catch { /* an unavailable route table contributes no trusted address */ }
  }
  const hosts = (env.TRUSTED_PROXY_HOSTS ?? '').split(',').map((host) => host.trim()).filter(Boolean);
  const resolved = await Promise.all(hosts.map((host) => lookup(host, { all: true }).catch(() => [])));
  for (const entries of resolved) for (const entry of entries) {
    const address = normalizeIp(entry.address);
    if (address) result.add(address);
  }
  return result;
}

function resolveBindHost(env: NodeJS.ProcessEnv): string {
  const requested = env.BIND_HOST ?? env.HOST ?? '127.0.0.1';
  return existsSync('/.dockerenv') && ['127.0.0.1', 'localhost'].includes(requested) ? '0.0.0.0' : requested;
}

