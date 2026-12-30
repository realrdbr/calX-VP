import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const ADMIN_MODE_COOKIE = 'calle_admin_mode';
export const ADMIN_MODE_DURATION_MS = 15 * 60 * 1000;

interface AdminModeClaims {
  username: string;
  expiresAt: number;
  nonce: string;
}

function signature(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(`calle-admin-mode-v1.${payload}`).digest('base64url');
}

export function createAdminModeToken(
  username: string,
  secret: string,
  now = Date.now(),
): { token: string; expiresAt: number } {
  if (!secret) throw new Error('APP_ENCRYPTION_KEY must be configured for admin mode.');
  const expiresAt = now + ADMIN_MODE_DURATION_MS;
  const claims: AdminModeClaims = {
    username: username.toLowerCase(),
    expiresAt,
    nonce: randomBytes(16).toString('base64url'),
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return { token: `${payload}.${signature(payload, secret)}`, expiresAt };
}

export function verifyAdminModeToken(
  token: string,
  username: string,
  secret: string,
  now = Date.now(),
): number | null {
  if (!secret || token.length > 1024) return null;
  const [payload, providedSignature, extra] = token.split('.');
  if (!payload || !providedSignature || extra !== undefined) return null;
  const expectedSignature = signature(payload, secret);
  const expectedBytes = Buffer.from(expectedSignature);
  const providedBytes = Buffer.from(providedSignature);
  if (expectedBytes.length !== providedBytes.length || !timingSafeEqual(expectedBytes, providedBytes)) return null;

  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<AdminModeClaims>;
    if (
      typeof claims.username !== 'string'
      || claims.username.toLowerCase() !== username.toLowerCase()
      || !Number.isSafeInteger(claims.expiresAt)
      || (claims.expiresAt as number) <= now
      || typeof claims.nonce !== 'string'
      || !/^[A-Za-z0-9_-]{20,30}$/.test(claims.nonce)
    ) return null;
    return claims.expiresAt as number;
  } catch {
    return null;
  }
}

export function adminModeCookie(token: string, secure: boolean): string {
  return `${ADMIN_MODE_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

export function clearAdminModeCookie(secure: boolean): string {
  return `${ADMIN_MODE_COOKIE}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

export function adminPlanPresetCookieName(username: string): string {
  return `selected_admin_plan_preset_${username.toLocaleLowerCase().replace(/[^\p{L}\p{N}_-]/gu, '') || 'user'}`;
}

export function clearAdminPlanPresetCookie(username: string, secure: boolean): string {
  return `${adminPlanPresetCookieName(username)}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Strict${secure ? '; Secure' : ''}`;
}

export function adminModeTokenFromCookie(cookieHeader?: string | null): string | null {
  for (const part of (cookieHeader ?? '').split(';')) {
    const [name, ...valueParts] = part.trim().split('=');
    if (name !== ADMIN_MODE_COOKIE) continue;
    try {
      return decodeURIComponent(valueParts.join('='));
    } catch {
      return null;
    }
  }
  return null;
}

export function adminPasswordMatches(candidate: unknown, configured: string): boolean {
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > 256 || configured.length < 12) return false;
  const candidateHash = createHash('sha256').update(candidate, 'utf8').digest();
  const configuredHash = createHash('sha256').update(configured, 'utf8').digest();
  return timingSafeEqual(candidateHash, configuredHash);
}
