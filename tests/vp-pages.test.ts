import assert from 'node:assert/strict';
import test from 'node:test';
import { renderLogin, renderSubscriptions } from '../server/vp/pages/account-page.ts';
import { renderLegalPage, renderLegalText } from '../server/vp/pages/legal.ts';
import {
  collectWeekLessons, getAvailableClasses, renderPlanPage, renderWeekTable,
} from '../server/vp/pages/plan-page.ts';
import {
  availableRooms, loadRoomScheduleData, renderRoomSchedulePage, roomTablePlans,
} from '../server/vp/pages/room-schedule-page.ts';
import { getFreeRoomsForPage, renderRoomsPage } from '../server/vp/pages/rooms-page.ts';
import { renderTeacherPage, renderTeacherWeekTable } from '../server/vp/pages/teacher-page.ts';
import {
  createCsrfToken, escapeHtml, isAllowedVpPath, makeCookie, parseCookieHeader,
  renderHtmlResponse, renderVpHtmlResponse,
} from '../server/vp/pages/web-utils.ts';
import type { TimetablePlan } from '../server/vp/pages/schedule-utils.ts';

const monday = new Date(2026, 8, 14);
const stamp = new Date(2026, 8, 14, 7);
const lesson = (room = '101', subject = 'Mathe') => ({
  fach: subject,
  klassen: ['11a'],
  lehrer: ['AB'],
  räume: [room],
  beginn: '08:00',
  ende: '09:00',
  änderung: false,
  ausfall: false,
  info: 'Stundeninfo <sicher>',
});
const plan = (...lessons: ReturnType<typeof lesson>[]): TimetablePlan => ({
  klassen: { '11a': { stunden: { 1: lessons } } },
  zeitstempel: stamp,
  zusatzinfo: 'Tagesinfo <sicher>',
});

test('escaping, legal data, and acknowledgement preserve safe markup', () => {
  assert.equal(escapeHtml(`'"><script>`), '&#x27;&quot;&gt;&lt;script&gt;');
  assert.equal(renderLegalText('{VALUE}. Danach.', { VALUE: 'Text!' }), 'Text! Danach.');
  const page = renderLegalPage({ imprint: true, env: {
    PRIVACY_CONTROLLER: '<script>Person</script>', PRIVACY_ADDRESS: 'Musterweg 1',
    SUPPORT_MAIL: 'help@example.test',
  } });
  assert.match(page, /&lt;script&gt;Person&lt;\/script&gt;/);
  assert.doesNotMatch(page, /<script>Person/);
  const ack = renderLegalPage({ infoAckRequired: true, infoCsrfToken: `" autofocus` });
  assert.match(ack, /action="\/info\/gelesen"/);
  assert.match(ack, /value="&quot; autofocus"/);
});

test('class filters and teacher/room tables preserve escaped lesson and day details', () => {
  const week = new Map([
    ['2026-09-14', plan(lesson('101', '<Math>'))],
    ['2026-09-15', null],
  ]);
  assert.deepEqual(getAvailableClasses(week), ['11a']);
  assert.equal(collectWeekLessons(week, '11a', [])[1]['2026-09-14'].length, 1);
  const table = renderWeekTable(week, '11a', []);
  assert.match(table, /&lt;Math&gt;/);
  assert.match(table, /Tagesinfo &lt;sicher&gt;/);
  assert.match(table, /15\.09\./);
});

test('teacher schedule and room catalogue keep weekly grid with missing days', () => {
  const week = new Map([
    ['2026-09-14', plan(lesson())],
    ['2026-09-15', null],
  ]);
  const table = renderTeacherWeekTable(week, 'AB');
  assert.equal((table.match(/class="period-head"/g) ?? []).length, 9);
  assert.match(table, /Planstand: 14\.09\.2026 07:00/);
  assert.match(table, /class="plan-placeholder--hidden" aria-hidden="true"/);
  assert.match(table, /Stundeninfo &lt;sicher&gt;/);
  assert.deepEqual(availableRooms(week), ['101']);
  assert.equal(roomTablePlans(week).get('2026-09-15'), null);
});

