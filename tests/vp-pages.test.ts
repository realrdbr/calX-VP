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
import {
  renderTeacherLessonCell, renderTeacherPage, renderTeacherWeekTable,
} from '../server/vp/pages/teacher-page.ts';
import {
  createCsrfToken, escapeHtml, isAllowedVpPath, makeCookie, parseCookieHeader,
  renderHtmlResponse, renderVpHtmlResponse, renderVpNavigation,
} from '../server/vp/pages/web-utils.ts';
import { prefixRootRelativeUrls } from '../server/usernameRoute.ts';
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

test('class filters and teacher/room tables preserve escaped lesson and omit missing plan timestamps', () => {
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
  assert.doesNotMatch(table, /Planstand: 00\.00\.0000/);
});

test('lesson changes mark only changed fields in amber and keep complete changes red', () => {
  const partial = { ...lesson('104'), änderung: true, raumänderung: true };
  const partialHtml = renderWeekTable(
    new Map([['2026-09-14', plan(partial)]]),
    '11a',
    [],
  );
  assert.match(partialHtml, /week-lesson week-lesson--partial/);
  assert.match(partialHtml, /<span class="changed-field">104<\/span>/);
  assert.match(partialHtml, /<span class="changed-field">Raum<\/span><strong class="changed-field">104<\/strong>/);
  const teacherChange = renderTeacherLessonCell([
    { ...lesson(), änderung: true, lehreränderung: true },
  ], undefined, { showTeachers: true });
  assert.match(teacherChange, /<span class="changed-field">AB<\/span>/);
  assert.match(teacherChange, /<span class="changed-field">Lehrer<\/span>/);

  const subjectChange = { ...lesson(), änderung: true, fachänderung: true };
  const subjectChangedClassCell = renderWeekTable(
    new Map([['2026-09-14', plan(subjectChange)]]),
    '11a',
    [],
  );
  assert.match(subjectChangedClassCell, /week-lesson week-lesson--changed/);
  assert.doesNotMatch(subjectChangedClassCell, /week-lesson--partial/);
  const subjectChangedTeacherCell = renderTeacherLessonCell([subjectChange]);
  assert.match(subjectChangedTeacherCell, /week-lesson week-lesson--changed/);
  assert.doesNotMatch(subjectChangedTeacherCell, /week-lesson--partial/);
  const subjectChangedRoomCell = renderTeacherWeekTable(
    roomTablePlans(new Map([['2026-09-14', plan(subjectChange)]])),
    '101',
    false,
    true,
    true,
    undefined,
    true,
  );
  assert.match(subjectChangedRoomCell, /week-lesson week-lesson--partial/);
  const unexpectedRoomAssignment = {
    ...lesson(),
    änderung: true,
    klassenänderung: true,
    lehreränderung: true,
  };
  const unexpectedRoomCell = renderTeacherWeekTable(
    roomTablePlans(new Map([['2026-09-14', plan(unexpectedRoomAssignment)]])),
    '101',
    false,
    true,
    true,
    undefined,
    true,
  );
  assert.match(unexpectedRoomCell, /week-lesson week-lesson--changed/);
  assert.doesNotMatch(unexpectedRoomCell, /week-lesson--partial/);

  const complete = {
    ...lesson('104'),
    änderung: true,
    fachänderung: true,
    klassenänderung: true,
    lehreränderung: true,
    raumänderung: true,
  };
  const completeHtml = renderWeekTable(
    new Map([['2026-09-14', plan(complete)]]),
    '11a',
    [],
  );
  assert.match(completeHtml, /week-lesson week-lesson--changed/);
  assert.doesNotMatch(completeHtml, /week-lesson--partial/);
});

test('teacher schedule and room catalogue keep weekly grid with missing days', () => {
  const week = new Map([
    ['2026-09-14', plan(lesson())],
    ['2026-09-15', null],
  ]);
  const table = renderTeacherWeekTable(week, 'AB');
  assert.equal((table.match(/class="period-head"/g) ?? []).length, 9);
  assert.match(table, /Planstand: 14\.09\.2026 07:00/);
  assert.doesNotMatch(table, /Planstand: 00\.00\.0000|plan-placeholder--hidden/);
  assert.match(table, /Stundeninfo &lt;sicher&gt;/);
  assert.deepEqual(availableRooms(week), ['101']);
  assert.equal(roomTablePlans(week).get('2026-09-15'), null);
});

