export function getAccountDestination(
  username: string,
  requestedPath: string | null,
  vpOnly: boolean,
  vpEnabled: boolean,
  origin: string,
): string {
  const accountPath = `/${encodeURIComponent(username)}`;
  const calendarPath = `${accountPath}/calendar`;
  if (vpOnly) return `${accountPath}/vp/`;
  if (!requestedPath) return calendarPath;

  try {
    const destination = new URL(requestedPath, origin);
    if (destination.origin !== origin) return calendarPath;
    const match = /^\/([^/]+)(\/.*)?$/.exec(destination.pathname);
    if (!match) return calendarPath;
    const pathUsername = decodeURIComponent(match[1]!);
    if (pathUsername.toLowerCase() !== username.toLowerCase()) return calendarPath;
    const suffix = match[2] ?? '';
    const allowed = suffix === '/calendar'
      || suffix === '/settings'
      || suffix === '/admin'
      || (vpEnabled && (suffix === '/vp' || suffix.startsWith('/vp/')));
    return allowed ? `${accountPath}${suffix}${destination.search}${destination.hash}` : calendarPath;
  } catch {
    return calendarPath;
  }
}
