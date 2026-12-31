import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import {
  createVpApp,
  defaultFreeRoomSelection,
  defaultVpTargetDate,
  parseFreeRoomHourEnds,
  startVpServer,
  type VPDependencies,
  type VPSession,
  type VPUser,
} from '../server/vp/app.ts';
import { renderVpHtmlResponse } from '../server/vp/pages/web-utils.ts';

const user: VPUser = {
  id: 7,
  username: 'student',
  class_name: '10a',
  active: true,
  ntfy_topic: 'topic',
  ntfy_username: 'reader',
  ntfy_password: 'password',
  vp_only: false,
  must_change_pin: false,
  info_acknowledged: true,
};

const session: VPSession = { user, csrf_token: 'csrf-token' };
let observedLoginIp = '';

function dependencies(lockSeconds = 0, env: NodeJS.ProcessEnv = { COOKIE_SECURE: 'false' }): VPDependencies {
  return {
    env,
    rootDir: '.',
    store: {
      getSession: async (token) => token === 'valid-session' ? session : null,
      ipLockRemainingSeconds: (ip) => { observedLoginIp = ip; return lockSeconds; },
      getLoginIdentity: async (username) => [username, true],
      recordFailedLoginAttempt: () => {},
      authenticate: async () => user,
      createSession: async () => ['new-session', 'new-csrf'],
      deleteSession: () => {},
      deleteUserSessions: () => {},
      acknowledgeInfo: () => {},
      changeVpOnlyPin: () => {},
      setRequiredCalendarPin: () => {},
      getCalendarEventTypes: () => [],
      getSelectedClasses: async () => [[], false],
      getSelectedTeachers: async () => [],
      getSubjectSelections: async () => [{}, false],
      getSavedPlanFilters: async () => [],
      savePlanFilter: () => {},
      deletePlanFilter: () => {},
      getCalendarCourseIds: async () => new Set(),
      loadNotifySettings: async () => [{
        lesson_notifications_enabled: true,
        lesson_notification_times: ['07:00', '09:10', '11:00', '13:15'],
        daily_summary_day_before: false,
        calendar_notifications_enabled: false,
        calendar_notification_time: '16:00',
        calendar_notification_days_before: 1,
        calendar_notification_types: [],
      }, false],
      replaceSubjects: () => {},
      replaceCalendarCourseIds: () => {},
      saveSubscriptionPreferences: () => {},
      infoAcknowledged: () => true,
    },
    pages: {
      renderLogin: (options) => `<!doctype html><html><head></head><body>${options.error ?? 'login'}</body></html>`,
      renderSubscriptions: () => '<!doctype html><html><head></head><body>subscriptions</body></html>',
      renderRequiredPin: () => '<!doctype html><html><head></head><body>pin</body></html>',
      renderPlanPage: () => '<!doctype html><html><head><style nonce="renderer-nonce">.x{}</style></head><body><header class="topbar"></header><script nonce="renderer-nonce">1</script>plan</body></html>',
      renderTeacherPage: () => '<!doctype html><html><head></head><body>teacher</body></html>',
      renderRoomsPage: () => '<!doctype html><html><head></head><body>rooms</body></html>',
      renderRoomSchedulePage: () => '<!doctype html><html><head></head><body>room schedule</body></html>',
      renderLegalPage: () => '<!doctype html><html><head></head><body>legal</body></html>',
      renderHtmlResponse: (html, options) => renderVpHtmlResponse(options.path, html, {
        nonce: options.nonce,
        basePath: options.basePath,
      }).body,
    },
    data: {
      getWeekPlansForPage: () => [],
      getWeekVersion: () => 'version',
      getSubjectCatalogPlans: () => [],
      availableClasses: () => [],
      availableTeachers: () => [],
      subjectOptions: () => [],
      subjectKey: (courseId) => courseId,
      getRoomPlanForPage: () => null,
      getRoomPlanVersion: () => 'version',
      getFreeRooms: () => [],
    },
    notifier: { ensureReaderCredentials: () => {}, sendUserTest: () => {} },
  };
}

async function withServer(
  run: (baseUrl: string) => Promise<void>,
  lockSeconds = 0,
  env: NodeJS.ProcessEnv = { COOKIE_SECURE: 'false' },
): Promise<void> {
  await withDependencies(dependencies(lockSeconds, env), run);
}

async function withDependencies(
  deps: VPDependencies,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = createServer(createVpApp(deps));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test('session status is private and reports unauthenticated requests without a body', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/session-status`);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await response.text(), '');
  });
});

test('React VP API returns JSON auth errors and session metadata without exposing ntfy credentials', async () => {
  await withServer(async (baseUrl) => {
    const unauthenticated = await fetch(`${baseUrl}/api/react/plan`);
    assert.equal(unauthenticated.status, 401);
    assert.deepEqual(await unauthenticated.json(), { error: 'Anmeldung erforderlich.' });

    const sessionResponse = await fetch(`${baseUrl}/api/react/session`, {
      headers: { Cookie: 'calle_session=valid-session' },
    });
    assert.equal(sessionResponse.status, 200);
    assert.deepEqual(await sessionResponse.json(), {
      user: {
        username: 'student',
        className: '10a',
        vpOnly: false,
        features: { vp: true, calendar: true, notify: true, notes: true, converter: true, background: true },
        displayPreferences: { vpBlockMode: true, vpShowTimes: false },
      },
      csrfToken: 'csrf-token',
      infoAcknowledged: true,
    });
  });
});

test('disabled account features block VP and notify APIs without breaking session reads or logout', async () => {
  const deps = dependencies();
  let overrides: Record<string, boolean> = { vp: false, notify: false, calendar: true, notes: true, converter: true, background: true };
  deps.store.getUserFeatures = async () => overrides;

  await withDependencies(deps, async (baseUrl) => {
    const sessionResponse = await fetch(`${baseUrl}/api/react/session`, {
      headers: { Cookie: 'calle_session=valid-session' },
    });
    assert.equal(sessionResponse.status, 200);
    const sessionBody = await sessionResponse.json() as { user?: { features?: Record<string, boolean> } };
    assert.deepEqual(sessionBody.user?.features, overrides);

    for (const path of ['/api/react/plan', '/api/react/teacher', '/api/react/rooms', '/api/react/subscriptions', '/api/plan-version', '/api/room-version']) {
      const response = await fetch(`${baseUrl}${path}`, {
        headers: { Cookie: 'calle_session=valid-session' },
      });
      assert.equal(response.status, 403, path);
      if (path.startsWith('/api/react/')) {
        assert.deepEqual(await response.json(), {
          error: 'Diese Funktion ist für dein Konto deaktiviert.',
          code: 'FEATURE_DISABLED',
        });
      } else {
        await response.text();
      }
    }

    const blockedPost = await fetch(`${baseUrl}/api/react/plan-filters`, {
      method: 'POST',
      headers: {
        Cookie: 'calle_session=valid-session',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'csrf_token=csrf-token&class_name=10a',
    });
    assert.equal(blockedPost.status, 403);
    assert.deepEqual(await blockedPost.json(), {
      error: 'Diese Funktion ist für dein Konto deaktiviert.',
      code: 'FEATURE_DISABLED',
    });

    overrides = { vp: true, notify: false, calendar: false, notes: false, converter: false };
    const planResponse = await fetch(`${baseUrl}/api/react/plan`, {
      headers: { Cookie: 'calle_session=valid-session' },
    });
    assert.notEqual(planResponse.status, 403);
    const notifyResponse = await fetch(`${baseUrl}/api/react/subscriptions`, {
      headers: { Cookie: 'calle_session=valid-session' },
    });
    assert.equal(notifyResponse.status, 403);
    assert.equal((await notifyResponse.json() as { code?: string }).code, 'FEATURE_DISABLED');
  });
});

test('React plan API serializes Map and Date values and preserves selected class cookies', async () => {
  const deps = dependencies();
  deps.data.loadPlanPageData = async () => ({
    weekPlans: new Map([['2026-01-05', { datum: new Date('2026-01-05T00:00:00.000Z') }]]),
    cataloguePlans: [],
  });
  deps.data.availableClasses = () => ['10a'];
  deps.data.subjectOptions = () => [];
  deps.data.getWeekVersion = () => 'react-plan-version';

  await withDependencies(deps, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/react/plan?woche=2026-W02`, {
      headers: { Cookie: 'calle_session=valid-session' },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);
    assert.match(response.headers.get('set-cookie') ?? '', /selected_class_student=10a/);
    const payload = await response.json() as {
      selectedClass: string;
      version: string;
      weekPlans: Record<string, { datum: string }>;
    };
    assert.equal(payload.selectedClass, '10a');
    assert.equal(payload.version, 'react-plan-version');
    assert.equal(payload.weekPlans['2026-01-05']?.datum, '2026-01-05T00:00:00.000Z');
  });
});

