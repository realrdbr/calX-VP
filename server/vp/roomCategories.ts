import { is_cancelled } from './lessonStatus.ts';
import { lessonMatchesCourseIds, lessonMatchesSubjectKeys } from './subjectFilter.ts';

export type RoomCategory = 'sss' | 'good' | 'medium' | 'bad' | 'unknown';

export interface RoomCategorySets {
  goodRooms: ReadonlySet<number>;
  mediumRooms: ReadonlySet<number>;
  badRooms: ReadonlySet<number>;
}

export interface FreeRoomDetail {
  room: number;
  category: RoomCategory;
  baseCategory: RoomCategory;
  consecutive: number;
  nextLesson: boolean;
}

export const FREE_ROOM_LAST_PERIOD = 8;

const CATEGORY_ORDER: Record<RoomCategory, number> = {
  sss: 0,
  good: 1,
  medium: 2,
  bad: 3,
  unknown: 4,
};

export function parseRoomQualityList(value: string | undefined): ReadonlySet<number> {
  if (value === undefined || value.trim() === '') return new Set();
  let raw = value.trim();
  if (raw.length >= 2 && raw[0] === raw.at(-1) && (raw[0] === '"' || raw[0] === "'")) {
    raw = raw.slice(1, -1);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error('Raumkategorien müssen als JSON-Arrays konfiguriert sein.', { cause: error });
  }
  if (!Array.isArray(parsed)) {
    throw new TypeError('Raumkategorien müssen Arrays aus nichtnegativen Ganzzahlen enthalten.');
  }
  const rooms = new Set<number>();
  for (const entry of parsed) {
    const room = typeof entry === 'string' && /^\s*\d+\s*$/.test(entry) ? Number(entry) : entry;
    if (!Number.isSafeInteger(room) || (room as number) < 0) {
      throw new TypeError('Raumkategorien müssen Arrays aus nichtnegativen Ganzzahlen enthalten.');
    }
    rooms.add(room as number);
  }
  return rooms;
}

export function roomCategorySetsFromEnv(env: NodeJS.ProcessEnv): RoomCategorySets {
  return {
    goodRooms: parseRoomQualityList(env.GOOD_ROOMS),
    mediumRooms: parseRoomQualityList(env.MEDIUM_ROOMS),
    badRooms: parseRoomQualityList(env.BAD_ROOMS),
  };
}

export function baseRoomCategory(
  room: number,
  options: Pick<RoomCategorySets, 'goodRooms' | 'mediumRooms' | 'badRooms'> = {
    goodRooms: new Set(),
    mediumRooms: new Set(),
    badRooms: new Set(),
  },
): RoomCategory {
  if (options.goodRooms?.has(room)) return 'good';
  if (options.mediumRooms?.has(room)) return 'medium';
  if (options.badRooms?.has(room)) return 'bad';
  return 'unknown';
}

export function promoteRoomCategory(category: RoomCategory): RoomCategory {
  switch (category) {
    case 'bad': return 'medium';
    case 'medium': return 'good';
    case 'good': return 'sss';
    default: return category;
  }
}

const CATEGORY_PROMOTION_THRESHOLDS: Partial<Record<RoomCategory, number>> = {
  bad: 4,
  medium: 6,
  good: 8,
};

/** Promotes one category only when the consecutive free hours reach that category's threshold. */
export function roomCategoryForConsecutive(category: RoomCategory, consecutive: number): RoomCategory {
  const threshold = CATEGORY_PROMOTION_THRESHOLDS[category];
  return threshold !== undefined && consecutive >= threshold ? promoteRoomCategory(category) : category;
}

export function sortFreeRoomDetails(details: readonly FreeRoomDetail[]): FreeRoomDetail[] {
  return [...details].sort((a, b) =>
    CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category]
    || b.consecutive - a.consecutive
    || a.room - b.room,
  );
}

export function buildFreeRoomDetails({
  freeRoomsByHour,
  selectedPeriod,
  categories,
  nextLessonRooms = new Set<number>(),
  lastPeriod = FREE_ROOM_LAST_PERIOD,
}: {
  freeRoomsByHour: Readonly<Record<number, readonly number[] | undefined>>;
  selectedPeriod: number;
  categories: Pick<RoomCategorySets, 'goodRooms' | 'mediumRooms' | 'badRooms'>;
  nextLessonRooms?: ReadonlySet<number>;
  lastPeriod?: number;
}): FreeRoomDetail[] {
  const selectedRooms = freeRoomsByHour[selectedPeriod] ?? [];
  const freeSets = new Map<number, Set<number>>();
  const freeSet = (hour: number): Set<number> => {
    let set = freeSets.get(hour);
    if (!set) {
      set = new Set(freeRoomsByHour[hour] ?? []);
      freeSets.set(hour, set);
    }
    return set;
  };
  const endPeriod = Math.max(selectedPeriod, lastPeriod);
  const details = [...new Set(selectedRooms)].map((room): FreeRoomDetail => {
    let consecutive = 0;
    for (let hour = selectedPeriod; hour <= endPeriod; hour += 1) {
      if (!freeSet(hour).has(room)) break;
      consecutive += 1;
    }
    const baseCategory = baseRoomCategory(room, categories);
    const category = roomCategoryForConsecutive(baseCategory, consecutive);
    return {
      room,
      category,
      baseCategory,
      consecutive,
      nextLesson: nextLessonRooms.has(room),
    };
  });
  return sortFreeRoomDetails(details);
}

