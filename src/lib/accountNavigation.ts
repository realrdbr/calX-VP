export function getAccountDestination(
  username: string,
  requestedPath: string | null,
  vpOnly: boolean,
  vpEnabled: boolean,
  origin: string,
): string {
  const accountPath = `/${encodeURIComponent(username)}`;
  const calendarPath = `${accountPath}/calendar`;
  if (vpOnly) {
    if (requestedPath) {
      try {
        const destination = new URL(requestedPath, origin);
        if (destination.origin === origin) {
          if (destination.pathname === '/notes' || destination.pathname === '/notes/') {
            return `${accountPath}/notes${destination.search}${destination.hash}`;
          }
          const match = /^\/([^/]+)(\/.*)?$/.exec(destination.pathname);
          if (match) {
            let pathUsername = '';
            try { pathUsername = decodeURIComponent(match[1]!); } catch { pathUsername = ''; }
            if (pathUsername.toLowerCase() === username.toLowerCase()) {
              const suffix = match[2] ?? '';
              if (suffix === '/notes' || /^\/notes\/[a-f0-9]{32}$/.test(suffix)) {
                return `${accountPath}${suffix}${destination.search}${destination.hash}`;
              }
            }
          }
        }
      } catch { /* ungültiges Ziel */ }
    }
    return `${accountPath}/vp/`;
  }
  if (!requestedPath) return calendarPath;

  try {
    const destination = new URL(requestedPath, origin);
    if (destination.origin !== origin) return calendarPath;
    if (destination.pathname === '/notes' || destination.pathname === '/notes/') {
      return `${accountPath}/notes${destination.search}${destination.hash}`;
    }
    const match = /^\/([^/]+)(\/.*)?$/.exec(destination.pathname);
    if (!match) return calendarPath;
    const pathUsername = decodeURIComponent(match[1]!);
    if (pathUsername.toLowerCase() !== username.toLowerCase()) return calendarPath;
    const suffix = match[2] ?? '';
    const notesSuffix = suffix === '/notes' || /^\/notes\/[a-f0-9]{32}$/.test(suffix);
    const allowed = suffix === '/calendar'
      || suffix === '/settings'
      || suffix === '/admin'
      || notesSuffix
      || (vpEnabled && (suffix === '/vp' || suffix.startsWith('/vp/')));
    return allowed ? `${accountPath}${suffix}${destination.search}${destination.hash}` : calendarPath;
  } catch {
    return calendarPath;
  }
}
