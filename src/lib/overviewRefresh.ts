export const OVERVIEW_REFRESH_EVENT = 'calle-overview-refresh';
export const COURSE_COLORS_CHANGE_EVENT = 'calle-course-colors-change';

export function notifyOverviewRefresh(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OVERVIEW_REFRESH_EVENT));
}

export function notifyCourseColorsChange(courseColors: Record<string, string>): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(COURSE_COLORS_CHANGE_EVENT, { detail: { courseColors } }));
}