function extractRoomNumber(value: unknown): number | null {
  const digits = String(value).replace(/\D/g, '');
  if (!digits) return null;
  const number = Number(digits);
  return Number.isSafeInteger(number) ? number : null;
}

function roomNumbersFromLesson(lesson: { räume?: readonly unknown[] }): number[] {
  const rooms: number[] = [];
  for (const rawRoom of lesson.räume ?? []) {
    const roomText = String(rawRoom).replace(/(\d)\s*([–—-])\s*(?=\d)/g, '$1$2');
    for (const value of roomText.split(/[,;/+&\s]+/).filter(Boolean)) {
      const interval = /^(\d+)[–—-](\d+)$/.exec(value);
      if (interval) {
        const first = Math.min(Number(interval[1]), Number(interval[2]));
        const last = Math.max(Number(interval[1]), Number(interval[2]));
        if (last - first <= 500) {
          for (let candidate = first; candidate <= last; candidate += 1) rooms.push(candidate);
        }
      } else {
        const roomNumber = extractRoomNumber(value);
        if (roomNumber !== null) rooms.push(roomNumber);
      }
    }
  }
  return rooms;
}

function planRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function periodLessons(entry: unknown): Array<{ period: number; lessons: readonly unknown[] }> {
  const source = entry && typeof entry === 'object' ? entry as { stunden?: unknown } : null;
  const stunden = source?.stunden;
  if (!stunden) return [];
  const entries: Array<[unknown, unknown]> = stunden instanceof Map
    ? [...stunden.entries()]
    : Object.entries(planRecord(stunden) ?? {});
  return entries.map(([period, lessons]) => ({
    period: Number(period),
    lessons: Array.isArray(lessons) ? lessons : [],
  }));
}

export interface LessonRoomFilter {
  subjectKeys?: ReadonlySet<string>;
  courseIds?: ReadonlySet<string>;
}

/**
 * Rooms in which the given class has an active lesson in the requested period.
 * Optional subjectKeys (VP filters) or courseIds (Kurswahl) restrict the lessons.
 * An empty filter means that no subject filter is set.
 */
export function findClassLessonRoomsInPlan(
  plan: unknown,
  className: string | null | undefined,
  period: number,
  filter: LessonRoomFilter = {},
): Set<number> {
  const result = new Set<number>();
  const normalizedClass = String(className ?? '').trim().toLocaleLowerCase('de');
  const planObject = planRecord(plan);
  if (!normalizedClass || !planObject) return result;
  const klassen = planObject.klassen;
  const entries: Array<[string, unknown]> = klassen instanceof Map
    ? [...klassen.entries()].map(([key, value]) => [String(key), value])
    : Object.entries(planRecord(klassen) ?? {});
  let match = entries.find(([name]) => name.trim().toLocaleLowerCase('de') === normalizedClass);
  if (!match) {
    const grade = normalizedClass.match(/^(\d+)/)?.[1];
    if (grade) {
      const gradeClasses = entries.filter(([name]) => new RegExp(`^${grade}(?:\\D|$)`, 'i').test(name.trim()));
      match = gradeClasses.find(([name]) => name.trim().toLocaleLowerCase('de') === `${grade}a`.toLocaleLowerCase('de')) ?? gradeClasses[0];
    }
  }
  if (!match) return result;
  const classItem = match[1];
  const subjectClass = classItem as Parameters<typeof lessonMatchesSubjectKeys>[2];
  for (const item of periodLessons(classItem)) {
    if (item.period !== period) continue;
    for (const rawLesson of item.lessons) {
      const lesson = planRecord(rawLesson);
      if (!lesson) continue;
      const typed = lesson as { räume?: readonly unknown[]; lehrer?: Iterable<unknown>; info?: unknown; fach?: unknown };
      if (!Array.isArray(typed.räume) || !typed.räume.length) continue;
      if (is_cancelled(typed as Parameters<typeof is_cancelled>[0])) continue;
      const subjectLesson = typed as Parameters<typeof lessonMatchesSubjectKeys>[0];
      if (filter.subjectKeys?.size && !lessonMatchesSubjectKeys(subjectLesson, filter.subjectKeys, subjectClass)) continue;
      if (filter.courseIds?.size && !lessonMatchesCourseIds(subjectLesson, filter.courseIds, subjectClass)) continue;
      for (const room of roomNumbersFromLesson(typed)) result.add(room);
    }
  }
  return result;
}