test('React plan API uses stored subject selections over a stale subject cookie', async () => {
  const deps = dependencies();
  deps.data.loadPlanPageData = async () => ({
    weekPlans: new Map([['2026-01-05', {
      klassen: {
        '10a': { stunden: { 1: [{ fach: 'Mathe', lehrer: ['AB'], klassen: ['10a'] }] } },
      },
    }]]),
    cataloguePlans: [],
  });
  deps.data.availableClasses = () => ['10a'];
  deps.data.subjectOptions = () => [
    { key: 'subject:MA', label: 'Mathe' },
    { key: 'subject:DE', label: 'Deutsch' },
  ];
  deps.store.getSubjectSelections = async () => [{ '10a': new Set(['subject:MA']) }, true];

  await withDependencies(deps, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/react/plan?woche=2026-W02`, {
      headers: { Cookie: 'calle_session=valid-session; selected_subjects_10a=Garbage%20%28Test%29' },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('set-cookie') ?? '', /selected_subjects_10a=Mathe/);
    const payload = await response.json() as {
      selectedSubjects: string[];
      selectedSubjectKeys: string[];
      filtersActive: boolean;
    };
    assert.deepEqual(payload.selectedSubjects, ['Mathe']);
    assert.deepEqual(payload.selectedSubjectKeys, ['subject:MA']);
    assert.equal(payload.filtersActive, true);
  });
});

test('React plan API ignores an unknown class cookie and falls back to the user class', async () => {
  const deps = dependencies();
  deps.data.loadPlanPageData = async () => ({
    weekPlans: new Map([['2026-01-05', {
      klassen: {
        '10a': { stunden: { 1: [{ fach: 'Mathe', lehrer: ['AB'], klassen: ['10a'] }] } },
      },
    }]]),
    cataloguePlans: [],
  });
  deps.data.availableClasses = () => ['10a'];

  await withDependencies(deps, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/react/plan?woche=2026-W02`, {
      headers: { Cookie: 'calle_session=valid-session; selected_class_student=Garbage' },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('set-cookie') ?? '', /selected_class_student=10a/);
    const payload = await response.json() as {
      selectedClass: string;
      weekPlans: Record<string, { klassen?: Record<string, unknown> }>;
    };
    assert.equal(payload.selectedClass, '10a');
    assert.ok(payload.weekPlans['2026-01-05']?.klassen?.['10a']);
  });
});

