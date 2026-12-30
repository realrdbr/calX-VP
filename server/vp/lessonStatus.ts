export interface LessonLike {
  fach?: unknown;
  lehrer?: Iterable<unknown>;
  räume?: Iterable<unknown>;
  info?: unknown;
  änderung?: boolean;
}

const EMPTY_VALUES = new Set(['', '-', '--', '---', '–', '—']);

export function has_value(value: unknown): boolean {
  return !EMPTY_VALUES.has(String(value || '').trim());
}

export function is_cancelled(lesson: LessonLike): boolean {
  return !has_value(lesson.fach)
    && ![...(lesson.lehrer ?? [])].some(has_value)
    && ![...(lesson.räume ?? [])].some(has_value)
    && Boolean(String(lesson.info ?? '').trim());
}

export function detail_signature(lesson: LessonLike): [boolean, boolean, unknown] {
  return [is_cancelled(lesson), lesson.änderung ?? false, lesson.info ?? null];
}
