import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { addDays, monday, todayLocal, weekday, weekDates } from './date';
import { Vertretungsplan, Stunde, Kurs, Aufsicht, Klausur, Klasse, Lehrer, Raum, type LocalDate } from './models';
import { is_cancelled } from './lessonStatus';
import { ResourceNotFound, Standardpfade, Unauthorized, VertretungsplanZugang } from './api';
import type { TimetablePlan, WeekPlans } from './pages/schedule-utils.ts';

export type PageCompatiblePlan = TimetablePlan;

function toPlainPageValue(value: unknown): unknown {
  if (value instanceof Vertretungsplan) return toPageCompatiblePlan(value);
  if (value instanceof Stunde) {
    return {
      ...Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toPlainPageValue(item)])),
      ausfall: value.ausfall,
      änderung: value.änderung,
    };
  }
  if (value instanceof Map) {
    return Object.fromEntries([...value].map(([key, item]) => [String(key), toPlainPageValue(item)]));
  }
  if (value instanceof Set) return [...value].map(toPlainPageValue);
  if (Array.isArray(value)) return value.map(toPlainPageValue);
  if (value instanceof Date || !value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toPlainPageValue(item)]));
}

export function toPageCompatiblePlan(value: unknown): PageCompatiblePlan {
  if (!value || typeof value !== 'object') throw new TypeError('Expected a VpMobil or weekly plan object.');
  if (value instanceof Vertretungsplan) {
    return {
      datum: value.datum,
      dateiname: value.dateiname,
      zeitstempel: value.zeitstempel,
      freieTage: [...value.freieTage],
      zusatzinfo: value.zusatzinfo,
      zeitplan: toPlainPageValue(value.zeitplan) as PageCompatiblePlan['zeitplan'],
      kurse: toPlainPageValue(value.kurse),
      stunden: toPlainPageValue(value.stunden.reduce<Record<string, Stunde[]>>((periods, lesson) => {
        (periods[String(lesson.periode)] ??= []).push(lesson);
        return periods;
      }, {})),
      aufsichten: toPlainPageValue(value.aufsichten),
      klausuren: toPlainPageValue(value.klausuren),
      klassen: toPlainPageValue(value.klassen) as PageCompatiblePlan['klassen'],
      lehrer: toPlainPageValue(value.lehrer) as PageCompatiblePlan['lehrer'],
      räume: toPlainPageValue(value.räume),
      abwesendeLehrer: [...value.abwesendeLehrer],
    } as PageCompatiblePlan;
  }

  const record = value as Record<string, unknown>;
  const plain = toPlainPageValue(value) as Record<string, unknown>;
  if (record.week_type !== undefined && record.klassen instanceof Map) {
    const timetable: Record<string, [string | null, string | null]> = {};
    for (const weeklyClass of record.klassen.values() as Iterable<{ stunden?: Map<number, Array<{ beginn?: string | null; ende?: string | null }>> }>) {
      for (const [period, lessons] of weeklyClass.stunden ?? []) {
        for (const lesson of lessons) {
          const current = timetable[String(period)] ?? [null, null];
          timetable[String(period)] = [current[0] ?? lesson.beginn ?? null, current[1] ?? lesson.ende ?? null];
        }
      }
    }
    plain.zeitplan = timetable;
  }
  return plain as PageCompatiblePlan;
}

export const CACHE_DAYS = 7;
// VpMobil refreshes can fan out to one request per school day. Keep cached
// navigation fast and avoid re-fetching the same week on every page visit.
export const PAGE_REFRESH_INTERVAL_SECONDS = 180;
export const WEEKLY_REFRESH_INTERVAL_SECONDS = 300;
const WEEKLY_FAILURE_RETRY_MS = 15_000;
export const CACHE_DIR = process.env.VPMOBIL_CACHE_DIR ?? '.vp_cache';

function envList(name: string): unknown[] {
  let raw = (process.env[name] ?? '[]').trim();
  if (raw.length >= 2 && raw[0] === raw.at(-1) && (raw[0] === '"' || raw[0] === "'")) raw = raw.slice(1, -1);
  const parsed: unknown = JSON.parse(raw || '[]');
  if (!Array.isArray(parsed)) throw new TypeError(`${name} muss eine JSON-Liste sein.`);
  return parsed;
}

export let ALL_ROOMS: unknown[] = envList('ALL_ROOMS');
export function set_all_rooms(rooms: unknown[]): void { ALL_ROOMS = [...rooms]; }

export interface Credentials {
  school?: string | number;
  username?: string;
  password?: string;
}
export interface PlanDataOptions {
  cacheDir?: string;
  credentials?: Credentials;
  rooms?: unknown[];
  accessFactory?: (credentials: Required<Credentials>) => VertretungsplanZugang;
  weeklyFetcher?: (date?: LocalDate) => Promise<Map<LocalDate, unknown>>;
  dailyFetcher?: (date: LocalDate) => Promise<unknown>;
  logger?: (message: string) => void;
}

function encode(value: unknown): unknown {
  if (value instanceof Map) return { $map: [...value].map(([key, item]) => [encode(key), encode(item)]) };
  if (Array.isArray(value)) return value.map(encode);
  if (value instanceof Vertretungsplan) return { $type: 'Vertretungsplan', ...Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)])) };
  if (value instanceof Stunde) return { $type: 'Stunde', ...Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)])) };
  if (value instanceof Kurs) return { $type: 'Kurs', ...Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)])) };
  if (value instanceof Aufsicht) return { $type: 'Aufsicht', ...Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)])) };
  if (value instanceof Klausur) return { $type: 'Klausur', ...Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)])) };
  if (value instanceof Klasse) return { $type: 'Klasse', ...Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)])) };
  if (value instanceof Lehrer) return { $type: 'Lehrer', ...Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)])) };
  if (value instanceof Raum) return { $type: 'Raum', ...Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)])) };
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)]));
  return value;
}

function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode);
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  if ('$map' in record) return new Map((record.$map as unknown[][]).map(([key, item]) => [decode(key), decode(item)]));
  const entries = Object.fromEntries(Object.entries(record).filter(([key]) => key !== '$type').map(([key, item]) => [key, decode(item)]));
  switch (record.$type) {
    case 'Vertretungsplan': return Object.assign(new Vertretungsplan(), entries);
    case 'Stunde': return Object.assign(new Stunde(Number(entries.periode)), entries);
    case 'Kurs': return Object.assign(new Kurs(entries.kursnummer as number | null), entries);
    case 'Aufsicht': return Object.assign(new Aufsicht(), entries);
    case 'Klausur': return Object.assign(new Klausur(), entries);
    case 'Klasse': return Object.assign(new Klasse(String(entries.kürzel)), entries);
    case 'Lehrer': return Object.assign(new Lehrer(String(entries.kürzel)), entries);
    case 'Raum': return Object.assign(new Raum(String(entries.kürzel)), entries);
    default: return entries;
  }
}

