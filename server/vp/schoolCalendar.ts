import fs from 'node:fs';
import path from 'node:path';
import { addDays, monday, todayLocal } from './date';
import { parseXml } from './xml';
import type { LocalDate } from './models';
import { orderServers } from './servers';

let weeks: LocalDate[] = [];
let preferredServer: string | null = null;
let lastAttempt: number | null = null;
let refreshing = false;
let refreshPromise: Promise<void> | null = null;
const REFRESH_INTERVAL_MS = 300_000;

export function parse_school_weeks(content: string | Uint8Array): LocalDate[] {
  const root = parseXml(content);
  const result = new Set<LocalDate>();
  const visit = (node: ReturnType<typeof parseXml>): void => {
    if (node.name === 'Sw') {
      const start = parseGerman(node.attributes.SwDatumVon);
      const end = parseGerman(node.attributes.SwDatumBis);
      if (end < start || differenceDays(start, end) > 7) throw new RangeError('Invalid school week range');
      result.add(monday(start));
    }
    node.children.forEach(visit);
  };
  visit(root);
  if (!result.size) throw new RangeError('Empty school week index');
  return [...result].sort();
}

export async function refresh_school_weeks(school: string | number, username: string, password: string, cacheDir: string, options: { background?: boolean; force?: boolean } = {}): Promise<void> {
  if (options.background) {
    if (refreshing || (lastAttempt !== null && Date.now() - lastAttempt < REFRESH_INTERVAL_MS)) return;
    lastAttempt = Date.now();
    refreshing = true;
    if (!weeks.length) restoreCache(school, cacheDir);
    refreshPromise = refreshImpl(school, username, password, cacheDir, true).finally(() => { refreshing = false; });
    return;
  }
  await refreshImpl(school, username, password, cacheDir, options.force ?? false);
}

async function refreshImpl(school: string | number, username: string, password: string, cacheDir: string, force: boolean): Promise<void> {
  if (!force && lastAttempt !== null && Date.now() - lastAttempt < REFRESH_INTERVAL_MS) return;
  lastAttempt = Date.now();
  if (!weeks.length) restoreCache(school, cacheDir);
  const headers = { Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` };
  let updated: LocalDate[] | null = null;
  for (const server of orderServers(preferredServer)) {
    try {
      const response = await fetch(`${server}${encodeURIComponent(String(school))}/wplan/wdatenk/SPlanKl_Basis.xml`, {
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 401 || response.status === 403) break;
      if (!response.ok) continue;
      const parsed = parse_school_weeks(new Uint8Array(await response.arrayBuffer()));
      preferredServer = server;
      updated = parsed;
      break;
    } catch { /* Try the next mirror. */ }
  }
  if (!updated) return;
  weeks = updated;
  const file = path.join(cacheDir, 'school-weeks.json');
  const temporary = path.join(cacheDir, 'school-weeks.tmp');
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify({ school: String(school), weeks: updated }));
    fs.renameSync(temporary, file);
  } catch { /* Cache persistence is best effort. */ }
}

function restoreCache(school: string | number, cacheDir: string): void {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(cacheDir, 'school-weeks.json'), 'utf8')) as { school: string; weeks: string[] };
    if (saved.school === String(school) && Array.isArray(saved.weeks) && saved.weeks.every(isIsoDate)) weeks = [...new Set(saved.weeks)].sort();
  } catch { /* Missing or malformed cache is treated as unknown. */ }
}

export function school_week(value: LocalDate, currentDate = todayLocal()): LocalDate {
  const dayMonday = monday(value);
  if (!weeks.length || weeks.includes(dayMonday)) return dayMonday;
  const currentMonday = monday(currentDate);
  if (dayMonday >= currentMonday) return weeks.find(week => week > dayMonday) ?? weeks.at(-1)!;
  return [...weeks].reverse().find(week => week < dayMonday) ?? weeks[0];
}

export function adjacent_school_week(value: LocalDate, direction = 1): LocalDate {
  const dayMonday = monday(value);
  if (!weeks.length) return addDays(dayMonday, 7 * direction);
  const candidates = weeks.filter(week => direction > 0 ? week > dayMonday : week < dayMonday);
  return candidates.length ? (direction > 0 ? candidates[0] : candidates.at(-1)!) : school_week(dayMonday);
}

export function is_instructional_week(value: LocalDate): boolean | null {
  if (!weeks.length) return null;
  return weeks.includes(monday(value));
}

export function get_school_weeks(): readonly LocalDate[] { return [...weeks]; }
export function set_school_weeks(values: LocalDate[]): void { weeks = [...new Set(values)].sort(); }
export function reset_school_weeks(): void { weeks = []; lastAttempt = null; refreshing = false; refreshPromise = null; preferredServer = null; }
export async function wait_for_school_week_refresh(): Promise<void> { await refreshPromise; }

function parseGerman(value: string): LocalDate {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value ?? '');
  if (!match) throw new RangeError('Invalid school week date');
  const parsed = `${match[3]}-${match[2]}-${match[1]}`;
  if (!isIsoDate(parsed)) throw new RangeError('Invalid school week date');
  return parsed;
}
function differenceDays(start: LocalDate, end: LocalDate): number {
  return Math.round((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`)) / 86_400_000);
}
function isIsoDate(value: unknown): value is LocalDate {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
