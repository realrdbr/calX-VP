import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isAccountReactPageRoute,
  isSharedVpBootstrapRoute,
  isVpReactPageRequest,
  isVpReactPageRoute,
  normalizeNtfyRoute,
  normalizeUsernameRoute,
  prefixRootRelativeUrls,
} from '../server/usernameRoute.ts';

test('account pages are valid SPA fallback routes without admitting nested paths', () => {
  assert.equal(isAccountReactPageRoute('/student'), true);
  assert.equal(isAccountReactPageRoute('/student/'), true);
  assert.equal(isAccountReactPageRoute('/student/calendar'), true);
  assert.equal(isAccountReactPageRoute('/student/settings'), true);
  assert.equal(isAccountReactPageRoute('/student/admin'), true);
  assert.equal(isAccountReactPageRoute('/student/settings?tab=design'), true);
  assert.equal(isAccountReactPageRoute('/student/notes'), true);
  assert.equal(isAccountReactPageRoute('/student/converter'), true);
  assert.equal(isAccountReactPageRoute('/student/converter/extra'), false);
  assert.equal(isAccountReactPageRoute('/student/background'), true);
  assert.equal(isAccountReactPageRoute('/student/background-remover'), true);
  assert.equal(isAccountReactPageRoute('/student/hintergrund'), true);
  assert.equal(isAccountReactPageRoute('/student/background/extra'), false);
  assert.equal(isAccountReactPageRoute('/student/notes/0123456789abcdef0123456789abcdef'), true);
  assert.equal(isAccountReactPageRoute('/student/notes/not-a-note-id'), false);
  assert.equal(isAccountReactPageRoute('/student/notes/0123456789abcdef0123456789abcdef/extra'), false);
  assert.equal(isAccountReactPageRoute('/notes?join=abc'), true);
  assert.equal(isAccountReactPageRoute('/notes/join/abcdefghijklmnopqrstuvwxyz012345'), true);
  assert.equal(isAccountReactPageRoute('/notes/join/short'), false);
  assert.equal(isAccountReactPageRoute('/student/settings/extra'), false);
  assert.equal(isAccountReactPageRoute('/student/notes/extra'), false);
  assert.equal(isAccountReactPageRoute('/student/calendar/api/events'), false);
  assert.equal(isAccountReactPageRoute('/invalid%2Fuser/settings'), false);
});

test('username routes preserve query strings while stripping only the service prefix', () => {
  assert.deepEqual(normalizeUsernameRoute('/Student/calendar/api/events?week=1', 'calendar'), {
    username: 'Student',
    prefix: '/Student/calendar',
    rewrittenUrl: '/api/events?week=1',
  });

  test('named VP React pages bypass the backend proxy only for page requests', () => {
    assert.equal(isVpReactPageRoute('/alice/vp/abos'), true);
    assert.equal(isVpReactPageRoute('/alice/vp/api/react/abos'), false);
    assert.equal(isVpReactPageRoute('/invalid%2Fuser/vp/'), false);
    assert.equal(isVpReactPageRequest('GET', '/alice/vp/lehrer?woche=2026-W01'), true);
    assert.equal(isVpReactPageRequest('POST', '/alice/vp/lehrer'), false);
  });
  assert.deepEqual(normalizeUsernameRoute('/alice/vp', 'vp'), {
    username: 'alice',
    prefix: '/alice/vp',
    rewrittenUrl: '/',
  });
  assert.equal(normalizeUsernameRoute('/alice/calendarish', 'calendar'), null);
  assert.equal(normalizeUsernameRoute('/alice%2Fadmin/calendar', 'calendar'), null);
});

test('ntfy routes require a valid username and the ntfy prefix', () => {
  assert.equal(normalizeNtfyRoute('/alice/ntfy/topic/messages?poll=1'), '/topic/messages?poll=1');
  assert.equal(normalizeNtfyRoute('/ntfy/topic'), null);
  assert.equal(normalizeNtfyRoute('/alice/ntfy'), '/');
  assert.equal(normalizeNtfyRoute('/alice%2Fadmin/ntfy/topic'), null);
  assert.equal(normalizeNtfyRoute('/alice/notify/topic'), null);
  assert.equal(normalizeNtfyRoute('/notification/topic'), null);
});

test('VP page URLs are prefixed without changing external URLs or cookie paths', () => {
  const html = `<a href="/lehrer">Lehrer</a><script>fetch('/api/session-status');</script><code>Path=/</code><a href="https://example.test/">Extern</a>`;
  const prefixed = prefixRootRelativeUrls(html, '/alice/vp');
  assert.match(prefixed, /href="\/alice\/vp\/lehrer"/);
  assert.match(prefixed, /fetch\('\/alice\/vp\/api\/session-status'\)/);
  assert.match(prefixed, /Path=\/</);
  assert.match(prefixed, /href="https:\/\/example\.test\/"/);
});

test('VP-only mode keeps only shared login, account-check, and legal bootstrap routes available', () => {
  assert.equal(isSharedVpBootstrapRoute('GET', '/login'), true);
  assert.equal(isSharedVpBootstrapRoute('GET', '/api/check'), true);
  assert.equal(isSharedVpBootstrapRoute('GET', '/api/session'), true);
  assert.equal(isSharedVpBootstrapRoute('GET', '/datenschutz'), true);
  assert.equal(isSharedVpBootstrapRoute('POST', '/api/login'), false);
  assert.equal(isSharedVpBootstrapRoute('GET', '/api/events'), false);
  assert.equal(isSharedVpBootstrapRoute('GET', '/alice/calendar'), false);
});