function timestamp(plan: unknown): string | null {
  if (!plan || typeof plan !== 'object') return null;
  const value = (plan as { zeitstempel?: unknown }).zeitstempel;
  return value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : null;
}
function compareTimestamp(a: string, b: string): number { return a.localeCompare(b); }
function parseIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function is_remote_plan_newer(cached: unknown, remote: unknown): boolean {
  if (cached === null || cached === undefined) return true;
  const remoteTime = timestamp(remote);
  if (!remoteTime) return false;
  const cachedTime = timestamp(cached);
  if (!cachedTime) return true;
  return compareTimestamp(remoteTime, cachedTime) > 0;
}

export function extract_room_number(value: unknown): number | null {
  const digits = String(value).replace(/\D/g, '');
  if (!digits) return null;
  const number = Number(digits);
  return Number.isSafeInteger(number) ? number : null;
}

export interface RoomLessonLike {
  periode?: number;
  fach?: string | null;
  lehrer?: readonly string[];
  räume?: readonly string[];
  info?: string | null;
  ausfall?: boolean;
}
export interface RoomClassLike {
  stunden?: Map<number, readonly RoomLessonLike[]> | Record<string, readonly RoomLessonLike[]>;
}
export interface RoomPlanLike {
  stunden?: readonly RoomLessonLike[] | Record<string, readonly RoomLessonLike[]>;
  klassen?: Map<string, RoomClassLike> | Record<string, RoomClassLike>;
}

export function collect_relevant_classes(plan: { klassen: Map<string, RoomClassLike> | Record<string, RoomClassLike> }): RoomClassLike[] {
  const entries = plan.klassen instanceof Map ? [...plan.klassen] : Object.entries(plan.klassen);
  return entries.sort(([a], [b]) => naturalSort(a, b)).map(([, item]) => item);
}

/** ALL_ROOMS is configured as JSON; entries may be numbers or room names like "101" / "A101". */
export function normalize_room_list(allRooms: unknown[]): number[] {
  const result: number[] = [];
  for (const room of allRooms) {
    const value = typeof room === 'number' ? room : extract_room_number(room);
    if (value === null || !Number.isFinite(value) || result.includes(value)) continue;
    result.push(value);
  }
  return result;
}

export function find_occupied_rooms(classes: Array<RoomClassLike>, selected_hour: number, allRooms: unknown[] = ALL_ROOMS): Set<number> {
  const occupied = new Set<number>();
  const knownRooms = normalize_room_list(allRooms);
  for (const classItem of classes) {
    const periods = classItem.stunden instanceof Map ? [...classItem.stunden] : Object.entries(classItem.stunden ?? {}).map(([key, value]) => [Number(key), value] as const);
    for (const [period, lessons] of periods) {
      if (Number(period) !== selected_hour) continue;
      for (const lesson of lessons) {
        if (is_cancelled(lesson)) continue;
        for (const room of lesson.räume ?? []) {
          const roomText = String(room).replace(/(\d)\s*([–—-])\s*(?=\d)/g, '$1$2');
          for (const value of roomText.split(/[,;/+&\s]+/).filter(Boolean)) {
            const interval = /^(\d+)[–—-](\d+)$/.exec(value);
            if (interval) {
              const first = Math.min(Number(interval[1]), Number(interval[2]));
              const last = Math.max(Number(interval[1]), Number(interval[2]));
              for (const candidate of knownRooms) if (candidate >= first && candidate <= last) occupied.add(candidate);
            } else {
              const roomNumber = extract_room_number(value);
              if (roomNumber !== null) occupied.add(roomNumber);
            }
          }
        }
      }
    }
  }
  return occupied;
}

export function find_occupied_rooms_in_plan(plan: RoomPlanLike, selected_hour: number, allRooms: unknown[] = ALL_ROOMS): Set<number> {
  if (plan.stunden) {
    const lessons = Array.isArray(plan.stunden) ? plan.stunden : Object.values(plan.stunden).flat();
    return find_occupied_rooms([{ stunden: { [selected_hour]: lessons.filter(item => Number(item.periode) === selected_hour) } }], selected_hour, allRooms);
  }
  return find_occupied_rooms(collect_relevant_classes(plan as { klassen: Map<string, RoomClassLike> | Record<string, RoomClassLike> }), selected_hour, allRooms);
}

export function find_free_rooms_in_plan(plan: Parameters<typeof find_occupied_rooms_in_plan>[0], selected_hour: number, allRooms: unknown[] = ALL_ROOMS): number[] {
  const occupied = find_occupied_rooms_in_plan(plan, selected_hour, allRooms);
  return normalize_room_list(allRooms).filter(room => !occupied.has(room));
}

export interface FreeRoomCacheEntry {
  version: string;
  hours: Record<string, number[]>;
}

const FREE_ROOM_CACHE_VERSION = 1;

function free_room_version(plan: unknown, hours: Record<string, number[]>): string {
  const hash = createHash('sha1');
  hash.update(timestamp(plan) ?? '');
  for (const hour of Object.keys(hours).map(Number).sort((a, b) => a - b)) {
    hash.update(`|${hour}:${(hours[String(hour)] ?? []).join(',')}`);
  }
  return `${FREE_ROOM_CACHE_VERSION}:${hash.digest('hex')}`;
}

function naturalSort(a: string, b: string): number {
  const left = a.match(/\d+|\D+/g) ?? [], right = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const numeric = /^\d+$/.test(left[i]) && /^\d+$/.test(right[i]);
    const comparison = numeric ? Number(left[i]) - Number(right[i]) : left[i].toLowerCase().localeCompare(right[i].toLowerCase());
    if (comparison) return comparison;
  }
  return left.length - right.length;
}

