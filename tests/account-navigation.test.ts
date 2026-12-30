import assert from 'node:assert/strict';
import test from 'node:test';
import { getAccountDestination } from '../src/lib/accountNavigation.ts';
import { getApiUrl } from '../src/lib/api.ts';

const origin = 'https://calle.example';

test('login return path retains an allowed page for the same account', () => {
  assert.equal(
    getAccountDestination('Mia', '/Mia/vp/abos?filter=1#ntfy', false, true, origin),
    '/Mia/vp/abos?filter=1#ntfy',
  );
  assert.equal(
    getAccountDestination('mia', '/Mia/vp/abos?filter=1#ntfy', false, true, origin),
    '/mia/vp/abos?filter=1#ntfy',
  );
});

test('login return path rejects external and other-account destinations', () => {
  assert.equal(getAccountDestination('Mia', '//evil.example/Mia/vp', false, true, origin), '/Mia/calendar');
  assert.equal(getAccountDestination('Mia', '/Other/settings', false, true, origin), '/Mia/calendar');
});

test('VP-only accounts always return to the VP and honor feature availability', () => {
  assert.equal(getAccountDestination('Mia', '/Mia/settings', true, true, origin), '/Mia/vp/');
  assert.equal(getAccountDestination('Mia', '/Mia/calendar', true, true, origin), '/Mia/vp/');
  assert.equal(getAccountDestination('Mia', '/Mia/vp/abos', true, true, origin), '/Mia/vp/');
  assert.equal(getAccountDestination('Mia', '/Mia/vp', true, false, origin), '/Mia/vp/');
  assert.equal(getAccountDestination('Mia', '/notes?join=abc', true, true, origin), '/Mia/notes?join=abc');
  assert.equal(getAccountDestination('Mia', '/Mia/converter', true, true, origin), '/Mia/converter');
  assert.equal(getAccountDestination('mia', '/Mia/converter/', true, true, origin), '/mia/converter/');
  const noteId = '0123456789abcdef0123456789abcdef';
  assert.equal(getAccountDestination('mia', `/Mia/notes/${noteId}`, true, true, origin), `/mia/notes/${noteId}`);
  assert.equal(getAccountDestination('mia', '/Other/notes', true, true, origin), '/mia/vp/');
});

test('notes join links and note routes keep their account prefix and query', () => {
  const noteId = '0123456789abcdef0123456789abcdef';
  assert.equal(getAccountDestination('Mia', '/notes?join=abc123', false, true, origin), '/Mia/notes?join=abc123');
  assert.equal(getAccountDestination('mia', '/Mia/notes', false, true, origin), '/mia/notes');
  assert.equal(getAccountDestination('mia', `/Mia/notes/${noteId}?x=1`, false, true, origin), `/mia/notes/${noteId}?x=1`);
  assert.equal(getAccountDestination('mia', '/Mia/notes/not-an-id', false, true, origin), '/mia/calendar');
  assert.equal(getAccountDestination('mia', '/Other/notes', false, true, origin), '/mia/calendar');
});

test('converter return paths stay on the same account', () => {
  assert.equal(getAccountDestination('Mia', '/Mia/converter', false, true, origin), '/Mia/converter');
  assert.equal(getAccountDestination('mia', '/Mia/converter/', false, true, origin), '/mia/converter/');
  assert.equal(getAccountDestination('Mia', '/Other/converter', false, true, origin), '/Mia/calendar');
  assert.equal(getAccountDestination('Mia', 'https://evil.example/Mia/converter', false, true, origin), '/Mia/calendar');
});

test('feature settings pick the first enabled area and block disabled paths', () => {
  const allEnabled = { vp: true, calendar: true, notify: true, notes: true, converter: true };
  assert.equal(getAccountDestination('Mia', null, false, true, origin, allEnabled), '/Mia/calendar');
  assert.equal(
    getAccountDestination('Mia', null, false, true, origin, { ...allEnabled, calendar: false }),
    '/Mia/vp/',
  );
  assert.equal(
    getAccountDestination('Mia', null, false, true, origin, { ...allEnabled, calendar: false, vp: false }),
    '/Mia/settings',
  );
  assert.equal(
    getAccountDestination('Mia', null, false, true, origin, { ...allEnabled, calendar: false, vp: false, notify: false }),
    '/Mia/settings',
  );
  assert.equal(
    getAccountDestination('Mia', null, false, true, origin, { ...allEnabled, calendar: false, vp: false, notify: false, notes: false }),
    '/Mia/settings',
  );
  assert.equal(
    getAccountDestination('Mia', null, false, true, origin, { vp: false, calendar: false, notify: false, notes: false, converter: false }),
    '/Mia/settings',
  );
  assert.equal(
    getAccountDestination('Mia', null, false, true, origin, { ...allEnabled, vp: false }),
    '/Mia/calendar',
  );
  assert.equal(
    getAccountDestination('Mia', '/Mia/vp/abos', false, true, origin, { ...allEnabled, vp: false }),
    '/Mia/vp/abos',
  );
  assert.equal(
    getAccountDestination('Mia', '/Mia/calendar', false, true, origin, { ...allEnabled, calendar: false }),
    '/Mia/vp/',
  );
  assert.equal(
    getAccountDestination('Mia', '/Mia/vp/abos?x=1', false, true, origin, { ...allEnabled, notify: false }),
    '/Mia/calendar',
  );
  assert.equal(
    getAccountDestination('Mia', '/Mia/notes', false, true, origin, { ...allEnabled, notes: false }),
    '/Mia/calendar',
  );
  assert.equal(
    getAccountDestination('Mia', '/Mia/converter', false, true, origin, { ...allEnabled, converter: false }),
    '/Mia/calendar',
  );
  assert.equal(
    getAccountDestination('Mia', '/Mia/settings', false, true, origin, { ...allEnabled, calendar: false, vp: false, notify: false, notes: false, converter: false }),
    '/Mia/settings',
  );
});

test('calendar API requests keep the username prefix across client-side app routes', () => {
  assert.equal(getApiUrl('/Mia/calendar'), '/Mia/calendar');
  assert.equal(getApiUrl('/Mia/settings'), '/Mia/calendar');
  assert.equal(getApiUrl('/Mia/vp/abos'), '/Mia/calendar');
  assert.equal(getApiUrl('/Mia/notes'), '/Mia/calendar');
  assert.equal(getApiUrl('/Mia/converter'), '/Mia/calendar');
  assert.equal(getApiUrl('/Mia/notes/0123456789abcdef0123456789abcdef'), '/Mia/calendar');
  assert.equal(getApiUrl('/login'), '');
});