test('React preset updates only refresh the selected subjects of the active preset', async () => {
  const presets: Array<{ name: string; class_name: string; subject_keys: string[] }> = [
    { name: 'Mathe', class_name: '10a', subject_keys: ['subject:MA'] },
    { name: 'Deutsch', class_name: '10a', subject_keys: [] },
  ];
  const deps = dependencies();
  deps.store.getSavedPlanFilters = async () => presets;
  deps.store.savePlanFilter = async (_userId, filter) => {
    const index = presets.findIndex(saved => saved.name === filter.name);
    if (index >= 0) presets[index] = { ...filter, subject_keys: [...filter.subject_keys] };
    else presets.push({ ...filter, subject_keys: [...filter.subject_keys] });
  };
  deps.store.deletePlanFilter = async (_userId, name) => {
    const index = presets.findIndex(saved => saved.name === name);
    if (index >= 0) presets.splice(index, 1);
  };
  deps.data.availableClasses = () => ['10a'];
  deps.data.subjectOptions = () => [
    { key: 'subject:MA', label: 'Mathe' },
    { key: 'subject:DE', label: 'Deutsch' },
  ];
  await withDependencies(deps, async (baseUrl) => {
    const post = (body: URLSearchParams, cookie = 'calle_session=valid-session; selected_plan_preset_student=Mathe') => fetch(`${baseUrl}/api/react/filter-preset`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const activeUpdate = await post(new URLSearchParams({
      csrf_token: 'csrf-token',
      intent: 'update',
      preset_name: 'Mathe',
      original_name: 'Mathe',
      class_name: '10a',
      subject_key: 'subject:DE',
    }));
    assert.equal(activeUpdate.status, 200);
    const activePayload = await activeUpdate.json() as {
      activePresetName?: string;
      selectedSubjects?: string[];
      savedFilters: Array<{ name: string; subject_keys: string[] }>;
    };
    assert.equal(activePayload.activePresetName, 'Mathe');
    assert.deepEqual(activePayload.selectedSubjects, ['Deutsch']);
    assert.deepEqual(activePayload.savedFilters.find(filter => filter.name === 'Mathe')?.subject_keys, ['subject:DE']);

    const inactiveUpdate = await post(new URLSearchParams({
      csrf_token: 'csrf-token',
      intent: 'update',
      preset_name: 'Deutsch',
      original_name: 'Deutsch',
      class_name: '10a',
      subject_key: 'subject:DE',
    }));
    assert.equal(inactiveUpdate.status, 200);
    const inactivePayload = await inactiveUpdate.json() as { activePresetName?: string; selectedSubjects?: string[] };
    assert.equal(inactivePayload.activePresetName, undefined);
    assert.equal(inactivePayload.selectedSubjects, undefined);
  });
});

test('class-bound presets: Standard uses the account class and class switches auto-pick a unique preset or Alle', async () => {
  const presets: Array<{ name: string; class_name: string; subject_keys: string[] }> = [];
  const deps = dependencies();
  deps.store.getSavedPlanFilters = async () => presets;
  deps.data.availableClasses = () => ['5', '10a', '10b'];
  deps.data.subjectOptions = () => [
    { key: 'subject:MA', label: 'Mathe' },
    { key: 'subject:5', label: 'Fach 5' },
  ];
  await withDependencies(deps, async (baseUrl) => {
    const post = (body: URLSearchParams, cookie = 'calle_session=valid-session') => fetch(`${baseUrl}/api/react/filter-preset`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const standard = await post(new URLSearchParams({
      csrf_token: 'csrf-token', intent: 'standard', class_name: '5',
    }));
    assert.equal(standard.status, 200);
    const standardPayload = await standard.json() as { selectedClass?: string; activePresetName?: string | null };
    assert.equal(standardPayload.selectedClass, '10a');
    assert.equal(standardPayload.activePresetName, null);

    const noPreset = await post(new URLSearchParams({
      csrf_token: 'csrf-token', intent: 'class', class_name: '5',
    }));
    assert.equal(noPreset.status, 200);
    const noPresetPayload = await noPreset.json() as { selectedClass?: string; activePresetName?: string | null; filtersActive?: boolean };
    assert.equal(noPresetPayload.selectedClass, '5');
    assert.equal(noPresetPayload.activePresetName, '__all__');
    assert.equal(noPresetPayload.filtersActive, false);
    assert.match(noPreset.headers.get('set-cookie') ?? '', /selected_plan_preset_student=__all__/);

    presets.push({ name: 'Mathe5', class_name: '5', subject_keys: ['subject:MA'] });
    const keepAll = await post(
      new URLSearchParams({ csrf_token: 'csrf-token', intent: 'class', class_name: '5' }),
      'calle_session=valid-session; selected_plan_preset_student=__all__',
    );
    assert.equal(keepAll.status, 200);
    const keepAllPayload = await keepAll.json() as { selectedClass?: string; activePresetName?: string | null; filtersActive?: boolean };
    assert.equal(keepAllPayload.selectedClass, '5');
    assert.equal(keepAllPayload.activePresetName, '__all__');
    assert.equal(keepAllPayload.filtersActive, false);

    const unique = await post(new URLSearchParams({
      csrf_token: 'csrf-token', intent: 'class', class_name: '5',
    }));
    assert.equal(unique.status, 200);
    const uniquePayload = await unique.json() as {
      selectedClass?: string;
      activePresetName?: string | null;
      selectedSubjects?: string[];
      filtersActive?: boolean;
    };
    assert.equal(uniquePayload.selectedClass, '5');
    assert.equal(uniquePayload.activePresetName, 'Mathe5');
    assert.deepEqual(uniquePayload.selectedSubjects, ['Mathe']);
    assert.equal(uniquePayload.filtersActive, true);
    assert.match(unique.headers.get('set-cookie') ?? '', /selected_plan_preset_student=Mathe5/);

    presets.push({ name: 'Deutsch5', class_name: '5', subject_keys: ['subject:5'] });
    const multiple = await post(new URLSearchParams({
      csrf_token: 'csrf-token', intent: 'class', class_name: '5',
    }));
    assert.equal(multiple.status, 200);
    const multiplePayload = await multiple.json() as { activePresetName?: string | null; filtersActive?: boolean };
    assert.equal(multiplePayload.activePresetName, '__all__');
    assert.equal(multiplePayload.filtersActive, false);
  });
});

test('React plan, teacher and room APIs expose adjacent school weeks for navigation', async () => {
  const deps = dependencies();
  deps.data.schoolWeek = async date => date;
  deps.data.adjacentSchoolWeek = async (_date, direction) => (
    direction < 0 ? new Date(2026, 11, 21) : new Date(2027, 0, 11)
  );
  deps.data.loadPlanPageData = async () => ({ weekPlans: new Map(), cataloguePlans: [] });
  deps.data.loadTeacherPageData = async () => ({ weekPlans: new Map(), nextWeekPlans: new Map(), cataloguePlans: [] });
  deps.data.loadRoomSchedulePageData = async () => ({
    weekPlans: new Map(),
    nextWeekPlans: new Map(),
    officialWeeklyPlans: [],
    subjectCatalogPlans: [],
  });

  await withDependencies(deps, async (baseUrl) => {
    for (const path of ['/api/react/plan', '/api/react/teacher', '/api/react/rooms']) {
      const response = await fetch(`${baseUrl}${path}?woche=2027-W01`, {
        headers: { Cookie: 'calle_session=valid-session' },
      });
      assert.equal(response.status, 200);
      const payload = await response.json() as { previousWeek?: string; nextWeek?: string };
      assert.equal(payload.previousWeek, '2026-W52');
      assert.equal(payload.nextWeek, '2027-W02');
    }
  });
});

test('React teacher API keeps lesson data map-shaped when plan loading fails', async () => {
  const deps = dependencies();
  deps.data.loadTeacherPageData = async () => {
    throw new Error('test plan-load failure');
  };

  await withDependencies(deps, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/student/vp/api/react/teacher?woche=2026-W02`, {
      headers: { Cookie: 'calle_vp_session=valid-session' },
    });
    assert.equal(response.status, 200);
    const payload = await response.json() as {
      availableTeachers: unknown;
      teacherLessons: unknown;
      errorMessage: string;
    };
    assert.deepEqual(payload.availableTeachers, []);
    assert.deepEqual(payload.teacherLessons, {});
    assert.match(payload.errorMessage, /test plan-load failure/);
  });
});

test('React VP login keeps the username step, authenticates the PIN, and returns a session cookie', async () => {
  const deps = dependencies();
  deps.store.getLoginIdentity = async (username) => [username, true];
  deps.store.authenticate = async () => user;
  deps.store.createSession = async () => ['new-session', 'new-csrf'];

  await withDependencies(deps, async (baseUrl) => {
    const wrongPathUser = await fetch(`${baseUrl}/other/vp/api/react/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'stage=username&username=student',
    });
    assert.equal(wrongPathUser.status, 404);

    const username = await fetch(`${baseUrl}/student/vp/api/react/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'stage=username&username=student',
    });
    assert.equal(username.status, 200);
    assert.deepEqual(await username.json(), { username: 'student', needsPin: true });

    const login = await fetch(`${baseUrl}/student/vp/api/react/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'stage=pin&username=student&pin=1234',
    });
    assert.equal(login.status, 200);
    assert.match(login.headers.get('set-cookie') ?? '', /calle_vp_session=new-session/);
    assert.deepEqual(await login.json(), {
      user: { username: 'student', className: '10a', vpOnly: false, mustChangePin: false, features: { vp: true, calendar: true, notify: true, notes: true, converter: true, background: true } },
      csrfToken: 'new-csrf',
      infoAcknowledged: true,
    });
  });
});

