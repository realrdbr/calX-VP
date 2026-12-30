import type { UserFeatures } from '../types';
import { defaultClientFeatures, getAccountHomePath, isFeatureEnabled, normalizeUserFeatures } from './userFeatures';

export function getAccountDestination(
  username: string,
  requestedPath: string | null,
  vpOnly: boolean,
  vpEnabled: boolean,
  origin: string,
  features?: Partial<UserFeatures> | null,
): string {
  const accountPath = `/${encodeURIComponent(username)}`;
  const calendarPath = `${accountPath}/calendar`;
  if (features) {
    const resolved = normalizeUserFeatures(features, defaultClientFeatures({ vpOnly, vpEnabled }));
    const home = getAccountHomePath(username, resolved, vpEnabled, vpOnly);
    if (!requestedPath) return home;
    try {
      const destination = new URL(requestedPath, origin);
      if (destination.origin !== origin) return home;
      if (destination.pathname === '/notes' || destination.pathname === '/notes/') {
        return isFeatureEnabled('notes', resolved, vpOnly, vpEnabled)
          ? `${accountPath}/notes${destination.search}${destination.hash}`
          : home;
      }
      const match = /^\/([^/]+)(\/.*)?$/.exec(destination.pathname);
      if (!match) return home;
      let pathUsername = '';
      try { pathUsername = decodeURIComponent(match[1]!); } catch { pathUsername = ''; }
      if (pathUsername.toLowerCase() !== username.toLowerCase()) return home;
      const suffix = match[2] ?? '';
      const notesSuffix = suffix === '/notes' || /^\/notes\/[a-f0-9]{32}$/.test(suffix);
      const notifySuffix = suffix === '/vp/abos' || suffix.startsWith('/vp/abos/');
      const vpSuffix = !notifySuffix && (suffix === '/vp' || suffix === '/vp/' || suffix.startsWith('/vp/'));
      const allowed = suffix === '/settings'
        || suffix === '/admin'
        || (suffix === '/calendar' && isFeatureEnabled('calendar', resolved, vpOnly, vpEnabled))
        || (notesSuffix && isFeatureEnabled('notes', resolved, vpOnly, vpEnabled))
        || ((suffix === '/converter' || suffix === '/converter/') && isFeatureEnabled('converter', resolved, vpOnly, vpEnabled))
        || ((suffix === '/background' || suffix === '/background/' || suffix === '/background-remover' || suffix === '/background-remover/' || suffix === '/hintergrund' || suffix === '/hintergrund/') && isFeatureEnabled('background', resolved, vpOnly, vpEnabled))
        || (notifySuffix && isFeatureEnabled('notify', resolved, vpOnly, vpEnabled))
        || (vpSuffix && isFeatureEnabled('vp', resolved, vpOnly, vpEnabled));
      return allowed ? `${accountPath}${suffix}${destination.search}${destination.hash}` : home;
    } catch {
      return home;
    }
  }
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
              if (suffix === '/notes' || /^\/notes\/[a-f0-9]{32}$/.test(suffix) || suffix === '/converter' || suffix === '/converter/' || suffix === '/background' || suffix === '/background/' || suffix === '/background-remover' || suffix === '/background-remover/' || suffix === '/hintergrund' || suffix === '/hintergrund/') {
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
      || suffix === '/converter'
      || suffix === '/converter/'
      || suffix === '/background'
      || suffix === '/background/'
      || suffix === '/background-remover'
      || suffix === '/background-remover/'
      || suffix === '/hintergrund'
      || suffix === '/hintergrund/'
      || notesSuffix
      || (vpEnabled && (suffix === '/vp' || suffix.startsWith('/vp/')));
    return allowed ? `${accountPath}${suffix}${destination.search}${destination.hash}` : calendarPath;
  } catch {
    return calendarPath;
  }
}
