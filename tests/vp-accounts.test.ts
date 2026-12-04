import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  AccountStore,
  IpLoginLockedError,
  decryptFernet,
  decryptPrivateData,
  encryptFernet,
  encryptPrivateData,
  hashAccountPin,
  legacyPinHash,
  validateUsername,
  verifyAccountPin,
  verifySharedPin,
} from '../server/vp/accounts';

const fernetKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const pythonFernetToken = 'gAAAAABrEcrf3s9-ZSN_qfaKu755eMSfyICayls9aAissKuFLDw4WhU9DboNxusXl2ONnZnr9cSni4MycTWA0Vhjjsar91Qrcg==';
const pythonArgonHash = '$argon2id$v=19$m=65536,t=3,p=2$mk0l/ddiNRuk03GDTEVsNg$gLK97sOHeWN7PU69PjG9PStTXSHWaWYT/fM7+KVrG7k';

function databasePath(): string {
  return `tests/.vp-accounts-${process.pid}-${randomBytes(8).toString('hex')}/accounts.sqlite`;
}

function removeDatabase(path: string): void {
  rmSync(path, { force: true });
  rmSync(`${path}-wal`, { force: true });
  rmSync(`${path}-shm`, { force: true });
  rmSync(dirname(path), { recursive: true, force: true });
}

test('credential formats retain Python Fernet and Argon2id compatibility', async () => {
  assert.equal(decryptFernet(Buffer.from(pythonFernetToken), fernetKey), 'ntfy-secret');
  assert.equal(decryptFernet(encryptFernet('round-trip', fernetKey), fernetKey), 'round-trip');
  assert.deepEqual(await verifyAccountPin(pythonArgonHash, '1234'), { valid: true, needsRehash: false });
  assert.deepEqual(await verifyAccountPin(pythonArgonHash, '9999'), { valid: false, needsRehash: false });
  assert.equal(verifySharedPin('1234', legacyPinHash('1234')), true);
  const generated = await hashAccountPin('0567');
  assert.match(generated, /^\$argon2id\$v=19\$m=65536,t=3,p=2\$/);
  assert.deepEqual(await verifyAccountPin(generated, '0567'), { valid: true, needsRehash: false });
});

test('private calendar AES-GCM data is authenticated and bound to the owner', () => {
  const cleartext = { categories: [{ id: 'secret', name: 'Private' }], events: [] };
  const encrypted = encryptPrivateData('Gustav', cleartext, 'test-private-key');
  assert.deepEqual(decryptPrivateData('gustav', encrypted, 'test-private-key'), cleartext);
  assert.throws(() => decryptPrivateData('different-user', encrypted, 'test-private-key'));
  assert.throws(() => decryptPrivateData('gustav', { ...encrypted, auth_tag: Buffer.alloc(16) }, 'test-private-key'));
});