test('React PIN setup receives the session CSRF token and acknowledgement still enforces CSRF', async () => {
  const deps = dependencies();
  const pinSession: VPSession = {
    user: { ...user, must_change_pin: true },
    csrf_token: 'setup-csrf',
  };
  deps.store.getSession = async token => token === 'valid-session' ? pinSession : null;
  let acknowledged = false;
  deps.store.acknowledgeInfo = () => { acknowledged = true; };

  await withDependencies(deps, async (baseUrl) => {
    const setup = await fetch(`${baseUrl}/api/react/session`, {
      headers: { Cookie: 'calle_session=valid-session' },
    });
    assert.equal(setup.status, 428);
    assert.deepEqual(await setup.json(), {
      error: 'Bitte ändere zuerst deine PIN.',
      mustChangePin: true,
      csrfToken: 'setup-csrf',
      user: { username: 'student', className: '10a', vpOnly: false, features: { vp: true, calendar: true, notify: true, notes: true, converter: true, background: true } },
    });

    const rejected = await fetch(`${baseUrl}/api/react/info/acknowledge`, {
      method: 'POST',
      headers: {
        Cookie: 'calle_session=valid-session',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'csrf_token=wrong',
    });
    assert.equal(rejected.status, 403);
    assert.equal(acknowledged, false);

    const accepted = await fetch(`${baseUrl}/api/react/info/acknowledge`, {
      method: 'POST',
      headers: {
        Cookie: 'calle_session=valid-session',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'csrf_token=setup-csrf',
    });
    assert.equal(accepted.status, 200);
    assert.deepEqual(await accepted.json(), { ok: true });
    assert.equal(acknowledged, true);
  });
});

test('authenticated HTML uses strict nonce CSP and unknown paths return 404', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/`, { headers: { Cookie: 'calle_vp_session=valid-session' } });
    assert.equal(response.status, 200);
    const csp = response.headers.get('content-security-policy') ?? '';
    assert.match(csp, /script-src 'self' 'nonce-[^']+'/);
    assert.match(csp, /style-src 'self' 'nonce-[^']+'/);
    assert.doesNotMatch(csp, /unsafe-inline/);
    const html = await response.text();
    const nonce = csp.match(/script-src 'self' 'nonce-([^']+)'/)?.[1];
    assert.ok(nonce);
    assert.ok(html.includes(`<script nonce="${nonce}">`));
    assert.ok(html.includes(`<style nonce="${nonce}">`));
    assert.doesNotMatch(html, /nonce="renderer-nonce"/);

    const calendarSession = await fetch(`${baseUrl}/`, { headers: { Cookie: 'calle_session=valid-session' } });
    assert.equal(calendarSession.status, 200);

    const unknown = await fetch(`${baseUrl}/missing`, { headers: { Cookie: 'calle_vp_session=valid-session' } });
    assert.equal(unknown.status, 404);
    assert.doesNotMatch(await unknown.text(), /plan/);
  });
});

test('username-prefixed VP routes enforce the session identity and keep generated links prefixed', async () => {
  const deps = dependencies();
  deps.pages.renderPlanPage = () => '<!doctype html><html><head></head><body><a href="/lehrer">Lehrer</a><script>fetch(\'/api/session-status\')</script></body></html>';

  await withDependencies(deps, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/student/vp`, {
      headers: { Cookie: 'calle_vp_session=valid-session' },
      redirect: 'manual',
    });

    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /href="\/student\/vp\/lehrer"/);
    assert.match(html, /fetch\('\/student\/vp\/api\/session-status'\)/);

    const mismatched = await fetch(`${baseUrl}/another-user/vp/logout`, {
      method: 'POST',
      headers: {
        Cookie: 'calle_vp_session=valid-session',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'csrf_token=csrf-token',
      redirect: 'manual',
    });
    assert.equal(mismatched.status, 404);
  });
});

test('VP login API binds the account to its username route and establishes the shared session cookie', async () => {
  const deps = dependencies();
  let observedCredentials: { username: string; pin: string } | null = null;
  deps.store.authenticate = async (username, pin) => {
    observedCredentials = { username, pin };
    return user;
  };

  await withDependencies(deps, async (baseUrl) => {
    const success = await fetch(`${baseUrl}/student/vp/api/login`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ username: 'student', pin: '1234' }),
    });
    assert.equal(success.status, 200);
    assert.deepEqual(await success.json(), { user: { username: 'student', features: { vp: true, calendar: true, notify: true, notes: true, converter: true, background: true } } });
    assert.match(success.headers.get('set-cookie') ?? '', /calle_vp_session=new-session/);
    assert.match(success.headers.get('set-cookie') ?? '', /calle_session=;.*Max-Age=0/);
    assert.deepEqual(observedCredentials, { username: 'student', pin: '1234' });

    const wrongOrigin = await fetch(`${baseUrl}/student/vp/api/login`, {
      method: 'POST',
      headers: {
        Origin: 'https://attacker.example',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ username: 'student', pin: '1234' }),
    });
    assert.equal(wrongOrigin.status, 403);
    assert.equal(wrongOrigin.headers.get('set-cookie'), null);

    const mismatchedUsername = await fetch(`${baseUrl}/another-user/vp/api/login`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ username: 'student', pin: '1234' }),
    });
    assert.equal(mismatchedUsername.status, 404);
  });
});

