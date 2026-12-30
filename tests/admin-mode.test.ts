import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADMIN_MODE_DURATION_MS,
  ADMIN_MODE_COOKIE,
  adminModeCookie,
  adminModeTokenFromCookie,
  adminPasswordMatches,
  clearAdminModeCookie,
  createAdminModeToken,
  verifyAdminModeToken,
} from '../server/adminMode.ts';

test('admin mode token is signed, bound to its user, and expires after fifteen minutes', () => {
  const now = 1_800_000_000_000;
  const { token, expiresAt } = createAdminModeToken('AdminUser', 'shared-secret', now);
  assert.equal(expiresAt, now + ADMIN_MODE_DURATION_MS);
  assert.equal(verifyAdminModeToken(token, 'adminuser', 'shared-secret', now), expiresAt);
  assert.equal(verifyAdminModeToken(token, 'other-user', 'shared-secret', now), null);
  assert.equal(verifyAdminModeToken(token, 'adminuser', 'wrong-secret', now), null);
  assert.equal(verifyAdminModeToken(token, 'adminuser', 'shared-secret', expiresAt), null);
});

test('admin mode cookies are session-only, HTTP-only, strict same-site, and clearable', () => {
  const cookie = adminModeCookie('signed.token', true);
  assert.match(cookie, new RegExp(`^${ADMIN_MODE_COOKIE}=signed\\.token; Path=/; HttpOnly; SameSite=Strict; Secure$`));
  assert.doesNotMatch(cookie, /Max-Age|Expires=/);
  assert.equal(adminModeTokenFromCookie(`other=one; ${cookie.split(';')[0]}`), 'signed.token');
  assert.match(clearAdminModeCookie(true), /Max-Age=0; Expires=/);
});

test('admin password comparison rejects malformed and weakly configured values', () => {
  assert.equal(adminPasswordMatches('correct horse battery', 'correct horse battery'), true);
  assert.equal(adminPasswordMatches('wrong password', 'correct horse battery'), false);
  assert.equal(adminPasswordMatches('short', 'short'), false);
  assert.equal(adminPasswordMatches(1234, 'correct horse battery'), false);
});
