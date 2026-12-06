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
});

test('calendar API requests keep the username prefix across client-side app routes', () => {
  assert.equal(getApiUrl('/Mia/calendar'), '/Mia/calendar');
  assert.equal(getApiUrl('/Mia/settings'), '/Mia/calendar');
  assert.equal(getApiUrl('/Mia/vp/abos'), '/Mia/calendar');
  assert.equal(getApiUrl('/login'), '');
});