test('unauthenticated username-prefixed VP requests use the shared login page', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/student/vp`, { redirect: 'manual' });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/login?target=vp&username=student');
  });
});

test('VP admin mode requires an administrator, CSRF token, and password and activates all-page flags', async () => {
  const deps = dependencies(0, {
    COOKIE_SECURE: 'false',
    ADMIN_PANEL_PASSWORD: 'a-long-test-admin-password',
    APP_ENCRYPTION_KEY: 'test-encryption-key',
  });
  let observedFlags: { is_admin?: boolean; admin_mode?: boolean; filters_active?: boolean } = {};
  deps.store.isAdmin = username => username === 'student';
  deps.pages.renderPlanPage = (_week, _className, subjects, options) => {
    observedFlags = {
      is_admin: options.is_admin,
      admin_mode: options.admin_mode,
      filters_active: options.filters_active,
    };
    assert.deepEqual(subjects, []);
    return '<!doctype html><html><head></head><body>plan</body></html>';
  };

  await withDependencies(deps, async (baseUrl) => {
    const invalidCsrf = await fetch(`${baseUrl}/student/vp/admin-mode/unlock`, {
      method: 'POST',
      headers: {
        Cookie: 'calle_vp_session=valid-session',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'csrf_token=wrong&admin_password=a-long-test-admin-password',
    });
    assert.equal(invalidCsrf.status, 403);

    const unlocked = await fetch(`${baseUrl}/student/vp/admin-mode/unlock`, {
      method: 'POST',
      headers: {
        Cookie: 'calle_vp_session=valid-session',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'csrf_token=csrf-token&admin_password=a-long-test-admin-password',
      redirect: 'manual',
    });
    assert.equal(unlocked.status, 303);
    const setCookie = unlocked.headers.get('set-cookie') ?? '';
    assert.match(setCookie, /calle_admin_mode=/);
    assert.match(setCookie, /HttpOnly/);

    const signedCookie = setCookie.split(';')[0];
    const activePage = await fetch(`${baseUrl}/student/vp`, {
      headers: { Cookie: `calle_vp_session=valid-session; ${signedCookie}` },
    });
    assert.equal(activePage.status, 200);
    assert.deepEqual(observedFlags, { is_admin: true, admin_mode: true, filters_active: false });

    const exited = await fetch(`${baseUrl}/student/vp/admin-mode/exit`, {
      method: 'POST',
      headers: {
        Cookie: `calle_vp_session=valid-session; ${signedCookie}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'csrf_token=csrf-token',
      redirect: 'manual',
    });
    assert.equal(exited.status, 303);
    assert.match(exited.headers.get('set-cookie') ?? '', /Max-Age=0/);
  });

  const nonAdminDeps = dependencies(0, {
    COOKIE_SECURE: 'false',
    ADMIN_PANEL_PASSWORD: 'a-long-test-admin-password',
    APP_ENCRYPTION_KEY: 'test-encryption-key',
  });
  nonAdminDeps.store.isAdmin = () => false;
  await withDependencies(nonAdminDeps, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/admin-mode/unlock`, {
      method: 'POST',
      headers: {
        Cookie: 'calle_vp_session=valid-session',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'csrf_token=csrf-token&admin_password=a-long-test-admin-password',
    });
    assert.equal(response.status, 403);
    assert.doesNotMatch(response.headers.get('set-cookie') ?? '', /calle_admin_mode=/);
  });
});

test('notification server URLs always use the shared per-user ntfy route', async () => {
  for (const [publicUrl, expected] of [
    ['https://calle.de/ntfy', 'https://calle.de/student/ntfy'],
    ['http://localhost:3000/ntfy', 'http://localhost:3000/student/ntfy'],
  ]) {
    const deps = dependencies();
    deps.env = { ...deps.env, NTFY_PUBLIC_URL: publicUrl };
    let renderedUrl = '';
    deps.pages.renderSubscriptions = async (options) => {
      renderedUrl = options.ntfy_public_url;
      return '<!doctype html><html><head></head><body>subscriptions</body></html>';
    };
    await withDependencies(deps, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/abos`, {
        headers: { Cookie: 'calle_vp_session=valid-session' },
      });
      assert.equal(response.status, 200);
    });
    assert.equal(renderedUrl, expected);
  }
});

test('sensitive endpoints are denied and POST mutations require a matching CSRF token', async () => {
  await withServer(async (baseUrl) => {
    const sensitive = await fetch(`${baseUrl}/admin/settings`);
    assert.equal(sensitive.status, 404);
    assert.doesNotMatch(await sensitive.text(), /login|plan/i);

    const response = await fetch(`${baseUrl}/logout`, {
      method: 'POST',
      headers: {
        Cookie: 'calle_vp_session=valid-session',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'csrf_token=wrong',
    });
    assert.equal(response.status, 403);
    assert.match(await response.text(), /Ungültige Sicherheitsprüfung/);
  });
});

test('named VP preset save, apply, and delete actions are authenticated and CSRF protected', async () => {
      const deps = dependencies();
      const presets: Array<{ name: string; class_name: string; subject_keys: string[] }> = [];
      deps.store.getSavedPlanFilters = async () => presets;
      deps.store.savePlanFilter = async (_userId, filter) => {
        const index = presets.findIndex((saved) => saved.name === filter.name);
        if (index >= 0) presets[index] = { ...filter, subject_keys: [...filter.subject_keys] };
        else presets.push({ ...filter, subject_keys: [...filter.subject_keys] });
      };
      deps.store.deletePlanFilter = async (_userId, name) => {
        const index = presets.findIndex((saved) => saved.name === name);
        if (index >= 0) presets.splice(index, 1);
      };
      deps.data.availableClasses = () => ['10a'];
      deps.data.subjectOptions = () => [{ key: 'subject:MA', label: 'Mathe' }];

      await withDependencies(deps, async (baseUrl) => {
        const post = (body: URLSearchParams) => fetch(`${baseUrl}/filter-preset`, {
          method: 'POST',
          headers: {
            Cookie: 'calle_vp_session=valid-session',
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body,
          redirect: 'manual',
        });
        const save = await post(new URLSearchParams({
          csrf_token: 'csrf-token',
          intent: 'save',
          preset_name: 'Mathe',
          class_name: '10a',
          woche: '2026-09-14',
          subject_key: 'subject:MA',
        }));
        assert.equal(save.status, 303);
        assert.deepEqual(presets, [{ name: 'Mathe', class_name: '10a', subject_keys: ['subject:MA'] }]);

        const apply = await post(new URLSearchParams({
          csrf_token: 'csrf-token',
          intent: 'apply',
          preset_name: 'Mathe',
          class_name: '10a',
          woche: '2026-09-14',
        }));
        assert.equal(apply.status, 303);
        assert.match(apply.headers.get('location') ?? '', /klasse=10a.*fach=Mathe/);

        const denied = await post(new URLSearchParams({
          csrf_token: 'wrong',
          intent: 'delete',
          preset_name: 'Mathe',
          class_name: '10a',
        }));
        assert.equal(denied.status, 403);
        assert.equal(presets.length, 1);

        const remove = await post(new URLSearchParams({
          csrf_token: 'csrf-token',
          intent: 'delete',
          preset_name: 'Mathe',
          class_name: '10a',
          woche: '2026-09-14',
        }));
        assert.equal(remove.status, 303);
        assert.deepEqual(presets, []);
      });
});

test('login form validates request content type and returns a session cookie after PIN login', async () => {
  await withServer(async (baseUrl) => {
    const invalid = await fetch(`${baseUrl}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'stage=username&username=student',
    });
    assert.equal(invalid.status, 400);

    const response = await fetch(`${baseUrl}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'stage=pin&username=student&pin=1234',
      redirect: 'manual',
    });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/');
    assert.match(response.headers.get('set-cookie') ?? '', /calle_vp_session=new-session/);
    assert.match(response.headers.get('set-cookie') ?? '', /calle_session=/);
  });
});

test('login lockout remains enforced and oversized forms are rejected', async () => {
  await withServer(async (baseUrl) => {
    const locked = await fetch(`${baseUrl}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'stage=username&username=student',
    });
    assert.equal(locked.status, 200);
    assert.match(await locked.text(), /Anmeldung gesperrt/);

    const oversized = await fetch(`${baseUrl}/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `csrf_token=${'x'.repeat(16_400)}`,
    });
    assert.equal(oversized.status, 400);
    assert.match(await oversized.text(), /Ungültige Anfrage/);
  }, 30);
});