test('page renderers accept injected data and nonce every executable script', () => {
  const week = new Map([['2026-09-14', plan(lesson())]]);
  const html = renderTeacherPage(monday, 'AB', { nonce: 'knownnonce', data: { weekPlans: week } });
  assert.match(html, /Lehrer AB/);
  assert.match(html, /nonce="knownnonce"/);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
  const planHtml = renderPlanPage(monday, {
    selectedClass: '11a', data: { weekPlans: week },
  });
  assert.match(planHtml, /data-plan-class-select/);
  assert.match(planHtml, /Fächer filtern/);
  assert.ok([...planHtml.matchAll(/<script\b([^>]*)>/g)].every(match => /\bnonce=/.test(match[1])));
});

test('room schedule provides a room choice, full timetable, and escaped URL values', () => {
  const week = new Map([['2026-09-14', plan(lesson('101'))]]);
  const data = loadRoomScheduleData(monday, {
    getWeekPlans: () => week,
    getOfficialWeeklyPlans: () => week,
  });
  const html = renderRoomSchedulePage(monday, '101', { data });
  assert.match(html, /<title>Raumplan<\/title>/);
  assert.match(html, /Raum 101/);
  assert.match(html, /class="week-table"/);
  assert.match(html, /Tagesinfo &lt;sicher&gt;/);
  assert.match(html, /Freie Räume/);
  const malicious = '"><script>alert(1)</script>';
  const unsafeWeek = new Map([['2026-09-14', plan(lesson(malicious))]]);
  const escaped = renderRoomSchedulePage(monday, malicious, {
    data: { weekPlans: unsafeWeek, nextWeekPlans: new Map() },
  });
  assert.doesNotMatch(escaped, /<script>alert/);
  assert.match(escaped, /%3Cscript%3E/);
});