test('private data encryption refuses an absent production key', () => {
  const previousEnvironment = process.env.NODE_ENV;
  const previousCalendarKey = process.env.CALENDAR_PRIVATE_DATA_KEY;
  const previousApplicationKey = process.env.APP_ENCRYPTION_KEY;
  process.env.NODE_ENV = 'production';
  delete process.env.CALENDAR_PRIVATE_DATA_KEY;
  delete process.env.APP_ENCRYPTION_KEY;
  try {
    assert.throws(() => encryptPrivateData('gustav', { categories: [], events: [] }), /muss in Produktion gesetzt sein/);
  } finally {
    if (previousEnvironment === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnvironment;
    if (previousCalendarKey === undefined) delete process.env.CALENDAR_PRIVATE_DATA_KEY;
    else process.env.CALENDAR_PRIVATE_DATA_KEY = previousCalendarKey;
    if (previousApplicationKey === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = previousApplicationKey;
  }
});

test('SQLite account CRUD, Argon2id login, sessions, CSRF, subscriptions, and lockouts work together', async () => {
  const path = databasePath();
  const store = new AccountStore(path, fernetKey);
  try {
    const user = await store.createUser('gustav', '1234', '11', {
      ntfy_topic: 'vp-gustav',
      ntfy_username: 'vp_gustav',
      ntfy_password: 'ntfy-secret',
    });
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
    assert.equal(user.ntfy_password, 'ntfy-secret');
    assert.equal(await store.usernameExists('GUSTAV'), true);
    assert.deepEqual(await store.getLoginIdentity('Gustav'), { username: 'gustav', pin_required: true });
    assert.equal((await store.authenticate('gustav', 'bad!', '127.0.0.1')), null);
    const authenticated = await store.authenticate('gustav', '1234', '127.0.0.2');
    assert.equal(authenticated?.id, user.id);
    const [token, csrf] = await store.createSession(user.id);
    const session = await store.getSession(token);
    assert.equal(session?.user.username, 'gustav');
    assert.equal(session?.csrf_token, csrf);
    await store.deleteSession(token);
    assert.equal(await store.getSession(token), null);

    await store.saveSubscriptionPreferences(
      user.id,
      new Set(['11']),
      new Map([['11', new Set(['subject:mathe'])]]),
      { calendar_notifications_enabled: true, calendar_notification_times: { KLAUSUR: '08:30' } },
      new Set(['Muster']),
    );
    const [classes, explicit] = await store.getSelectedClasses(user.id);
    assert.deepEqual(classes, ['11']);
    assert.equal(explicit, true);
    assert.deepEqual(await store.getSubjects(user.id), new Set(['subject:mathe']));
    assert.deepEqual(await store.getSelectedTeachers(user.id), ['Muster']);
    const [settings, found] = await store.loadNotifySettings(user.id);
    assert.equal(found, true);
    assert.equal(settings.calendar_notification_times.KLAUSUR, '08:30');
    assert.equal((await store.getNotificationRecipients())[0]?.user.username, 'gustav');
    assert.equal(await store.markDeliveryOnce(user.id, 'calendar:event-1'), true);
    assert.deepEqual(
      (await store.deliveryDeletionCandidates(new Date(Date.now() + 60_000))).map(([, eventKey]) => eventKey),
      ['calendar:event-1'],
    );
    await store.markDeliveryDeleted(user.id, 'calendar:event-1');
    assert.deepEqual(await store.deliveryDeletionCandidates(new Date(Date.now() + 60_000)), []);

    for (let attempt = 0; attempt < 5; attempt += 1) await store.recordFailedLoginAttempt('gustav', '192.0.2.1');
    await assert.rejects(store.authenticate('gustav', '1234', '192.0.2.1'), IpLoginLockedError);
    await store.markDeliveryOnce(user.id, 'calendar:event-2');
    await store.setActive('gustav', false);
    assert.equal(await store.getSession(token), null);
    assert.deepEqual(await store.deliveryDeletionCandidates(new Date(Date.now() + 60_000)), []);
    await store.deleteUser('gustav');
    assert.equal(await store.usernameExists('gustav'), false);
  } finally {
    await store.close();
    removeDatabase(path);
  }
});

test('named VP filter presets persist per user, overwrite by name, and delete independently', async () => {
  const path = databasePath();
  const store = new AccountStore(path, fernetKey);
  try {
    const first = await store.createUser('first', '1234', '11a', {
      ntfy_topic: 'first-topic', ntfy_username: 'first', ntfy_password: 'secret',
    });

    test('legacy VP filter slots migrate once into deletable named presets', async () => {
      const path = databasePath();
      let store = new AccountStore(path, fernetKey);
      try {
        const user = await store.createUser('legacy', '1234', '11a', {
          ntfy_topic: 'legacy-topic', ntfy_username: 'legacy', ntfy_password: 'secret',
        });
        await store.close();

        const database = new DatabaseSync(path);
        database.exec(`CREATE TABLE user_saved_plan_filters(
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          slot INTEGER NOT NULL,
          class_name TEXT NOT NULL,
          subject_keys_json TEXT NOT NULL,
          PRIMARY KEY(user_id,slot)
        )`);
        database.prepare('INSERT INTO user_saved_plan_filters(user_id,slot,class_name,subject_keys_json) VALUES(?,?,?,?)')
          .run(user.id, 2, '11a', '["subject:MA"]');
        database.close();

        store = new AccountStore(path, fernetKey);
        assert.deepEqual(await store.getSavedPlanFilters(user.id), [
          { name: 'Preset 2', class_name: '11a', subject_keys: ['subject:MA'] },
        ]);
        await store.deletePlanFilter(user.id, 'Preset 2');
        await store.close();

        store = new AccountStore(path, fernetKey);
        assert.deepEqual(await store.getSavedPlanFilters(user.id), []);
      } finally {
        await store.close();
        removeDatabase(path);
      }
    });
    const second = await store.createUser('second', '1234', '11b', {
      ntfy_topic: 'second-topic', ntfy_username: 'second', ntfy_password: 'secret',
    });
    const filter = { name: 'Mathe und Deutsch', class_name: '11a', subject_keys: ['subject:MA', 'subject:DE'] };

    await store.savePlanFilter(first.id, filter);
    assert.deepEqual(await store.getSavedPlanFilters(first.id), [filter]);
    assert.deepEqual(await store.getSavedPlanFilters(second.id), []);
    await store.savePlanFilter(first.id, { ...filter, subject_keys: ['subject:MA'] });
    assert.deepEqual((await store.getSavedPlanFilters(first.id))[0]?.subject_keys, ['subject:MA']);
    await assert.rejects(store.savePlanFilter(first.id, { ...filter, name: 'x'.repeat(33) }), /Filter ist ungültig/);
    await store.deletePlanFilter(first.id, filter.name);
    assert.deepEqual(await store.getSavedPlanFilters(first.id), []);
  } finally {
    await store.close();
    removeDatabase(path);
  }
});

test('VP-only PIN lifecycle enforces first-login change and invalidates sessions on admin reset', async () => {
  const path = databasePath();
  const store = new AccountStore(path, fernetKey);
  try {
    const user = await store.createVpOnlyUser('vp_only', '1357', '12', {
      created_by: 'admin',
      ntfy_topic: 'vp-only',
      ntfy_username: 'vp_only',
      ntfy_password: 'secret',
    });
    assert.equal(user.vp_only, true);
    assert.equal(user.must_change_pin, true);
    const firstLogin = await store.authenticate('vp_only', '1357', '127.0.0.3');
    assert.equal(firstLogin?.must_change_pin, true);
    const [token] = await store.createSession(user.id);
    await store.changeVpOnlyPin('vp_only', '2468');
    assert.equal((await store.authenticate('vp_only', '2468', '127.0.0.4'))?.must_change_pin, false);
    await store.adminSetUserPin('vp_only', '9876');
    assert.equal(await store.getSession(token), null);
    assert.equal((await store.authenticate('vp_only', '9876', '127.0.0.5'))?.must_change_pin, true);
    assert.equal((await store.listVpOnlyUsers())[0]?.username, 'vp_only');
  } finally {
    await store.close();
    removeDatabase(path);
  }
});

test('input validation trims accepted usernames and rejects invalid names', () => {
  assert.equal(validateUsername('  Gustav_11 '), 'Gustav_11');
  assert.throws(() => validateUsername('ab'));
  assert.throws(() => validateUsername('bad/name'));
});