test('free-room route preserves the requested local date and hour in Berlin', async () => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = 'Europe/Berlin';
  const deps = dependencies();
  let selectedDate: Date | undefined;
  let selectedHour: number | undefined;
  deps.data.getRoomPlanForPage = async () => ({});
  deps.data.getRoomPlanVersion = () => 'room-version';
  deps.data.getFreeRooms = (_plan, date, hour) => {
    selectedDate = date;
    selectedHour = hour;
    return [101];
  };
  deps.pages.renderRoomsPage = () => '<!doctype html><html><head></head><body>free-room-page</body></html>';

  try {
    await withDependencies(deps, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/raeume?frei=1&datum=2026-09-14&stunde=3`, {
        headers: { Cookie: 'calle_vp_session=valid-session' },
        redirect: 'manual',
      });
      assert.equal(response.status, 200);
      assert.match(await response.text(), /free-room-page/);
      assert.equal(selectedDate?.getFullYear(), 2026);
      assert.equal(selectedDate?.getMonth(), 8);
      assert.equal(selectedDate?.getDate(), 14);
      assert.equal(selectedHour, 3);
    });
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
});

test('free-room hour defaults follow configured periods and skip weekends and known free days', () => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = 'Europe/Berlin';
  try {
    const data = dependencies().data;
    const hourEnds = parseFreeRoomHourEnds('08:30,09:15,10:20,11:05,12:35,13:20,14:30,15:15');
    const atPeriodTwo = defaultFreeRoomSelection(new Date('2026-09-14T06:30:00Z'), data, hourEnds);
    assert.equal(atPeriodTwo.date.getDate(), 14);
    assert.equal(atPeriodTwo.hour, 2);

    data.getKnownFreeSchoolDates = () => new Set(['2026-09-15']);
    const afterLastPeriod = defaultFreeRoomSelection(new Date('2026-09-14T13:15:00Z'), data, hourEnds);
    assert.equal(afterLastPeriod.date.getDate(), 16);
    assert.equal(afterLastPeriod.hour, 1);

    const weekend = defaultFreeRoomSelection(new Date('2026-09-19T07:00:00Z'), data, hourEnds);
    assert.equal(weekend.date.getDate(), 21);
    assert.equal(weekend.hour, 1);
    assert.throws(() => parseFreeRoomHourEnds('08:30,09:15'), /eight HH:MM times/);
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
});

test('VP default day uses today before the configured lesson end and the next school day after it', () => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = 'Europe/Berlin';
  try {
    const data = dependencies().data;
    const hourEnds = parseFreeRoomHourEnds('08:30,09:15,10:20,11:05,12:35,13:20,14:30,15:15');
    const beforeEnd = defaultVpTargetDate(new Date('2026-09-14T12:00:00Z'), data, hourEnds);
    assert.equal(beforeEnd.getDate(), 14);
    const afterEnd = defaultVpTargetDate(new Date('2026-09-14T13:20:00Z'), data, hourEnds);
    assert.equal(afterEnd.getDate(), 15);
    data.getKnownFreeSchoolDates = () => new Set(['2026-09-15']);
    const afterEndWithFreeNextDay = defaultVpTargetDate(new Date('2026-09-14T13:20:00Z'), data, hourEnds);
    assert.equal(afterEndWithFreeNextDay.getDate(), 16);
    const weekend = defaultVpTargetDate(new Date('2026-09-19T07:00:00Z'), data, hourEnds);
    assert.equal(weekend.getDate(), 21);
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
});

test('test notification POST renders the announcements page instead of a 404', async () => {
  const deps = dependencies();
  let sent = false;
  deps.notifier.sendUserTest = () => { sent = true; };

  await withDependencies(deps, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/abos/test`, {
      method: 'POST',
      headers: {
        Cookie: 'calle_vp_session=valid-session',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'csrf_token=csrf-token',
      redirect: 'manual',
    });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /subscriptions/);
    assert.equal(sent, true);
  });
});

test('untrusted X-Forwarded-For cannot choose the login rate-limit identity', async () => {
  await withServer(async (baseUrl) => {
    await fetch(`${baseUrl}/login`, { headers: { 'X-Forwarded-For': '198.51.100.8' } });
    assert.equal(observedLoginIp, '127.0.0.1');
  }, 0, { TRUSTED_PROXIES: '', COOKIE_SECURE: 'false' });
});

