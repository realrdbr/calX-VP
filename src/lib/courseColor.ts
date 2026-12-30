export function normalizeCourseColors(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, string> = {};
  for (const [courseId, color] of Object.entries(value as Record<string, unknown>)) {
    if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) result[courseId] = color;
  }
  return result;
}

export function findCourseColor(
  courseColors: Record<string, string> | undefined,
  candidates: readonly (string | null | undefined)[],
): string | undefined {
  if (!courseColors) return undefined;
  for (const raw of candidates) {
    const candidate = String(raw ?? '').trim().replace(/\s+/g, ' ');
    if (!candidate) continue;
    if (candidate === 'Chor' || candidate === 'Cho') {
      const color = courseColors.CHO || courseColors.Chor;
      if (color) return color;
      continue;
    }
    const color = courseColors[candidate];
    if (color) return color;
  }
  return undefined;
}

export function courseColorInk(color: string): '#000000' | '#ffffff' {
  const hex = color.replace('#', '');
  const r = parseInt(hex.substring(0, 2), 16) || 0;
  const g = parseInt(hex.substring(2, 4), 16) || 0;
  const b = parseInt(hex.substring(4, 6), 16) || 0;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.5 ? '#000000' : '#ffffff';
}
