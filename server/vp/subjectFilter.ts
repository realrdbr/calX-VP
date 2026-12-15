export interface SubjectFilterLesson {
  fach?: string | null;
  fachmeta?: string | null;
  kursnummer?: string | number | null;
}

export interface SubjectFilterClass {
  kurse?: Record<string | number, { kürzel?: string | null; fach?: string | null } | undefined>;
}

export function normalizeSubjectFilterText(value: unknown): string {
  return String(value ?? '').trim().replace(/\s+/g, ' ');
}

export function lessonSubjectCandidates(
  lesson: SubjectFilterLesson,
  classItem?: SubjectFilterClass,
): string[] {
  const course = classItem?.kurse?.[lesson.kursnummer ?? ''];
  return [...new Set(
    [lesson.fach, lesson.fachmeta, course?.kürzel, course?.fach]
      .map(normalizeSubjectFilterText)
      .filter(Boolean),
  )];
}

export function lessonMatchesSubjectLabels(
  lesson: SubjectFilterLesson,
  selectedSubjects: readonly string[],
  classItem?: SubjectFilterClass,
): boolean {
  if (!selectedSubjects.length) return true;
  const candidates = lessonSubjectCandidates(lesson, classItem);
  if (!candidates.length) return false;
  const selectedRaw = selectedSubjects.map(normalizeSubjectFilterText).filter(Boolean);
  const selectedBase = new Set(selectedSubjects.map(value => {
    const normalized = normalizeSubjectFilterText(value);
    return normalized.endsWith(')') && normalized.includes(' (')
      ? normalized.slice(0, normalized.lastIndexOf(' (')).trim()
      : normalized;
  }));
  return candidates.some(candidate => selectedBase.has(candidate)
    || selectedRaw.some(value => value === candidate || value.startsWith(`${candidate} (`)));
}

export function lessonMatchesSubjectKeys(
  lesson: SubjectFilterLesson,
  subjectKeys: ReadonlySet<string> | readonly string[],
  classItem?: SubjectFilterClass,
): boolean {
  const allowed = subjectKeys instanceof Set ? subjectKeys : new Set(subjectKeys);
  if (!allowed.size) return true;
  return lessonSubjectCandidates(lesson, classItem)
    .some(candidate => allowed.has(`subject:${candidate}`));
}

export function lessonMatchesCourseIds(
  lesson: SubjectFilterLesson,
  courseIds: ReadonlySet<string> | readonly string[],
  classItem?: SubjectFilterClass,
): boolean {
  const allowed = courseIds instanceof Set
    ? courseIds
    : new Set([...courseIds].map(normalizeSubjectFilterText).filter(Boolean));
  if (!allowed.size) return true;
  return lessonSubjectCandidates(lesson, classItem).some(candidate => allowed.has(candidate));
}