export class PlanDataService {
  readonly cacheDir: string;
  private readonly credentials: Required<Credentials>;
  private readonly rooms: unknown[];
  private readonly accessFactory: (credentials: Required<Credentials>) => VertretungsplanZugang;
  private readonly weeklyFetcher: (date?: LocalDate) => Promise<Map<LocalDate, unknown>>;
  private readonly dailyFetcher?: (date: LocalDate) => Promise<unknown>;
  private readonly logger: (message: string) => void;
  private readonly pageViewCache = new WeakMap<object, PageCompatiblePlan>();
  private readonly weekViewCache = new WeakMap<Map<LocalDate, unknown>, Map<LocalDate, PageCompatiblePlan>>();
  private readonly catalogViewCache = new WeakMap<unknown[], Array<PageCompatiblePlan | null>>();
  private lastCleanupAt = 0;
  private pagePlanCache = new Map<LocalDate, unknown>();
  private pageRefreshing = new Set<LocalDate>();
  private pageLastRefresh = new Map<LocalDate, number>();
  private planLoads = new Map<LocalDate, Promise<unknown>>();
  private weeklyPlanCache = new Map<LocalDate, Map<LocalDate, unknown>>();
  private weeklyRefreshing = new Set<LocalDate>();
  private weeklyLastRefresh = new Map<LocalDate, number>();
  private weeklyLoads = new Map<LocalDate, Promise<Map<LocalDate, unknown>>>();
  private weeklyRetryAfter = new Map<LocalDate, number>();
  private subjectCatalog: unknown[] | null = null;
  private subjectLastRefresh = 0;
  private subjectRefreshing = false;
  private roomPlanCache = new Map<LocalDate, { at: number; plan: unknown }>();
  private roomRefreshing = new Set<LocalDate>();
  private roomPlanLoads = new Map<LocalDate, Promise<PageCompatiblePlan>>();
  private roomPlanFailures = new Map<LocalDate, number>();
  private freeRoomCache = new Map<LocalDate, FreeRoomCacheEntry>();
  private freeRoomComputeCache = new WeakMap<object, FreeRoomCacheEntry>();
  private freeRoomWarming: Promise<number> | null = null;
  private subjectCatalogDiskChecked = false;

  constructor(options: PlanDataOptions = {}) {
    this.cacheDir = options.cacheDir ?? CACHE_DIR;
    this.credentials = {
      school: options.credentials?.school ?? process.env.SCHULNUMMER ?? '',
      username: options.credentials?.username ?? process.env.BENUTZERNAME ?? '',
      password: options.credentials?.password ?? process.env.PASSWORT ?? '',
    };
    this.rooms = options.rooms ?? ALL_ROOMS;
    this.accessFactory = options.accessFactory ?? (credentials => new VertretungsplanZugang(credentials.school, credentials.username, credentials.password));
    this.weeklyFetcher = options.weeklyFetcher ?? (async day => this.accessFactory(this.credentials).fetch_weekly_plans(day));
    this.dailyFetcher = options.dailyFetcher;
    this.logger = options.logger ?? (() => {});
  }

  get_cache_path(day: LocalDate): string { return path.join(this.cacheDir, `${day}.json`); }
  get_weekly_cache_path(day: LocalDate): string { return path.join(this.cacheDir, 'weekly', `${monday(day)}.json`); }
  get_free_room_cache_path(day: LocalDate): string { return path.join(this.cacheDir, 'free-rooms', `${day}.json`); }
  private get_subject_catalog_cache_path(): string { return path.join(this.cacheDir, 'subject-catalog.json'); }

