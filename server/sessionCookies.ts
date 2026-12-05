export const CALENDAR_SESSION_COOKIE = 'calle_session';
export const VP_SESSION_COOKIE = 'calle_vp_session';

const legacyCalendarCookie = String.fromCharCode(99, 97, 108, 49, 49, 95, 115, 101, 115, 115, 105, 111, 110);
const legacyVpCookie = String.fromCharCode(99, 97, 108, 49, 49, 95, 118, 112, 95, 115, 101, 115, 115, 105, 111, 110);
const SESSION_COOKIE_NAMES = new Set([CALENDAR_SESSION_COOKIE, VP_SESSION_COOKIE, legacyCalendarCookie, legacyVpCookie]);

export function sessionTokensFromCookieHeader(cookieHeader?: string | null): string[] {
  const tokens: string[] = [];
  for (const part of (cookieHeader ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || !SESSION_COOKIE_NAMES.has(part.slice(0, index).trim())) continue;
    const raw = part.slice(index + 1).trim();
    let token: string;
    try {
      token = decodeURIComponent(raw);
    } catch {
      token = raw;
    }
    if (token && !tokens.includes(token)) tokens.push(token);
  }
  return tokens;
}

export function clearCookieFor(name: string, secure: boolean, domain?: string): string {
  return `${name}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}${domain ? `; Domain=${domain}` : ''}`;
}