test('server startup warms caches before listening and aborts the notification worker on close', async () => {
  const events: string[] = [];
  const deps = dependencies();
  deps.lifecycle = {
    initialize: () => { events.push('initialize'); },
    warmPageCachesFromDisk: () => { events.push('warm-pages'); },
    warmFreeRoomResultsFromCache: () => { events.push('warm-rooms'); },
    notificationWorker: {
      run: (signal) => new Promise<void>((resolve) => {
        events.push('worker-start');
        signal.addEventListener('abort', () => {
          events.push('worker-stop');
          resolve();
        }, { once: true });
      }),
    },
  };
  const handle = await startVpServer(deps, { host: '127.0.0.1', port: 0 });
  try {
    assert.equal(handle.server.listening, true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(events.slice(0, 4), ['initialize', 'warm-pages', 'warm-rooms', 'worker-start']);
  } finally {
    await handle.close();
  }
  assert.ok(events.includes('worker-stop'));
});

test('async week and catalogue data is loaded before all page and version renderers run', async () => {
  const deps = dependencies();
  const weekPlans = new Map([['2026-01-05', { marker: 'week' }]]);
  const cataloguePlans = [{ marker: 'catalogue' }];
  const seen: string[] = [];
  deps.data.getWeekPlansForPage = async () => weekPlans;
  deps.data.getWeekVersion = (plans) => {
    assert.equal(plans, weekPlans);
    seen.push('version-data');
    return 'async-version';
  };
  deps.data.getSubjectCatalogPlans = async () => cataloguePlans;
  deps.data.getSubjectCatalogPlansForPage = async () => cataloguePlans;
  deps.data.availableClasses = (plans) => {
    assert.ok(plans === weekPlans || plans === cataloguePlans);
    return ['10a'];
  };
  deps.data.availableTeachers = (plans) => {
    assert.equal(plans, cataloguePlans);
    return [];
  };
  deps.data.subjectOptions = (plans, className) => {
    assert.equal(plans, cataloguePlans);
    assert.equal(className, '10a');
    return [{ key: 'subject:math', label: 'Math' }];
  };
  deps.pages.renderPlanPage = async (_week, selectedClass, _subjects, options) => {
    assert.equal(options.data?.weekPlans, weekPlans);
    assert.deepEqual(options.data?.cataloguePlans, cataloguePlans);
    assert.equal(selectedClass, '10a');
    seen.push('plan-render');
    return '<!doctype html><html><head></head><body>async plan</body></html>';
  };
  deps.pages.renderTeacherPage = async (_week, _teacher, options) => {
    assert.equal(options.data?.weekPlans, weekPlans);
    assert.ok(options.data?.nextWeekPlans);
    assert.deepEqual(options.data?.cataloguePlans, cataloguePlans);
    seen.push('teacher-render');
    return '<!doctype html><html><head></head><body>async teacher</body></html>';
  };
  deps.pages.renderRoomSchedulePage = async (_week, _room, options) => {
    assert.equal(options.data?.weekPlans, weekPlans);
    assert.ok(options.data?.nextWeekPlans);
    assert.deepEqual(options.data?.subjectCatalogPlans, cataloguePlans);
    seen.push('room-render');
    return '<!doctype html><html><head></head><body>async rooms</body></html>';
  };
  deps.pages.renderSubscriptions = async (options) => {
    assert.deepEqual(options.class_options, ['10a']);
    seen.push('subscriptions-render');
    return '<!doctype html><html><head></head><body>async subscriptions</body></html>';
  };

  await withDependencies(deps, async (baseUrl) => {
    const cookie = { Cookie: 'calle_vp_session=valid-session' };
    const plan = await fetch(`${baseUrl}/`, { headers: cookie });
    assert.match(await plan.text(), /async plan/);
    const version = await fetch(`${baseUrl}/api/plan-version?woche=2026-W02`, { headers: cookie });
    assert.deepEqual(await version.json(), { version: 'async-version' });
    const teacher = await fetch(`${baseUrl}/lehrer?woche=2026-W02`, { headers: cookie });
    assert.match(await teacher.text(), /async teacher/);
    const rooms = await fetch(`${baseUrl}/raeume?woche=2026-W02`, { headers: cookie });
    assert.match(await rooms.text(), /async rooms/);
    const subscriptions = await fetch(`${baseUrl}/abos`, { headers: cookie });
    assert.match(await subscriptions.text(), /async subscriptions/);
    const reactSubscriptions = await fetch(`${baseUrl}/api/react/subscriptions`, { headers: cookie });
    assert.equal(reactSubscriptions.status, 200);
    const reactSettings = await reactSubscriptions.json() as { classOptions: string[]; csrfToken: string };
    assert.deepEqual(reactSettings.classOptions, ['10a']);
    assert.equal(reactSettings.csrfToken, 'csrf-token');
    const saved = await fetch(`${baseUrl}/abos`, {
      method: 'POST',
      headers: { ...cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'csrf_token=csrf-token&class_name=10a&subject__10a=subject%3Amath&lesson_notification_time=07%3A00',
    });
    assert.match(await saved.text(), /async subscriptions/);
    const reactSaved = await fetch(`${baseUrl}/api/react/subscriptions`, {
      method: 'POST',
      headers: { ...cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'csrf_token=csrf-token&class_name=10a&subject__10a=subject%3Amath&lesson_notification_time=07%3A00',
    });
    assert.equal(reactSaved.status, 200);
    assert.deepEqual(await reactSaved.json(), { ok: true, saved: true });
  });
  assert.ok(seen.includes('version-data'));
  assert.ok(seen.includes('plan-render'));
  assert.ok(seen.includes('teacher-render'));
  assert.ok(seen.includes('room-render'));
  assert.equal(seen.filter((item) => item === 'subscriptions-render').length, 2);
});

test('React free-room API adds categories, SSS promotion, streak sorting and next-lesson flags', async () => {
  const deps = dependencies(0, {
    COOKIE_SECURE: 'false',
    GOOD_ROOMS: '["109","118"]',
    MEDIUM_ROOMS: '[101]',
    BAD_ROOMS: '[105]',
  });
  const freeByHour: Record<number, number[]> = {
    1: [101, 105, 109, 118],
    2: [101, 105, 109, 118],
    3: [101, 105, 109, 118],
    4: [101, 105, 109, 118],
    5: [101, 118],
    6: [101, 118],
    7: [101, 118],
    8: [101, 118],
  };
  deps.data.getRoomPlanForPage = async () => ({
    klassen: {
      '10a': { stunden: { 2: [{ fach: 'Bio', lehrer: ['AB'], räume: ['109'], klassen: ['10a'] }] } },
    },
  });
  deps.data.getFreeRooms = (_plan, _date, hour) => freeByHour[hour] ?? [];

  await withDependencies(deps, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/react/rooms?frei=1&datum=2026-09-14&stunde=1`, {
      headers: { Cookie: 'calle_vp_session=valid-session' },
    });
    assert.equal(response.status, 200);
    const payload = await response.json() as {
      freeRooms: number[];
      freeRoomDetails: Array<{ room: number; category: string; consecutive: number; nextLesson: boolean }>;
    };
    assert.deepEqual(payload.freeRooms, [118, 101, 109, 105]);
    assert.deepEqual(
      payload.freeRoomDetails.map(item => [item.room, item.category, item.consecutive, item.nextLesson]),
      [
        [118, 'sss', 8, false],
        [101, 'good', 8, false],
        [109, 'good', 4, true],
        [105, 'medium', 4, false],
      ],
    );
  });
});

test('React free-room next-lesson flag uses Kurswahl for normal users and VP filters for VP-only users', async () => {
  const vpOnlyUser: VPUser = { ...user, id: 8, username: 'vpstudent', vp_only: true };
  const deps = dependencies(0, {
    COOKIE_SECURE: 'false',
    GOOD_ROOMS: '["109","118","120"]',
  });
  deps.store.getSession = async token => token === 'normal-session'
    ? { user, csrf_token: 'csrf-token' }
    : token === 'valid-session'
      ? { user: vpOnlyUser, csrf_token: 'csrf-token' }
      : null;
  deps.store.getCalendarCourseIds = async () => new Set(['Mathe']);
  deps.store.getSubjectSelections = async () => [{ '10b': new Set(['subject:Kunst']) }, true];
  deps.data.getRoomPlanForPage = async () => ({
    klassen: {
      '10a': {
        stunden: {
          2: [
            { fach: 'Bio', lehrer: ['AB'], räume: ['109'], klassen: ['10a'] },
            { fach: 'Mathe', lehrer: ['CD'], räume: ['118'], klassen: ['10a'] },
          ],
        },
      },
      '10b': {
        stunden: {
          2: [{ fach: 'Kunst', lehrer: ['EF'], räume: ['120'], klassen: ['10b'] }],
        },
      },
    },
  });
  deps.data.getFreeRooms = (_plan, _date, hour) => hour === 1 ? [109, 118, 120] : [];

  await withDependencies(deps, async (baseUrl) => {
    const normal = await fetch(`${baseUrl}/api/react/rooms?frei=1&datum=2026-09-14&stunde=1`, {
      headers: { Cookie: 'calle_session=normal-session' },
    });
    assert.equal(normal.status, 200);
    const normalPayload = await normal.json() as {
      freeRoomDetails: Array<{ room: number; nextLesson: boolean }>;
    };
    assert.deepEqual(
      normalPayload.freeRoomDetails.map(item => [item.room, item.nextLesson]),
      [[109, false], [118, true], [120, false]],
    );

    const vpOnly = await fetch(`${baseUrl}/api/react/rooms?frei=1&datum=2026-09-14&stunde=1`, {
      headers: { Cookie: 'calle_vp_session=valid-session; selected_class_vpstudent=10b' },
    });
    assert.equal(vpOnly.status, 200);
    const vpOnlyPayload = await vpOnly.json() as {
      freeRoomDetails: Array<{ room: number; nextLesson: boolean }>;
    };
    assert.deepEqual(
      vpOnlyPayload.freeRoomDetails.map(item => [item.room, item.nextLesson]),
      [[109, false], [118, false], [120, true]],
    );
  });
});

test('VP admin mode removes only filters and still allows teacher, room and class changes', async () => {
  const deps = dependencies(0, {
    COOKIE_SECURE: 'false',
    ADMIN_PANEL_PASSWORD: 'a-long-test-admin-password',
    APP_ENCRYPTION_KEY: 'test-encryption-key',
  });
  deps.store.isAdmin = username => username === 'student';
  const dayPlan = {
    klassen: {
      '10a': { stunden: { 1: [{ fach: 'Mathe', lehrer: ['AB'], räume: ['109'], klassen: ['10a'] }] } },
      '10b': { stunden: { 1: [{ fach: 'Deutsch', lehrer: ['CD'], räume: ['118'], klassen: ['10b'] }] } },
    },
    lehrer: { AB: {}, CD: {}, ZZ: {} },
    räume: { '109': {}, '118': {} },
  };
  deps.data.loadTeacherPageData = async () => ({
    weekPlans: new Map([['2026-01-05', dayPlan]]),
    nextWeekPlans: new Map(),
    cataloguePlans: [],
    normalWeekFor: () => undefined,
  });
  deps.data.loadRoomSchedulePageData = async () => ({
    weekPlans: new Map([['2026-01-05', dayPlan]]),
    nextWeekPlans: new Map(),
    officialWeeklyPlans: [],
    subjectCatalogPlans: [],
  });
  deps.data.loadPlanPageData = async () => ({
    weekPlans: new Map([['2026-01-05', dayPlan]]),
    cataloguePlans: [],
    normalWeekFor: () => undefined,
  });

  await withDependencies(deps, async (baseUrl) => {
    const unlocked = await fetch(`${baseUrl}/student/vp/admin-mode/unlock`, {
      method: 'POST',
      headers: {
        Cookie: 'calle_vp_session=valid-session',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'csrf_token=csrf-token&admin_password=a-long-test-admin-password',
      redirect: 'manual',
    });
    assert.equal(unlocked.status, 303);
    const adminCookie = (unlocked.headers.get('set-cookie') ?? '').split(';')[0];
    assert.match(adminCookie, /calle_admin_mode=/);
    const cookie = `calle_vp_session=valid-session; ${adminCookie}`;

    const teacherResponse = await fetch(`${baseUrl}/student/vp/api/react/teacher?woche=2026-W02&lehrer=CD`, {
      headers: { Cookie: cookie },
    });
    assert.equal(teacherResponse.status, 200);
    const teacherPayload = await teacherResponse.json() as { teacher?: string; admin_mode?: boolean };
    assert.equal(teacherPayload.teacher, 'CD');
    assert.equal(teacherPayload.admin_mode, true);

    const roomResponse = await fetch(`${baseUrl}/student/vp/api/react/rooms?woche=2026-W02&raum=118`, {
      headers: { Cookie: cookie },
    });
    assert.equal(roomResponse.status, 200);
    const roomPayload = await roomResponse.json() as { room?: string };
    assert.equal(roomPayload.room, '118');

    const planResponse = await fetch(`${baseUrl}/student/vp/api/react/plan?woche=2026-W02&klasse=10b`, {
      headers: { Cookie: cookie },
    });
    assert.equal(planResponse.status, 200);
    const planPayload = await planResponse.json() as { selectedClass?: string; filtersActive?: boolean; adminMode?: boolean };
    assert.equal(planPayload.selectedClass, '10b');
    assert.equal(planPayload.filtersActive, false);
    assert.equal(planPayload.adminMode, true);
  });
});
