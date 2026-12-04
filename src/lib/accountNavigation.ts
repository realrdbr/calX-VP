export function getAccountDestination(
  username: string,
  requestedPath: string | null,
  vpOnly: boolean,
  vpEnabled: boolean,
  origin: string,
): string {
  const accountPath = `/${encodeURIComponent(username)}`;
  const calendarPath = `${accountPath}/calendar`;
  if (vpOnly) return vpEnabled ? `${accountPath}/vp/` : calendarPath;
  if (!requestedPath) return calendarPath;

  try {
    const destination = new URL(requestedPath, origin);
    if (destination.origin !== origin) return calendarPath;
    const path = destination.pathname;
    const allowed = path === calendarPath
      || path === `${accountPath}/settings`
      || path === `${accountPath}/admin`
      || (vpEnabled && (path === `${accountPath}/vp` || path.startsWith(`${accountPath}/vp/`)));
    return allowed ? `${path}${destination.search}${destination.hash}` : calendarPath;
  } catch {
    return calendarPath;
  }
}