test('normal class timetable fills days without a daily substitution plan', () => {
  const week = new Map([
    ['2026-09-14', plan(lesson())],
    ['2026-09-15', null],
  ]);
  const regularPlan = plan(lesson('203', 'Physik'));
  const fallbackWeek = new Map([['2026-09-15', regularPlan]]);
  const lessons = collectWeekLessons(week, '11a', [], () => fallbackWeek);
  assert.equal(lessons[1]?.['2026-09-15']?.[0]?.fach, 'Physik');
  assert.deepEqual(lessons[1]?.['2026-09-15']?.[0]?.klassen, ['11a']);
  const html = renderWeekTable(week, '11a', [], undefined, false, () => fallbackWeek);
  assert.match(html, /Physik/);
  assert.match(html, /11a/);
  assert.doesNotMatch(html, /Planstand: 00\.00\.0000/);
  const noDailyPlans = renderPlanPage(monday, {
    selectedClass: '11a',
    data: {
      weekPlans: new Map([['2026-09-14', null]]),
      cataloguePlans: [plan(lesson())],
      normalWeekFor: () => new Map([['2026-09-14', regularPlan]]),
    },
  });
  assert.match(noDailyPlans, /Physik/);
  assert.doesNotMatch(noDailyPlans, /Für diese Woche liegen keine Plandaten vor/);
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
  for (const pageHtml of [html, planHtml]) {
    assert.match(pageHtml, /<nav class="nav"/);
    assert.doesNotMatch(pageHtml, /class="(?:desktop-nav|mobile-nav)"/);
    assert.doesNotMatch(pageHtml, /<nav class="calendar-bottom-nav/);
  }

  const shell = renderHtmlResponse(planHtml, { path: '/', basePath: '/alice/vp' }).body;
  assert.match(shell, /class="calle-app-shell"/);
  assert.match(shell, /class="[^"]*\bcalle-subnav\b[^"]*"/);
  assert.match(shell, /href="\/alice\/vp\/lehrer"/);
  assert.match(shell, /\/alice\/calendar/);
});

test('VP header actions escape session data and leave page navigation to the shared shell', () => {
  const nav = renderVpNavigation({
    active: 'rooms',
    sessionUsername: '<alice>',
    csrfToken: '<csrf>',
    canChangePin: true,
    pinModal: '<dialog data-pin-modal></dialog>',
  });
  assert.match(nav, /<nav class="nav" data-session-user="&lt;alice&gt;">/);
  assert.match(nav, /value="&lt;csrf&gt;"/);
  assert.match(nav, /<dialog data-pin-modal>/);
  assert.match(nav, /data-theme-toggle/);
  assert.doesNotMatch(nav, /<nav class="calendar-bottom-nav/);
});

test('plan filter controls render named presets with active preset deletion', () => {
  const html = renderPlanPage(monday, {
    selectedClass: '11a',
    logoutCsrfToken: 'csrf-token',
    showFilterPresets: true,
    savedFilters: [{ name: 'Mathe', class_name: '11a', subject_keys: ['subject:MA'] }],
    activeFilterName: 'Mathe',
    selectedSubjectKeys: ['subject:MA'],
    data: { weekPlans: new Map([['2026-09-14', plan(lesson())]]) },
  });
  assert.match(html, /value="Mathe" selected/);
  assert.match(html, /data-preset-delete-open/);
  assert.match(html, /data-preset-delete-dialog/);
  assert.match(html, /name="subject_key" value="subject:MA"/);
  assert.match(html, /\.filter-preset-controls\[hidden\]\s*\{\s*display:none !important;\s*\}/);
  const filterLabelIndex = html.indexOf('<summary class="filter-summary">Fächer filtern</summary>');
  const presetSelectIndex = html.indexOf('data-preset-select');
  const clearFilterIndex = html.indexOf('class="filter-toggle-button"');
  assert.ok(filterLabelIndex < presetSelectIndex && presetSelectIndex < clearFilterIndex);
  assert.match(html, /form="plan-filter-preset-form"/);
  assert.match(html, /class="nav-group nav-group--actions"/);
});

test('VP navigation exposes responsive admin actions and one shared unlock dialog', () => {
  const locked = renderVpNavigation({
    active: 'classes',
    sessionUsername: 'admin',
    csrfToken: 'csrf-token',
    isAdmin: true,
  });
  assert.equal((locked.match(/data-admin-open/g) ?? []).length, 1);
  assert.equal((locked.match(/action="\/admin-mode\/unlock"/g) ?? []).length, 1);
  assert.equal((locked.match(/name="admin_password"/g) ?? []).length, 1);
  assert.match(locked, /class="admin-mode-dialog" data-admin-dialog/);
  assert.match(locked, /name="csrf_token" value="csrf-token"/);
  assert.doesNotMatch(locked, /action="\/admin-mode\/exit"/);

  const active = renderVpNavigation({
    active: 'classes',
    sessionUsername: 'admin',
    csrfToken: 'csrf-token',
    isAdmin: true,
    adminMode: true,
    adminModeExpiresAt: 1_800_000_000_000,
  });
  assert.equal((active.match(/action="\/admin-mode\/exit"/g) ?? []).length, 1);
  assert.equal((active.match(/data-admin-countdown data-admin-expires-at="1800000000000">Admin: --:--/g) ?? []).length, 1);
  assert.match(active, /class="nav-button nav-button--admin-active"/);
  assert.doesNotMatch(active, /<button[^>]*data-admin-open|name="admin_password"|data-calendar-exit-path/);
  assert.match(active, /href="http:\/\/127\.0\.0\.1:3000\/admin\/calendar\?admin=1"/);
  const prefixed = prefixRootRelativeUrls(active, '/admin/vp');
  assert.match(prefixed, /action="\/admin\/vp\/admin-mode\/exit"/);
});

test('room schedule provides a room choice, full timetable, and escaped URL values', async () => {
  const week = new Map([['2026-09-14', plan(lesson('101'))]]);
  const data = await loadRoomScheduleData(monday, {
    getWeekPlans: () => week,
    getOfficialWeeklyPlans: () => week,
  });
  const html = renderRoomSchedulePage(monday, '101', { data });
  assert.match(html, /<title>Raumplan<\/title>/);
  assert.match(html, /Raum 101/);
  assert.match(html, /class="week-table"/);
  assert.match(html, /Tagesinfo &lt;sicher&gt;/);
  assert.match(html, /Freie Räume/);
  assert.match(html, /href="\/raeume\?frei=1"/);
  const malicious = '"><script>alert(1)</script>';
  const unsafeWeek = new Map([['2026-09-14', plan(lesson(malicious))]]);
  const escaped = renderRoomSchedulePage(monday, malicious, {
    data: { weekPlans: unsafeWeek, nextWeekPlans: new Map() },
  });
  assert.doesNotMatch(escaped, /<script>alert/);
  assert.match(escaped, /%3Cscript%3E/);

  const unexpectedAssignment = { ...lesson('101'), änderung: true, raumänderung: true };
  const changedRoomHtml = renderRoomSchedulePage(monday, '101', {
    data: { weekPlans: new Map([['2026-09-14', plan(unexpectedAssignment)]]), nextWeekPlans: new Map() },
  });
  assert.match(changedRoomHtml, /week-lesson week-lesson--changed/);
  assert.doesNotMatch(changedRoomHtml, /<details class="week-lesson week-lesson--partial"/);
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
  assert.match(html, /<nav class="nav"/);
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
  assert.match(subscriptions, /class="stack subscriptions-form"/);
  assert.doesNotMatch(subscriptions, /<section class="panel">/);
  assert.match(subscriptions, /<nav class="nav"/);
  assert.match(subscriptions, /<h1>Notify<\/h1>/);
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
  assert.match(response.body, /href="http:\/\/127\.0\.0\.1:3000\/\?settings=1"/);
  assert.match(response.body, /class="calle-user-name"[^>]*>alice<\/a>/);
  assert.match(response.body, /action="\/vp\/logout"/);
  assert.match(response.body, /name="csrf_token" value="logout-csrf"/);
  assert.match(response.body, /class="[^"]*\bcalle-section-nav\b[^"]*"/);
  assert.match(response.body, /class="calle-app-dock"/);
  assert.match(response.body, /@view-transition\{navigation:auto\}/);
  assert.match(response.body, /action="\/vp\/login"/);
  assert.match(response.body, /fetch\('\/vp\/api\/session-status'/);
  assert.match(response.headers['Content-Security-Policy'] as string, /frame-ancestors 'none'/);
  assert.doesNotMatch(response.body, /<iframe|embed=1/);

  const userScopedResponse = renderVpHtmlResponse(
    '/',
    '<!doctype html><html><head></head><body><header class="topbar"><nav class="nav" data-session-user="alice"></nav></header><main></main></body></html>',
    { basePath: '/alice/vp', nonce: 'vpnonce' },
  );
  assert.match(userScopedResponse.body, /href="http:\/\/127\.0\.0\.1:3000\/alice\/calendar\?settings=1"/);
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
  assert.equal(renderVpHtmlResponse('/abos/test', '<html><head></head><body>test sent</body></html>').status, 200);
  assert.equal(renderVpHtmlResponse('/.env', '<html>secret</html>').status, 404);
  assert.equal(renderHtmlResponse('<html>secret</html>', { path: '/.env' }).status, 404);
  assert.equal(renderVpHtmlResponse('/.env', '<html>secret</html>').body, 'Not Found');
});
