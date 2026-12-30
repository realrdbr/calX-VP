export type UsernameService = 'calendar' | 'vp';

export interface UsernameRoute {
  username: string;
  prefix: string;
  rewrittenUrl: string;
}

const vpBootstrapPages = new Set(['/', '/login', '/datenschutz', '/impressum', '/info']);
const vpBootstrapApis = new Set(['/api/check', '/api/login-lock', '/api/session', '/api/legal']);
const vpReactPages = new Set(['/', '/lehrer', '/raeume', '/abos', '/login', '/pin-aendern']);

export function isAccountReactPageRoute(requestUrl: string): boolean {
  const pathname = requestUrl.split('?', 1)[0]!;
  if (/^\/notes\/join\/[A-Za-z0-9_-]{16,96}\/?$/.test(pathname)) return true;
  const match = /^\/([^/]+)(?:\/(calendar|settings|admin|notes|converter|background-remover|background|hintergrund)(?:\/([^/]+))?)?\/?$/.exec(pathname);
  if (!match) return false;
  if (match[3] && (match[2] !== 'notes' || !/^[a-f0-9]{32}$/.test(match[3]))) return false;
  try {
    const username = decodeURIComponent(match[1]!);
    return /^[\p{L}\p{N}][\p{L}\p{N}._-]{2,63}$/u.test(username);
  } catch {
    return false;
  }
}

export function isVpReactPageRoute(requestUrl: string): boolean {
  const route = normalizeUsernameRoute(requestUrl, 'vp');
  return !!route && vpReactPages.has(route.rewrittenUrl.split('?', 1)[0]!);
}

export function isVpReactPageRequest(method: string, requestUrl: string): boolean {
  return method === 'GET' && isVpReactPageRoute(requestUrl);
}

export function isSharedVpBootstrapRoute(method: string, pathname: string): boolean {
  if (method !== 'GET') return false;
  return vpBootstrapPages.has(pathname) || vpBootstrapApis.has(pathname);
}

export function normalizeNtfyRoute(requestUrl: string): string | null {
  const queryIndex = requestUrl.indexOf('?');
  const pathname = queryIndex < 0 ? requestUrl : requestUrl.slice(0, queryIndex);
  const query = queryIndex < 0 ? '' : requestUrl.slice(queryIndex);
  const match = /^\/([^/]+)\/ntfy(?=\/|$)/.exec(pathname);
  if (!match) return null;
  if (match[1]) {
    let username: string;
    try {
      username = decodeURIComponent(match[1]);
    } catch {
      return null;
    }
    if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]{2,63}$/u.test(username)) return null;
  }
  const remainder = pathname.slice(match[0].length);
  return `${remainder || '/'}${query}`;
}

export function normalizeUsernameRoute(requestUrl: string, service: UsernameService): UsernameRoute | null {
  const queryIndex = requestUrl.indexOf('?');
  const pathname = queryIndex < 0 ? requestUrl : requestUrl.slice(0, queryIndex);
  const query = queryIndex < 0 ? '' : requestUrl.slice(queryIndex);
  const match = new RegExp(`^/([^/]+)/${service}(?=/|$)`).exec(pathname);
  if (!match) return null;

  let username: string;
  try {
    username = decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]{2,63}$/u.test(username)) return null;

  const prefix = `/${encodeURIComponent(username)}/${service}`;
  const remainder = pathname.slice(match[0].length);
  return { username, prefix, rewrittenUrl: `${remainder || '/'}${query}` };
}

export function prefixRootRelativeUrls(markup: string, prefix: string): string {
  return markup.replace(/(["'`])\/(?=[^/])/g, `$1${prefix}/`)
    .replace(/(["'`])\/(?=["'`])/g, `$1${prefix}/`);
}