  cleanup_cache(today = todayLocal()): void {
    if (!fs.existsSync(this.cacheDir)) return;
    const earliest = addDays(today, -(CACHE_DAYS - 1));
    for (const file of fs.readdirSync(this.cacheDir).filter(name => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))) {
      const day = file.slice(0, -5);
      if (!parseIsoDate(day) || day < earliest) {
        this.logger(`Alte oder ungültige Cache-Datei entfernt: ${file}`);
        try { fs.unlinkSync(path.join(this.cacheDir, file)); } catch {}
        if (parseIsoDate(day)) this.freeRoomCache.delete(day);
        try { fs.unlinkSync(this.get_free_room_cache_path(day)); } catch {}
      }
    }
    const freeRoomDir = path.join(this.cacheDir, 'free-rooms');
    if (!fs.existsSync(freeRoomDir)) return;
    for (const file of fs.readdirSync(freeRoomDir).filter(name => name.endsWith('.json'))) {
      const day = file.slice(0, -5);
      if (!parseIsoDate(day) || day < earliest) {
        this.logger(`Alte oder ungültige Cache-Datei für freie Räume entfernt: ${file}`);
        try { fs.unlinkSync(path.join(freeRoomDir, file)); } catch {}
        if (parseIsoDate(day)) this.freeRoomCache.delete(day);
      }
    }
  }

  load_plan_from_cache(day: LocalDate): unknown | null {
    const file = this.get_cache_path(day);
    if (!fs.existsSync(file)) return null;
    try { return decode(JSON.parse(fs.readFileSync(file, 'utf8'))); }
    catch {
      try { fs.unlinkSync(file); } catch {}
      return null;
    }
  }
  save_plan_to_cache(day: LocalDate, plan: unknown): void {
    fs.mkdirSync(this.cacheDir, { recursive: true });
    const file = this.get_cache_path(day);
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(encode(plan)));
    fs.renameSync(temporary, file);
    if (plan && typeof plan === 'object') {
      const view = this.pageView(plan);
      const computed = this.compute_free_rooms_for_plan(view);
      if (computed) {
        this.freeRoomCache.set(day, computed);
        this.save_free_rooms_to_cache(day, computed);
      } else {
        this.invalidate_free_rooms_cache(day);
      }
    } else {
      this.invalidate_free_rooms_cache(day);
    }
  }

  load_free_rooms_from_cache(day: LocalDate): FreeRoomCacheEntry | null {
    const file = this.get_free_room_cache_path(day);
    if (!fs.existsSync(file)) return null;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: unknown; hours?: unknown };
      if (typeof raw.version !== 'string' || !raw.hours || typeof raw.hours !== 'object' || Array.isArray(raw.hours)) {
        throw new TypeError('Invalid free-room cache');
      }
      const hours: Record<string, number[]> = {};
      for (const [hour, rooms] of Object.entries(raw.hours as Record<string, unknown>)) {
        if (!Array.isArray(rooms) || rooms.some(room => typeof room !== 'number' || !Number.isFinite(room))) {
          throw new TypeError('Invalid free-room cache');
        }
        hours[hour] = rooms as number[];
      }
      const entry: FreeRoomCacheEntry = { version: raw.version, hours };
      this.freeRoomCache.set(day, entry);
      return entry;
    } catch {
      try { fs.unlinkSync(file); } catch {}
      return null;
    }
  }

  private save_free_rooms_to_cache(day: LocalDate, entry: FreeRoomCacheEntry): void {
    try {
      const file = this.get_free_room_cache_path(day);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(entry));
      fs.renameSync(temporary, file);
    } catch (error) {
      this.logger(`Cache für freie Räume ${day} konnte nicht gespeichert werden: ${error}`);
    }
  }

  invalidate_free_rooms_cache(day: LocalDate): void {
    this.freeRoomCache.delete(day);
    try { fs.unlinkSync(this.get_free_room_cache_path(day)); } catch {}
  }

  private compute_free_rooms_for_plan(plan: unknown): FreeRoomCacheEntry | null {
    if (!plan || typeof plan !== 'object') return null;
    const record = plan as { klassen?: unknown; stunden?: unknown };
    if (!record.klassen && !record.stunden) return null;
    const cached = this.freeRoomComputeCache.get(plan);
    if (cached) return cached;
    try {
      const roomPlan = plan as Parameters<typeof find_occupied_rooms_in_plan>[0];
      const allRooms = normalize_room_list(this.rooms);
      const hours: Record<string, number[]> = {};
      for (let hour = 1; hour <= 12; hour += 1) {
        const occupied = find_occupied_rooms_in_plan(roomPlan, hour, this.rooms);
        hours[String(hour)] = allRooms.filter(room => !occupied.has(room));
      }
      const entry = { version: free_room_version(plan, hours), hours };
      this.freeRoomComputeCache.set(plan, entry);
      return entry;
    } catch {
      return null;
    }
  }

  warm_free_room_cache_for_plan(day: LocalDate, plan: unknown): void {
    if (!plan || typeof plan !== 'object') return;
    const view = this.pageView(plan);
    const computed = this.compute_free_rooms_for_plan(view);
    if (!computed) return;
    const current = this.freeRoomCache.get(day) ?? this.load_free_rooms_from_cache(day);
    if (current && current.version === computed.version) return;
    this.freeRoomCache.set(day, computed);
    this.save_free_rooms_to_cache(day, computed);
  }

  get_free_rooms_cached(day: LocalDate, hour: number, plan?: unknown): number[] {
    const currentPlan = plan ?? this.get_cached_room_plan_for_page(day);
    if (!currentPlan) return [];
    const computed = this.compute_free_rooms_for_plan(currentPlan);
    if (!computed) return find_free_rooms_in_plan(currentPlan as Parameters<typeof find_occupied_rooms_in_plan>[0], hour, this.rooms);
    let entry = this.freeRoomCache.get(day);
    if (!entry || entry.version !== computed.version) {
      const stored = this.load_free_rooms_from_cache(day);
      if (stored && stored.version === computed.version) {
        entry = stored;
      } else {
        entry = computed;
        this.freeRoomCache.set(day, entry);
        this.save_free_rooms_to_cache(day, entry);
      }
    }
    const storedHour = entry.hours[String(hour)];
    if (storedHour) return [...storedHour];
    const occupied = find_occupied_rooms_in_plan(currentPlan as Parameters<typeof find_occupied_rooms_in_plan>[0], hour, this.rooms);
    return normalize_room_list(this.rooms).filter(room => !occupied.has(room));
  }

  get_free_rooms_from_cache(day: LocalDate, hour: number): number[] | null {
    const cached = this.freeRoomCache.get(day) ?? this.load_free_rooms_from_cache(day);
    const rooms = cached?.hours[String(hour)];
    return rooms ? [...rooms] : null;
  }

  async get_free_rooms_for_date(day: LocalDate, hour: number): Promise<number[] | null> {
    const cached = this.get_free_rooms_from_cache(day, hour);
    if (cached) return cached;
    const plan = await this.get_room_plan_for_page(day);
    if (!plan) return null;
    return this.get_free_rooms_cached(day, hour, plan);
  }

  warm_free_room_caches_from_disk(anchor = todayLocal()): number {
    if ([0, 6].includes(weekday(anchor))) anchor = addDays(anchor, 7 - ((weekday(anchor) + 6) % 7));
    let warmed = 0;
    for (const weekAnchor of [anchor, addDays(anchor, 7)]) {
      for (const day of weekDates(weekAnchor)) {
        const plan = this.get_cached_room_plan_for_page(day);
        if (!plan) continue;
        this.warm_free_room_cache_for_plan(day, plan);
        if (this.freeRoomCache.has(day)) warmed++;
      }
    }
    return warmed;
  }

  async warm_free_room_caches_in_background(anchor = todayLocal()): Promise<number> {
    if (this.freeRoomWarming) return this.freeRoomWarming;
    if ([0, 6].includes(weekday(anchor))) anchor = addDays(anchor, 7 - ((weekday(anchor) + 6) % 7));
    const weekAnchors = [anchor, addDays(anchor, 7)];
    const task = (async () => {
      this.warm_free_room_caches_from_disk(anchor);
      for (const weekAnchor of weekAnchors) {
        try {
          await this.get_week_plans_for_page(weekAnchor);
        } catch (error) {
          this.logger(`Freie-Räume-Cache für Woche ${weekAnchor} konnte nicht vorbereitet werden: ${error}`);
        }
      }
      let warmed = 0;
      for (const weekAnchor of weekAnchors) {
        for (const day of weekDates(weekAnchor)) {
          if (this.freeRoomCache.has(day)) warmed++;
        }
      }
      return warmed;
    })().finally(() => { this.freeRoomWarming = null; });
    this.freeRoomWarming = task;
    return task;
  }
  get_plan_timestamp(plan: unknown): string | null { return timestamp(plan); }

  async fetch_plan_from_vpmobil(day: LocalDate): Promise<unknown> {
    if (this.dailyFetcher) return this.dailyFetcher(day);
    return this.accessFactory(this.credentials).fetch(day);
  }
  async fetch_plan(day: LocalDate): Promise<unknown> {
    const pending = this.planLoads.get(day);
    if (pending) return pending;
    let load!: Promise<unknown>;
    load = this.fetch_plan_uncached(day).finally(() => {
      if (this.planLoads.get(day) === load) this.planLoads.delete(day);
    });
    this.planLoads.set(day, load);
    return load;
  }
  private async fetch_plan_uncached(day: LocalDate): Promise<unknown> {
    if (Date.now() - this.lastCleanupAt >= 86_400_000) {
      this.cleanup_cache();
      this.lastCleanupAt = Date.now();
    }
    const cached = this.load_plan_from_cache(day);
    let remote: unknown;
    try { remote = await this.fetch_plan_from_vpmobil(day); }
    catch (error) {
      if (error instanceof Unauthorized) throw error;
      if (cached !== null && (error instanceof ResourceNotFound || error instanceof Error)) return cached;
      throw error;
    }
    if (is_remote_plan_newer(cached, remote)) { this.save_plan_to_cache(day, remote); return remote; }
    return cached;
  }

  get_school_week_dates(day: LocalDate): LocalDate[] { return weekDates(day); }
  get_future_week_dates(start = todayLocal()): LocalDate[] {
    const firstMonday = addDays(start, 7 - ((weekday(start) + 6) % 7));
    return Array.from({ length: 14 }, (_, offset) => addDays(firstMonday, offset)).filter(day => ![0, 6].includes(weekday(day)));
  }
  async get_future_week_plans(): Promise<Map<LocalDate, PageCompatiblePlan | null>> {
    const entries = await Promise.all(this.get_future_week_dates().map(async (day): Promise<[LocalDate, PageCompatiblePlan | null]> => {
      try { return [day, await this.get_plan_for_page(day)]; }
      catch { return [day, null]; }
    }));
    return new Map(entries);
  }

  async fetch_official_weekly_plans(day?: LocalDate): Promise<Map<LocalDate, unknown>> { return this.weeklyFetcher(day); }
  private pageView(plan: unknown): PageCompatiblePlan {
    if (!plan || typeof plan !== 'object') return toPageCompatiblePlan(plan);
    const cached = this.pageViewCache.get(plan);
    if (cached) return cached;
    const converted = toPageCompatiblePlan(plan);
    this.pageViewCache.set(plan, converted);
    return converted;
  }
  private weekView(plans: Map<LocalDate, unknown>): Map<LocalDate, PageCompatiblePlan> {
    const cached = this.weekViewCache.get(plans);
    if (cached) return cached;
    const converted = new Map([...plans].map(([day, plan]) => [day, this.pageView(plan)]));
    this.weekViewCache.set(plans, converted);
    return converted;
  }
  private catalogView(plans: unknown[]): Array<PageCompatiblePlan | null> {
    const cached = this.catalogViewCache.get(plans);
    if (cached) return cached;
    const converted = plans.map(plan => plan == null ? null : this.pageView(plan));
    this.catalogViewCache.set(plans, converted);
    return converted;
  }
  private load_weekly_cache(day: LocalDate): Map<LocalDate, unknown> | null {
    const file = this.get_weekly_cache_path(day);
    if (!fs.existsSync(file)) return null;
    try {
      const value = decode(JSON.parse(fs.readFileSync(file, 'utf8')));
      if (!(value instanceof Map)) throw new TypeError('Invalid weekly cache');
      return value as Map<LocalDate, unknown>;
    } catch { try { fs.unlinkSync(file); } catch {} return null; }
  }
  private save_weekly_cache(day: LocalDate, plans: Map<LocalDate, unknown>): void {
    const file = this.get_weekly_cache_path(day);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(encode(plans)));
    fs.renameSync(temporary, file);
  }
  private load_official_weekly_plans(key: LocalDate): Promise<Map<LocalDate, unknown>> {
    const pending = this.weeklyLoads.get(key);
    if (pending) return pending;
    let load!: Promise<Map<LocalDate, unknown>>;
    load = this.fetch_official_weekly_plans(key).then(plans => {
      this.weeklyPlanCache.set(key, plans);
      this.weeklyLastRefresh.set(key, Date.now());
      this.weeklyRetryAfter.delete(key);
      this.save_weekly_cache(key, plans);
      for (const [day, plan] of plans) {
        if (plan && typeof plan === 'object') this.warm_free_room_cache_for_plan(day, plan);
      }
      return plans;
    }).finally(() => {
      if (this.weeklyLoads.get(key) === load) this.weeklyLoads.delete(key);
    });
    this.weeklyLoads.set(key, load);
    return load;
  }
  refresh_official_weekly_plans_in_background(day: LocalDate): void {
    const key = monday(day), now = Date.now();
    if (this.weeklyRefreshing.has(key) || now - (this.weeklyLastRefresh.get(key) ?? 0) < WEEKLY_REFRESH_INTERVAL_SECONDS * 1000
      || now < (this.weeklyRetryAfter.get(key) ?? 0)) return;
    this.weeklyRefreshing.add(key);
    void this.load_official_weekly_plans(key).catch(error => {
      this.weeklyRetryAfter.set(key, Date.now() + WEEKLY_FAILURE_RETRY_MS);
      this.logger(`Hintergrund-Refresh des Wochenplans für ${key} fehlgeschlagen: ${error}`);
    }).finally(() => { this.weeklyRefreshing.delete(key); this.weeklyLastRefresh.set(key, Date.now()); });
  }
  async get_cached_official_weekly_plans_for_page(day: LocalDate): Promise<Map<LocalDate, PageCompatiblePlan> | null> {
    const key = monday(day);
    let cached = this.weeklyPlanCache.get(key) ?? this.load_weekly_cache(key) ?? undefined;
    if (cached) {
      this.weeklyPlanCache.set(key, cached);
      this.refresh_official_weekly_plans_in_background(key);
      return this.weekView(cached);
    }
    return null;
  }
  get_normal_week_for(day: LocalDate): Map<LocalDate, PageCompatiblePlan> | undefined {
    const key = monday(day);
    const cached = this.weeklyPlanCache.get(key) ?? this.load_weekly_cache(key) ?? undefined;
    if (!cached) return undefined;
    this.weeklyPlanCache.set(key, cached);
    this.refresh_official_weekly_plans_in_background(key);
    return this.weekView(cached);
  }
  async get_official_weekly_plans_for_page(day: LocalDate): Promise<Map<LocalDate, PageCompatiblePlan>> {
    const cached = await this.get_cached_official_weekly_plans_for_page(day);
    if (cached) return cached;
    const key = monday(day);
    const plans = await this.load_official_weekly_plans(key);
    return this.weekView(plans);
  }

  private load_subject_catalog_from_disk(): void {
    if (this.subjectCatalog || this.subjectCatalogDiskChecked) return;
    this.subjectCatalogDiskChecked = true;
    const file = this.get_subject_catalog_cache_path();
    if (!fs.existsSync(file)) return;
    try {
      const value = decode(JSON.parse(fs.readFileSync(file, 'utf8')));
      if (!Array.isArray(value)) throw new TypeError('Invalid subject catalog cache');
      this.subjectCatalog = value;
      try { this.subjectLastRefresh = fs.statSync(file).mtimeMs; } catch { this.subjectLastRefresh = 0; }
    } catch {
      try { fs.unlinkSync(file); } catch {}
    }
  }
  private save_subject_catalog_to_disk(plans: unknown[]): void {
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      const file = this.get_subject_catalog_cache_path();
      const temporary = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(encode(plans)));
      fs.renameSync(temporary, file);
    } catch {}
  }
  async get_subject_catalog_plans(): Promise<Array<PageCompatiblePlan | null>> {
    this.load_subject_catalog_from_disk();
    if (this.subjectCatalog) {
      if (Date.now() - this.subjectLastRefresh >= WEEKLY_REFRESH_INTERVAL_SECONDS * 1000 && !this.subjectRefreshing) this.start_subject_refresh();
      return this.catalogView(this.subjectCatalog);
    }
    return this.catalogView(await this.refresh_subject_catalog());
  }
  get_subject_catalog_plans_for_page(): Array<PageCompatiblePlan | null> {
    this.load_subject_catalog_from_disk();
    const cached = [...(this.subjectCatalog ?? [])];
    if ((!cached.length || Date.now() - this.subjectLastRefresh >= WEEKLY_REFRESH_INTERVAL_SECONDS * 1000) && !this.subjectRefreshing) this.start_subject_refresh();
    return this.catalogView(this.subjectCatalog ?? cached);
  }
  private start_subject_refresh(): void {
    if (this.subjectRefreshing) return;
    this.subjectRefreshing = true;
    setImmediate(() => {
      void this.refresh_subject_catalog().catch(error => this.logger(`Hintergrund-Refresh des Kurskatalogs fehlgeschlagen: ${error}`)).finally(() => { this.subjectRefreshing = false; });
    });
  }
  private async refresh_subject_catalog(): Promise<unknown[]> {
    const plans: unknown[] = [];
    const starts = [todayLocal(), addDays(todayLocal(), 7)];
    const [classList, ...weeklyPlans] = await Promise.all([
      this.accessFactory(this.credentials).get(todayLocal(), { datei: Standardpfade.Klassen }).catch(() => null),
      ...starts.map(async (start) => {
        try { return [...(await this.get_official_weekly_plans_for_page(start)).values()]; }
        catch { return []; }
      }),
    ]);
    if (classList) plans.push(classList);
    for (const week of weeklyPlans) plans.push(...week);
    this.subjectCatalog = plans;
    this.subjectLastRefresh = Date.now();
    this.subjectRefreshing = false;
    this.save_subject_catalog_to_disk(plans);
    return plans;
  }

  get_known_free_school_dates(): Set<LocalDate> | null {
    const plans = [...(this.subjectCatalog ?? []), ...this.pagePlanCache.values()];
    let authoritative = false;
    const result = new Set<LocalDate>();
    for (const plan of plans) {
      if (!plan || typeof plan !== 'object') continue;
      const dates = (plan as { freieTage?: unknown }).freieTage;
      if (Array.isArray(dates)) { authoritative = true; dates.filter(value => typeof value === 'string').forEach(value => result.add(value)); }
    }
    return authoritative ? result : null;
  }
  free_day_plan(day: LocalDate, source?: any): Record<string, unknown> {
    return { datum: day, zeitstempel: source?.zeitstempel ?? null, zeitplan: source?.zeitplan ?? new Map(), klassen: new Map(),
      lehrer: new Map(), räume: new Map(), freieTage: source?.freieTage ?? [], zusatzinfo: source?.zusatzinfo ?? null, unterrichtsfrei: true };
  }

  refresh_plan_in_background(day: LocalDate): void {
    if (this.pageRefreshing.has(day) || Date.now() - (this.pageLastRefresh.get(day) ?? 0) < PAGE_REFRESH_INTERVAL_SECONDS * 1000) return;
    this.pageRefreshing.add(day);
    void this.fetch_plan(day).then(plan => {
      this.pagePlanCache.set(day, plan);
      this.warm_free_room_cache_for_plan(day, plan);
    })
      .catch(error => this.logger(`Hintergrund-Refresh für ${day} fehlgeschlagen: ${error}`))
      .finally(() => { this.pageRefreshing.delete(day); this.pageLastRefresh.set(day, Date.now()); });
  }
  async get_plan_for_page(day: LocalDate): Promise<PageCompatiblePlan> {
    let cached = this.pagePlanCache.get(day);
    if (cached) { this.refresh_plan_in_background(day); return this.pageView(cached); }
    cached = this.load_plan_from_cache(day) ?? undefined;
    if (cached) { this.pagePlanCache.set(day, cached); this.refresh_plan_in_background(day); return this.pageView(cached); }
    const official = await this.get_cached_official_weekly_plans_for_page(day);
    if (official?.has(day)) { this.refresh_plan_in_background(day); return official.get(day)!; }
    try {
      const fresh = await this.fetch_plan(day);
      this.pagePlanCache.set(day, fresh); this.pageLastRefresh.set(day, Date.now()); return this.pageView(fresh);
    } catch (error) {
      if (!(error instanceof ResourceNotFound)) throw error;
      const weekly = await this.get_official_weekly_plans_for_page(day);
      const plan = weekly.get(day);
      if (plan !== undefined) return plan;
      throw error;
    }
  }
  async get_cached_plan_for_page(day: LocalDate): Promise<PageCompatiblePlan | null> {
    let cached = this.pagePlanCache.get(day) ?? this.load_plan_from_cache(day) ?? undefined;
    if (cached) { this.pagePlanCache.set(day, cached); this.refresh_plan_in_background(day); return this.pageView(cached); }
    const official = await this.get_cached_official_weekly_plans_for_page(day);
    if (official?.has(day)) { this.refresh_plan_in_background(day); return official.get(day)!; }
    this.refresh_plan_in_background(day); this.refresh_official_weekly_plans_in_background(monday(day)); return null;
  }
  get_cached_plan_for_worker(day: LocalDate): PageCompatiblePlan | null {
    const cached = this.pagePlanCache.get(day) ?? this.load_plan_from_cache(day);
    if (cached == null) return null;
    this.pagePlanCache.set(day, cached);
    return this.pageView(cached);
  }
  async get_week_plans_for_page(day: LocalDate): Promise<Map<LocalDate, PageCompatiblePlan | null>> {
    this.get_subject_catalog_plans_for_page();
    const plans = new Map<LocalDate, unknown | null>();
    for (const planDate of weekDates(day)) {
      let plan = this.pagePlanCache.get(planDate);
      if (plan == null) {
        plan = this.load_plan_from_cache(planDate);
        if (plan !== null) this.pagePlanCache.set(planDate, plan);
      }
      plans.set(planDate, plan);
    }
    let official = await this.get_cached_official_weekly_plans_for_page(day);
    if (!official) {
      const key = monday(day);
      const hasAnyPlan = [...plans.values()].some(plan => plan != null);
      const hasMissingPlan = [...plans.values()].some(plan => plan == null);
      const canRetryNow = Date.now() >= (this.weeklyRetryAfter.get(key) ?? 0);
      // Only wait for the remote weekly plan when no day plan is cached yet.
      // Otherwise return cached days immediately and fill the gaps in the background.
      if (!hasAnyPlan && hasMissingPlan && canRetryNow) {
        try { official = await this.get_official_weekly_plans_for_page(day); }
        catch (error) {
          this.logger(`Wochenplan für ${day} konnte nicht geladen werden: ${error}`);
          this.weeklyRetryAfter.set(key, Date.now() + WEEKLY_FAILURE_RETRY_MS);
        }
      } else {
        this.refresh_official_weekly_plans_in_background(key);
      }
    }
    return this.finishWeekPlans(day, plans, official);
  }
  async get_week_plans_cached_for_page(day: LocalDate): Promise<Map<LocalDate, PageCompatiblePlan | null>> {
    this.get_subject_catalog_plans_for_page();
    const plans = new Map<LocalDate, unknown | null>();
    for (const planDate of weekDates(day)) {
      let plan = this.pagePlanCache.get(planDate);
      if (plan == null) {
        plan = this.load_plan_from_cache(planDate);
        if (plan !== null) this.pagePlanCache.set(planDate, plan);
      }
      plans.set(planDate, plan);
    }
    const official = await this.get_cached_official_weekly_plans_for_page(day);
    if (!official) this.refresh_official_weekly_plans_in_background(monday(day));
    return this.finishWeekPlans(day, plans, official);
  }
  private finishWeekPlans(
    day: LocalDate,
    plans: Map<LocalDate, unknown | null>,
    official: Map<LocalDate, PageCompatiblePlan> | null,
  ): Map<LocalDate, PageCompatiblePlan | null> {
    if (official) for (const [planDate, plan] of official) if (plans.get(planDate) == null) plans.set(planDate, plan);
    const freeDays = this.get_known_free_school_dates() ?? new Set();
    for (const [planDate, plan] of plans) {
      const ownFreeDays = (plan as { freieTage?: LocalDate[] } | null)?.freieTage ?? [];
      if (freeDays.has(planDate) || ownFreeDays.includes(planDate)) plans.set(planDate, this.free_day_plan(planDate, plan));
    }
    for (const [planDate, plan] of plans) {
      if (plan != null && typeof plan === 'object') this.warm_free_room_cache_for_plan(planDate, plan);
    }
    for (const planDate of plans.keys()) this.refresh_plan_in_background(planDate);
    return new Map([...plans].map(([planDate, plan]) => [planDate, plan == null ? null : this.pageView(plan)]));
  }
  async fetch_week_plans(day: LocalDate): Promise<Map<LocalDate, unknown | null>> {
    const entries = await Promise.all(weekDates(day).map(async (planDate): Promise<[LocalDate, unknown | null]> => {
      try { return [planDate, await this.fetch_plan(planDate)]; }
      catch (error) { if (error instanceof ResourceNotFound) return [planDate, null]; throw error; }
    }));
    return new Map(entries);
  }

  warm_page_caches_from_disk(anchor = todayLocal()): number {
    this.load_subject_catalog_from_disk();
    if ([0, 6].includes(weekday(anchor))) anchor = addDays(anchor, 7 - ((weekday(anchor) + 6) % 7));
    let warmed = 0;
    for (const weekAnchor of [anchor, addDays(anchor, 7)]) {
      const cachedWeek = this.load_weekly_cache(weekAnchor);
      if (cachedWeek) this.weeklyPlanCache.set(monday(weekAnchor), cachedWeek);
      this.refresh_official_weekly_plans_in_background(weekAnchor);
      for (const day of weekDates(weekAnchor)) {
        if (this.pagePlanCache.has(day)) continue;
        const cached = this.load_plan_from_cache(day);
        if (cached !== null) {
          this.pagePlanCache.set(day, cached);
          this.warm_free_room_cache_for_plan(day, cached);
          warmed++;
        }
      }
    }
    return warmed;
  }

  async fetch_room_plan(day: LocalDate): Promise<PageCompatiblePlan> {
    let plan: unknown;
    try { plan = await this.fetch_plan(day); }
    catch (error) {
      if (!(error instanceof ResourceNotFound)) throw error;
      plan = (await this.fetch_official_weekly_plans(day)).get(day);
    }
    if (plan == null) throw new ResourceNotFound('Keine Plandaten für die Raumbelegung vorhanden.');
    const planDate = (plan as { datum?: LocalDate | null }).datum;
    if (planDate != null && planDate !== day) throw new RangeError('Das gelieferte Plandatum stimmt nicht mit dem angefragten Datum überein.');
    return this.pageView(plan);
  }
  async find_free_rooms(day: LocalDate, hour: number): Promise<number[]> {
    return this.find_free_rooms_in_plan(await this.fetch_room_plan(day) as Parameters<typeof find_occupied_rooms_in_plan>[0], hour);
  }
  refresh_room_plan_in_background(day: LocalDate): void {
    if (this.roomRefreshing.has(day)) return;
    const cachedAt = this.roomPlanCache.get(day)?.at ?? 0;
    if (Date.now() - cachedAt < PAGE_REFRESH_INTERVAL_SECONDS * 1000) return;
    this.roomPlanFailures.delete(day);
    this.roomRefreshing.add(day);
    void this.load_room_plan_for_page(day, true).catch(error => {
      this.roomPlanFailures.set(day, Date.now());
      this.logger(`Raumplan-Refresh für ${day} fehlgeschlagen: ${error}`);
    }).finally(() => this.roomRefreshing.delete(day));
  }
  async get_room_plan_for_page(day: LocalDate, refresh = true): Promise<PageCompatiblePlan | null> {
    const plan = this.get_cached_room_plan_for_page(day);
    if (plan !== null) {
      this.warm_free_room_cache_for_plan(day, plan);
      if (refresh) this.refresh_room_plan_in_background(day);
      return plan;
    }
    // On a cache miss the page request itself must wait for the first result.
    // Returning `null` here left the React page dependent on version polling,
    // which could remain stuck in its loading state indefinitely.
    if (refresh) return this.load_room_plan_for_page(day);
    return plan;
  }
  private async load_room_plan_for_page(day: LocalDate, forceRefresh = false): Promise<PageCompatiblePlan> {
    const cached = forceRefresh ? null : this.get_cached_room_plan_for_page(day);
    if (cached !== null) return cached;
    const current = this.roomPlanLoads.get(day);
    if (current) return current;

    const load = this.fetch_room_plan(day).then(plan => {
      if (this.roomPlanCache.size > 30) this.roomPlanCache.clear();
      this.roomPlanCache.set(day, { at: Date.now(), plan });
      this.warm_free_room_cache_for_plan(day, plan);
      this.roomPlanFailures.delete(day);
      return plan;
    }).catch(error => {
      this.roomPlanFailures.set(day, Date.now());
      throw error;
    }).finally(() => {
      this.roomPlanLoads.delete(day);
    });
    this.roomPlanLoads.set(day, load);
    return load;
  }
  get_cached_room_plan_for_page(day: LocalDate): PageCompatiblePlan | null {
    let plan = this.roomPlanCache.get(day)?.plan ?? this.pagePlanCache.get(day) ?? this.load_plan_from_cache(day);
    if (plan == null) plan = (this.weeklyPlanCache.get(monday(day)) ?? this.load_weekly_cache(day))?.get(day) ?? null;
    if (plan !== null && !this.roomPlanCache.has(day)) {
      const existing = this.roomPlanCache.get(day);
      plan = existing?.plan ?? plan;
      this.roomPlanCache.set(day, { at: 0, plan });
    }
    return plan == null ? null : this.pageView(plan);
  }
  get_room_plan_error(day: LocalDate): string | null {
    return this.roomPlanFailures.has(day)
      ? 'Für dieses Datum konnte kein Raumplan geladen werden. Prüfe das Datum oder versuche es erneut.'
      : null;
  }
  find_free_rooms_in_plan(plan: Parameters<typeof find_occupied_rooms_in_plan>[0], hour: number): number[] {
    return find_free_rooms_in_plan(plan, hour, this.rooms);
  }

  reset_memory_caches(): void {
    this.pagePlanCache.clear(); this.pageRefreshing.clear(); this.pageLastRefresh.clear(); this.planLoads.clear(); this.weeklyPlanCache.clear();
    this.weeklyRefreshing.clear(); this.weeklyLastRefresh.clear(); this.weeklyLoads.clear(); this.weeklyRetryAfter.clear(); this.subjectCatalog = null; this.subjectLastRefresh = 0;
    this.subjectRefreshing = false; this.subjectCatalogDiskChecked = false; this.roomPlanCache.clear(); this.roomRefreshing.clear(); this.roomPlanLoads.clear(); this.roomPlanFailures.clear();
    this.freeRoomCache.clear(); this.freeRoomWarming = null;
  }
}

