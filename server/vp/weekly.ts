import { addDays, monday, todayLocal } from './date';
import type { LocalDate, ClockTime } from './models';
import { parseXml, type XmlNode } from './xml';
import { vpmobilServers } from './servers';

export interface WeeklyLesson {
  periode: number;
  fach: string | null;
  beginn: ClockTime | null;
  ende: ClockTime | null;
  lehrer: string[];
  räume: string[];
  woche: string | null;
  änderung: boolean;
  ausfall: boolean;
  info: string | null;
}
export interface WeeklyClass {
  kürzel: string;
  stunden: Map<number, WeeklyLesson[]>;
  kurse: Map<number, unknown>;
}
export interface WeeklyDayPlan {
  datum: LocalDate;
  week_type: string;
  week_number: string;
  klassen: Map<string, WeeklyClass>;
  zeitstempel: string | null;
}
export interface WeeklyAccess {
  schulnummer: string | number;
  benutzername: string;
  passwort: string;
  baseUrls?: () => string[];
  noteBase?: (base: string) => void;
}

function descendants(node: XmlNode, name: string): XmlNode[] {
  return node.children.flatMap(item => [...(item.name === name ? [item] : []), ...descendants(item, name)]);
}
function childText(node: XmlNode, name: string): string {
  return node.children.find(item => item.name === name)?.text ?? '';
}
function parseGermanDate(value: string): LocalDate {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value);
  if (!match) throw new RangeError(`Invalid school week date: ${value}`);
  const parsed = `${match[3]}-${match[2]}-${match[1]}`;
  const date = new Date(`${parsed}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== parsed) throw new RangeError(`Invalid school week date: ${value}`);
  return parsed;
}
function parseTime(value: string | undefined): ClockTime | null {
  if (!value) return null;
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new RangeError(`Invalid time: ${value}`);
  return value;
}
function parseInteger(value: string): number {
  const normalized = value.trim();
  if (!/^[+-]?\d+$/.test(normalized)) throw new RangeError(`Invalid integer: ${value}`);
  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed)) throw new RangeError(`Invalid integer: ${value}`);
  return parsed;
}
function splitValues(value: string): string[] {
  if (!value || value === '&nbsp;') return [];
  return value.split(',').map(part => part.trim()).filter(Boolean);
}
class WeeklyAccessDenied extends Error {}
function httpError(response: Response): Error {
  if (response.status === 401 || response.status === 403) return new WeeklyAccessDenied(`HTTP ${response.status} ${response.statusText}`);
  return new Error(`HTTP ${response.status} ${response.statusText}`);
}

export async function fetch_weekly_plans(access: WeeklyAccess, start_date: LocalDate = todayLocal()): Promise<Map<LocalDate, WeeklyDayPlan>> {
  const headers = { Authorization: `Basic ${Buffer.from(`${access.benutzername}:${access.passwort}`).toString('base64')}` };
  const servers = access.baseUrls?.() ?? vpmobilServers();
  let lastError: unknown = null;
  for (const server of servers) {
    try {
      const plans = await fetch_weekly_plans_from_server(access, server, headers, start_date);
      access.noteBase?.(server);
      return plans;
    } catch (error) {
      if (error instanceof WeeklyAccessDenied) throw error;
      lastError = error;
    }
  }
  throw lastError ?? new Error('Wochenplan konnte auf keinem Server geladen werden.');
}

async function fetch_weekly_plans_from_server(
  access: WeeklyAccess,
  server: string,
  headers: Record<string, string>,
  start_date: LocalDate,
): Promise<Map<LocalDate, WeeklyDayPlan>> {
  const weekStart = monday(start_date);
  const baseUrl = `${server.replace(/\/+$/, '/')}${encodeURIComponent(String(access.schulnummer))}/wplan/`;
  const request = (path: string) => fetch(baseUrl + path, { headers, signal: AbortSignal.timeout(15_000) });
  const basisResponse = await request('wdatenk/SPlanKl_Basis.xml');
  if (!basisResponse.ok) throw httpError(basisResponse);
  const basis = parseXml(new Uint8Array(await basisResponse.arrayBuffer()));
  const indexedWeeks = descendants(basis, 'Sw').map(week => ({
    node: week,
    start: parseGermanDate(week.attributes.SwDatumVon),
    end: parseGermanDate(week.attributes.SwDatumBis),
  }));
  let selected = indexedWeeks.find(item => item.start <= weekStart && weekStart <= item.end)?.node;
  if (!selected) {
    if (!indexedWeeks.length) throw new Error('Stundenplan24 enthält keine Schulwochen.');
    selected = [...indexedWeeks].sort((a, b) => distance(weekStart, a.start, a.end) - distance(weekStart, b.start, b.end))[0].node;
  }
  const weekNumber = selected.text || '';
  const weekType = selected.attributes.SwWo ?? '';
  let planResponse = await request(`wdatenk/SPlanKl_Sw${weekNumber}.xml`);
  if (planResponse.status === 404) {
    const candidates = indexedWeeks.filter(item => item.node !== selected && item.node.text.trim())
      .map(item => ({ number: item.node.text.trim(), distance: distance(weekStart, item.start, item.end) }))
      .sort((a, b) => a.distance - b.distance || a.number.localeCompare(b.number));
    const seen = new Set<string>();
    for (const candidate of candidates) {
      if (seen.has(candidate.number) || candidate.number === weekNumber) continue;
      seen.add(candidate.number);
      const fallback = await request(`wdatenk/SPlanKl_Sw${candidate.number}.xml`);
      if (fallback.ok) { planResponse = fallback; break; }
      if (fallback.status !== 404) throw httpError(fallback);
    }
  }
  if (!planResponse.ok) throw httpError(planResponse);
  const root = parseXml(new Uint8Array(await planResponse.arrayBuffer()));
  const dailyClasses = new Map<number, Map<string, WeeklyClass>>();
  for (let day = 1; day <= 5; day++) dailyClasses.set(day, new Map());
  for (const classNode of descendants(root, 'Kl')) {
    const className = childText(classNode, 'Kurz').trim();
    if (!className) continue;
    const periodNodes = classNode.children.find(item => item.name === 'Stunden')?.children.filter(item => item.name === 'St') ?? [];
    for (const lessonNode of classNode.children.find(item => item.name === 'Pl')?.children.filter(item => item.name === 'Std') ?? []) {
      const lessonWeek = childText(lessonNode, 'PlWo').trim() || null;
      if (lessonWeek && lessonWeek !== weekType) continue;
      const day = parseInteger(childText(lessonNode, 'PlTg') || '0');
      const period = parseInteger(childText(lessonNode, 'PlSt') || '0');
      if (day < 1 || day > 5 || period < 1) continue;
      const daily = dailyClasses.get(day)!;
      let weeklyClass = daily.get(className);
      if (!weeklyClass) { weeklyClass = { kürzel: className, stunden: new Map(), kurse: new Map() }; daily.set(className, weeklyClass); }
      const periodNode = periodNodes.find(node => node.text.trim() === String(period));
      const lesson: WeeklyLesson = {
        periode: period,
        fach: childText(lessonNode, 'PlFa').trim() || null,
        beginn: parseTime(periodNode?.attributes.StZeit),
        ende: parseTime(periodNode?.attributes.StZeitBis),
        lehrer: splitValues(childText(lessonNode, 'PlLe')),
        räume: splitValues(childText(lessonNode, 'PlRa')),
        woche: lessonWeek,
        änderung: false,
        ausfall: false,
        info: null,
      };
      weeklyClass.stunden.set(period, [...(weeklyClass.stunden.get(period) ?? []), lesson]);
    }
  }
  return new Map(Array.from({ length: 5 }, (_, index) => {
    const day = addDays(weekStart, index);
    return [day, { datum: day, week_type: weekType, week_number: weekNumber, klassen: dailyClasses.get(index + 1)!, zeitstempel: null }] as const;
  }));
}

function distance(day: LocalDate, start: LocalDate, end: LocalDate): number {
  return Math.min(Math.abs(dayDiff(day, start)), Math.abs(dayDiff(day, end)));
}
function dayDiff(a: LocalDate, b: LocalDate): number {
  return Math.round((Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86_400_000);
}
