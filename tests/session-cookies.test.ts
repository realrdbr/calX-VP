import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CALENDAR_SESSION_COOKIE,
  VP_SESSION_COOKIE,
  clearCookieFor,
  sessionTokensFromCookieHeader,
} from '../server/sessionCookies.ts';

test('calendar and VP session cookies are both recognized and deduplicated', () => {
  assert.deepEqual(
    sessionTokensFromCookieHeader(`${CALENDAR_SESSION_COOKIE}=calendar-token; ${VP_SESSION_COOKIE}=vp-token; ${VP_SESSION_COOKIE}=vp-token`),
    ['calendar-token', 'vp-token'],
  );
  assert.deepEqual(sessionTokensFromCookieHeader(`${VP_SESSION_COOKIE}=a%2Fb`), ['a/b']);
  assert.deepEqual(sessionTokensFromCookieHeader(undefined), []);
});

test('legacy cookie clear keeps host/domain scope and secure attributes', () => {
  assert.match(clearCookieFor(VP_SESSION_COOKIE, true), /Max-Age=0; Expires=/);
  assert.match(clearCookieFor(VP_SESSION_COOKIE, true, 'example.test'), /Domain=example\.test;?$/);
  assert.match(clearCookieFor(CALENDAR_SESSION_COOKIE, false), /HttpOnly; SameSite=Lax/);
});
