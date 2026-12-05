import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import {
  collect_relevant_classes,
  find_free_rooms_in_plan,
  is_cancelled,
  set_school_weeks,
  reset_school_weeks,
  parse_school_weeks,
  adjacent_school_week,
  school_week,
  Stunde,
} from '../server/vp';
import { parseArgs as parseDetachedArgs } from '../ops-ts/detached_start.ts';
import { retentionDays, configuration } from '../ops-ts/configure_journal.ts';

async function withProjectDir<T>(run: (root: string) => Promise<T>): Promise<T> {
  const root = join(process.cwd(), `.vp-model-test-${process.pid}-${randomBytes(6).toString('hex')}`);
  await mkdir(root, { recursive: true, mode: 0o700 });
  try {
    return await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('relevant classes and room occupancy retain the remaining model cases', () => {
  const plan = {
    klassen: {
      '10a': { kürzel: '10a', stunden: new Map() },
      '2b': { kürzel: '2b', stunden: new Map() },
      '2a': { kürzel: '2a', stunden: new Map() },
    },
  };
  assert.deepEqual(
    (collect_relevant_classes(plan) as Array<{ kürzel: string }>).map(item => item.kürzel),
    ['2a', '2b', '10a'],
  );

  const roomPlan = {
    stunden: [
      new Stunde(1, null, null, 'MA', null, false, ['13', '5/1', 'DaZ'], false, ['AB'], false, ['101', '102'], false),
      new Stunde(1, null, null, null, null, false, [], false, [], false, ['103'], false, null, 'Ausfall'),
    ],
  };
  assert.deepEqual(find_free_rooms_in_plan(roomPlan, 1, [101, 102, 103, 104]), [104]);
  assert.equal(is_cancelled(new Stunde(1, null, null, null, null, false, [], false, [], false, [], false, null, 'Hinweis')), true);
  assert.equal(is_cancelled(new Stunde(1, null, null, 'MA', null, false, [], false, [], false, [], false, null, 'Hinweis')), false);
});

test('school-week index skips publication gaps and preserves a cache-safe fallback', () => {
  const basis = '<splan><Sw SwDatumVon="05.10.2026" SwDatumBis="09.10.2026">8</Sw><Sw SwDatumVon="26.10.2026" SwDatumBis="30.10.2026">9</Sw></splan>';
  try {
    assert.deepEqual(parse_school_weeks(basis), ['2026-10-05', '2026-10-26']);
    set_school_weeks(parse_school_weeks(basis));
    assert.equal(adjacent_school_week('2026-10-05'), '2026-10-26');
    assert.equal(adjacent_school_week('2026-10-26', -1), '2026-10-05');
    assert.equal(school_week('2026-10-12', '2026-10-01'), '2026-10-26');
  } finally {
    reset_school_weeks();
  }
  assert.throws(() => parse_school_weeks('<splan/>'), /Empty school week index/);
});

test('journal retention remains shell-safe and generated configuration is deterministic', async () => {
  await withProjectDir(async root => {
    const env = join(root, '.env');
    await writeFile(env, 'SECRET=$(do-not-execute)\nLOG_RETENTION_DAYS="14" # comment\n');
    assert.equal(retentionDays(env), 14);
    for (const bad of ['0', '-1', '366', '$(touch unsafe)', '7; echo unsafe', '7.5']) {
      await writeFile(env, `LOG_RETENTION_DAYS=${bad}\n`);
      assert.throws(() => retentionDays(env));
    }
  });
  const files = configuration(7);
  assert.match(files['/etc/systemd/journald.conf.d/90-calle-retention.conf'], /MaxRetentionSec=7day/);
  assert.match(files['/etc/systemd/system/calle-journal-retention.timer'], /OnCalendar=hourly/);
  assert.match(files['/etc/logrotate.d/nginx'], /rotate 7/);
  assert.match(files['/etc/logrotate.d/nginx'], /--signal=USR1/);
});

test('detached startup arguments and backup flags are parsed without launching Docker', () => {
  assert.deepEqual(parseDetachedArgs(['--launch', '--mode', 'docker-proxy', '--backups']), {
    action: 'launch', mode: 'docker-proxy', backups: true, readyFd: undefined,
  });
  assert.deepEqual(parseDetachedArgs(['--launch', '--mode', 'vp-only']), {
    action: 'launch', mode: 'vp-only', backups: false, readyFd: undefined,
  });
  assert.throws(() => parseDetachedArgs(['--launch', '--serve']));
  assert.throws(() => parseDetachedArgs(['--mode', 'unknown']));
});

test('ntfy delivery and upload startup remain static safe configuration assertions', async () => {
  const compose = await readFile(join(process.cwd(), 'docker-compose.yml'), 'utf8');
  const nginx = await readFile(join(process.cwd(), 'proxy/nginx.conf'), 'utf8');
  const startAll = await readFile(join(process.cwd(), 'start-all.sh'), 'utf8');
  const syncUsers = await readFile(join(process.cwd(), 'sync-ntfy-users.sh'), 'utf8');
  assert.match(compose, /ntfy_delivery:/);
  assert.match(compose, /internal:\s*true/);
  assert.match(compose, /NTFY_VISITOR_REQUEST_LIMIT_EXEMPT_HOSTS:/);
  assert.match(compose, /NTFY_DELIVERY_APP_IP:-172\.30\.251\.3/);
  assert.match(compose, /NTFY_DELIVERY_VP_IP:-172\.30\.251\.4/);
  assert.match(compose, /ipv4_address: \$\{NTFY_DELIVERY_APP_IP:-172\.30\.251\.3\}/);
  assert.match(compose, /ipv4_address: \$\{NTFY_DELIVERY_VP_IP:-172\.30\.251\.4\}/);
  assert.match(compose, /NTFY_INTERNAL_URL:/);
  assert.match(compose, /- full/);
  assert.match(compose, /calendar-only/);
  assert.match(compose, /vp-only/);
  assert.doesNotMatch(compose, /\bVP_PORT\b|\bVP_INTERNAL_URL\b/);
  assert.match(compose, /healthcheck:/);
  assert.match(nginx, /proxy_pass\s+http:\/\/127\.0\.0\.1:3000;/);
  assert.doesNotMatch(nginx, /proxy_pass\s+http:\/\/127\.0\.0\.1:(?:8000|8090)/);
  assert.doesNotMatch(compose, /"\$\{(?:VP_BIND_HOST|NTFY_BIND_HOST)/);
  assert.match(startAll, /preserve_uploads\(\)/);
  assert.match(startAll, /calendar-only\|vp-only/);
  assert.match(startAll, /docker compose .*down/);
  assert.match(startAll, /ops-ts\/(backup|restore|configure_journal|detached_start)\.ts/);
  assert.match(syncUsers, /node \/app\/dist\/vp-main\.mjs sync-users/);
  assert.doesNotMatch(`${compose}\n${startAll}\n${syncUsers}`, /\bpython(?:3)?\b|\.py\b/);
});
