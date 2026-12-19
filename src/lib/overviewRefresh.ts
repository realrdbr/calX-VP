export const OVERVIEW_REFRESH_EVENT = 'calle-overview-refresh';

export function notifyOverviewRefresh(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OVERVIEW_REFRESH_EVENT));
}