const defaultService = new PlanDataService();
export const fetch_plan = (day: LocalDate) => defaultService.fetch_plan(day);
export const fetch_week_plans = (day: LocalDate) => defaultService.fetch_week_plans(day);
export const cleanup_cache = () => defaultService.cleanup_cache();
export const get_cache_path = (day: LocalDate) => defaultService.get_cache_path(day);
export const load_plan_from_cache = (day: LocalDate) => defaultService.load_plan_from_cache(day);
export const save_plan_to_cache = (day: LocalDate, plan: unknown) => defaultService.save_plan_to_cache(day, plan);
export const get_plan_timestamp = (plan: unknown) => defaultService.get_plan_timestamp(plan);
export const fetch_plan_from_vpmobil = (day: LocalDate) => defaultService.fetch_plan_from_vpmobil(day);
export const is_remote_plan_newer_default = is_remote_plan_newer;
export const get_school_week_dates = (day: LocalDate) => defaultService.get_school_week_dates(day);
export const get_future_week_dates = (day?: LocalDate) => defaultService.get_future_week_dates(day);
export const get_future_week_plans = () => defaultService.get_future_week_plans();
export const get_subject_catalog_plans = () => defaultService.get_subject_catalog_plans();
export const get_subject_catalog_plans_for_page = () => defaultService.get_subject_catalog_plans_for_page();
export const fetch_official_weekly_plans = (day?: LocalDate) => defaultService.fetch_official_weekly_plans(day);
export const get_official_weekly_plans_for_page = (day: LocalDate) => defaultService.get_official_weekly_plans_for_page(day);
export const get_cached_official_weekly_plans_for_page = (day: LocalDate) => defaultService.get_cached_official_weekly_plans_for_page(day);
export const get_cached_plan_for_page = (day: LocalDate) => defaultService.get_cached_plan_for_page(day);
export const get_cached_plan_for_worker = (day: LocalDate) => defaultService.get_cached_plan_for_worker(day);
export const get_plan_for_page = (day: LocalDate) => defaultService.get_plan_for_page(day);
export const warm_page_caches_from_disk = (day?: LocalDate) => defaultService.warm_page_caches_from_disk(day);
export const get_week_plans_for_page = (day: LocalDate) => defaultService.get_week_plans_for_page(day);
export const get_week_plans_cached_for_page = (day: LocalDate) => defaultService.get_week_plans_cached_for_page(day);
export const get_known_free_school_dates = () => defaultService.get_known_free_school_dates();
export const find_free_rooms = (day: LocalDate, hour: number) => defaultService.find_free_rooms(day, hour);
export const find_free_rooms_in_plan_default = (plan: Parameters<typeof find_occupied_rooms_in_plan>[0], hour: number) => defaultService.find_free_rooms_in_plan(plan, hour);
export const fetch_room_plan = (day: LocalDate) => defaultService.fetch_room_plan(day);
export const refresh_plan_in_background = (day: LocalDate) => defaultService.refresh_plan_in_background(day);
export const refresh_official_weekly_plans_in_background = (day: LocalDate) => defaultService.refresh_official_weekly_plans_in_background(day);
export const refresh_room_plan_in_background = (day: LocalDate) => defaultService.refresh_room_plan_in_background(day);
export const get_room_plan_for_page = (day: LocalDate, refresh?: boolean) => defaultService.get_room_plan_for_page(day, refresh);
export const get_free_rooms_for_date = (day: LocalDate, hour: number) => defaultService.get_free_rooms_for_date(day, hour);
export const get_free_rooms_from_cache = (day: LocalDate, hour: number) => defaultService.get_free_rooms_from_cache(day, hour);
export const get_free_rooms_cached = (day: LocalDate, hour: number, plan?: unknown) => defaultService.get_free_rooms_cached(day, hour, plan);
export const warm_free_room_caches_from_disk = (day?: LocalDate) => defaultService.warm_free_room_caches_from_disk(day);
export const warm_free_room_caches_in_background = (day?: LocalDate) => defaultService.warm_free_room_caches_in_background(day);
export const get_default_service = () => defaultService;