test('free-room view keeps the selected date/hour and never renders room cards on errors', () => {
  let freeRoomCalls = 0;
  const dependencies = {
    findFreeRoomsInPlan: () => { freeRoomCalls += 1; return [102]; },
    findOccupiedRoomsInPlan: (_plan: TimetablePlan, period: number) => new Set([period]),
  };
  const sourcePlan = plan(lesson());
  assert.deepEqual(getFreeRoomsForPage(sourcePlan, monday, 2, dependencies), [102]);
  assert.deepEqual(getFreeRoomsForPage(sourcePlan, monday, 2, dependencies), [102]);
  assert.equal(freeRoomCalls, 1, 'cached computation must be reused for identical plan/hour keys');
  const html = renderRoomsPage(monday, 4, {
    freeRooms: [101, 102],
    planVersion: 'version-1',
    planDescription: 'Grundlage: normaler Stundenplan',
    goodRooms: new Set([102]),
    nonce: 'roomsnonce',
  });
  assert.match(html, /name="datum" value="2026-09-14"/);
  assert.match(html, /value="4" selected/);
  assert.match(html, /Grundlage: normaler Stundenplan/);
  assert.match(html, /room-card--good/);
  assert.match(html, /nonce="roomsnonce"/);
  const errorPage = renderRoomsPage(monday, 4, { errorMessage: 'Abruf fehlgeschlagen' });
  assert.match(errorPage, /Abruf fehlgeschlagen/);
  assert.doesNotMatch(errorPage, /class="room-card /);
});

test('account pages retain PIN and subscription forms while escaping dynamic values', () => {
  const login = renderLogin(undefined, { username: '<alice>', pinStep: true, lockedSeconds: 30 });
  assert.match(login, /PIN für &lt;alice&gt;/);
  assert.match(login, /data-lock-status/);
  assert.match(login, /class="login-product-logo"><svg/);
  assert.match(login, /href="\/icons\/favicon\.png"/);
  assert.doesNotMatch(login, /logo_(?:white|dark)\.webp/);
  const subscriptions = renderSubscriptions(
    {
      id: 1, username: 'alice', class_name: '11a', active: true,
      ntfy_topic: 'topic<1>', ntfy_username: 'user', ntfy_password: 'secret', vp_only: true,
    },
    ['11a'], ['11a'], { '11a': [{ key: 'subject:MA', label: 'MA' }] },
    { '11a': new Set(['subject:MA']) },
    {
      lesson_notifications_enabled: true, lesson_notification_times: ['07:00'],
      daily_summary_day_before: false, calendar_notifications_enabled: false,
      calendar_notification_time: '08:00', calendar_notification_days_before: 1,
      calendar_notification_types: [],
    },
    [], 'csrf', 'https://ntfy.example.test', { canChangePin: true, nonce: 'accountnonce' },
  );
  assert.match(subscriptions, /&lt;1&gt;/);
  assert.match(subscriptions, /name="csrf_token" value="csrf"/);
  assert.match(subscriptions, /data-pin-modal/);
  assert.doesNotMatch(subscriptions, /\son[a-z]+=/i);
  const calendarSubscriptions = renderSubscriptions(
    {
      id: 2, username: 'bob', class_name: '11a', active: true,
      ntfy_topic: 'topic', ntfy_username: 'user', ntfy_password: 'secret', vp_only: false,
    },
    [], [], {}, {},
    {
      lesson_notifications_enabled: false, lesson_notification_times: [],
      daily_summary_day_before: false, calendar_notifications_enabled: true,
      calendar_notification_time: '09:00', calendar_notification_times: { exam: '10:00' },
      calendar_notification_days_before: 2, calendar_notification_days_before_by_type: { exam: 5 },
      calendar_notification_types: ['exam'],
    },
    [{ id: 'exam', label: '<Klausur>' }], 'csrf', 'https://ntfy.example.test',
  );
  assert.match(calendarSubscriptions, /&lt;Klausur&gt;/);
  assert.match(calendarSubscriptions, /calendar_notification_days_before__exam/);
  assert.doesNotMatch(calendarSubscriptions, /<Klausur>/);
});

test('mounted VP pages share app navigation and stay under the single /vp route', () => {
  const response = renderVpHtmlResponse(
    '/',
    '<!doctype html><html><head></head><body><header class="topbar"><nav class="nav" data-session-user="alice"><form method="post" action="/logout"><input type="hidden" name="csrf_token" value="logout-csrf"><button>Abmelden</button></form></nav></header><main><form action="/login"></form></main></body></html>',
    { basePath: '/vp', nonce: 'vpnonce' },
  );
  assert.equal(response.status, 200);
  assert.match(response.body, /class="calle-app-shell"/);
  assert.match(response.body, /href="\/vp\/"/);
  assert.match(response.body, /href="\/vp\/abos"/);
  assert.match(response.body, /href="\.\.\/\?settings=1"/);
  assert.match(response.body, /class="calle-user-name"[^>]*>alice<\/a>/);
  assert.match(response.body, /action="\/vp\/logout"/);
  assert.match(response.body, /name="csrf_token" value="logout-csrf"/);
  assert.match(response.body, /class="calle-section-nav"/);
  assert.match(response.body, /class="calle-app-dock"/);
  assert.match(response.body, /@view-transition\{navigation:auto\}/);
  assert.match(response.body, /action="\/vp\/login"/);
  assert.match(response.body, /fetch\('\/vp\/api\/session-status'/);
  assert.match(response.headers['Content-Security-Policy'] as string, /frame-ancestors 'none'/);
  assert.doesNotMatch(response.body, /<iframe|embed=1/);
});

test('request-agnostic cookie and response helpers enforce nonce CSP and not-found paths', () => {
  const token = createCsrfToken();
  assert.ok(token.length >= 40);
  const cookie = makeCookie('session', 'a;b', 60, { httpOnly: true, secure: true });
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.equal(parseCookieHeader('session=a%3Bb').session, 'a;b');
  const response = renderHtmlResponse('<html><head></head><body><script>alert(1)</script></body></html>', { nonce: 'nonce123' });
  const csp = response.headers['Content-Security-Policy'] as string;
  assert.match(csp, /script-src 'self' 'nonce-nonce123'/);
  assert.doesNotMatch(csp, /unsafe-inline/);
  assert.ok([...response.body.matchAll(/<script\b([^>]*)>/g)].every(match => /nonce="nonce123"/.test(match[1])));
  assert.ok([...response.body.matchAll(/<style\b([^>]*)>/g)].every(match => /nonce="nonce123"/.test(match[1])));
  assert.equal(isAllowedVpPath('/etc/passwd'), false);
  assert.equal(isAllowedVpPath('/.env'), false);
  assert.equal(renderVpHtmlResponse('/.env', '<html>secret</html>').status, 404);
  assert.equal(renderHtmlResponse('<html>secret</html>', { path: '/.env' }).status, 404);
  assert.equal(renderVpHtmlResponse('/.env', '<html>secret</html>').body, 'Not Found');
});
