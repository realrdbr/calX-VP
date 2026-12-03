import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import {
  createVpApp,
  startVpServer,
  type VPDependencies,
  type VPSession,
  type VPUser,
} from '../server/vp/app.ts';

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
      renderPlanPage: () => '<!doctype html><html><head><style nonce="renderer-nonce">.x{}</style></head><body><script nonce="renderer-nonce">1</script>plan</body></html>',
      renderTeacherPage: () => '<!doctype html><html><head></head><body>teacher</body></html>',
      renderRoomsPage: () => '<!doctype html><html><head></head><body>rooms</body></html>',
      renderRoomSchedulePage: () => '<!doctype html><html><head></head><body>room schedule</body></html>',
      renderLegalPage: () => '<!doctype html><html><head></head><body>legal</body></html>',
      renderHtmlResponse: (html) => html,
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

test('authenticated HTML uses strict nonce CSP and unknown paths return 404', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/`, { headers: { Cookie: 'cal11_session=valid-session' } });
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

    const unknown = await fetch(`${baseUrl}/missing`, { headers: { Cookie: 'cal11_session=valid-session' } });
    assert.equal(unknown.status, 404);
    assert.doesNotMatch(await unknown.text(), /plan/);
  });
});

test('sensitive endpoints are denied and POST mutations require a matching CSRF token', async () => {
  await withServer(async (baseUrl) => {
    const sensitive = await fetch(`${baseUrl}/admin/settings`);
    assert.equal(sensitive.status, 404);
    assert.doesNotMatch(await sensitive.text(), /login|plan/i);

    const response = await fetch(`${baseUrl}/logout`, {
      method: 'POST',
      headers: {
        Cookie: 'cal11_session=valid-session',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'csrf_token=wrong',
    });
    assert.equal(response.status, 403);
    assert.match(await response.text(), /Ungültige Sicherheitsprüfung/);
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
    assert.match(response.headers.get('set-cookie') ?? '', /cal11_session=new-session/);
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
    const cookie = { Cookie: 'cal11_session=valid-session' };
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
    const saved = await fetch(`${baseUrl}/abos`, {
      method: 'POST',
      headers: { ...cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'csrf_token=csrf-token&class_name=10a&subject__10a=subject%3Amath&lesson_notification_time=07%3A00',
    });
    assert.match(await saved.text(), /async subscriptions/);
  });
  assert.ok(seen.includes('version-data'));
  assert.ok(seen.includes('plan-render'));
  assert.ok(seen.includes('teacher-render'));
  assert.ok(seen.includes('room-render'));
  assert.equal(seen.filter((item) => item === 'subscriptions-render').length, 2);
});
