import assert from 'node:assert/strict';
import test from 'node:test';
import {
  allFeaturesEnabled,
  defaultUserFeatures,
  featureOverridesFromResolved,
  parseUserFeatureOverrides,
  parseUserFeaturePatch,
  resolveUserFeatures,
} from '../server/userFeatures.ts';

const allEnabled = { vp: true, calendar: true, notify: true, notes: true, converter: true, background: true };
const allDisabled = { vp: false, calendar: false, notify: false, notes: false, converter: false, background: false };

test('default features enable every feature and respect VP-only accounts', () => {
  assert.deepEqual(defaultUserFeatures({ vpEnabled: true, calendarEnabled: true }), allEnabled);
  assert.deepEqual(defaultUserFeatures({ vpOnly: true, vpEnabled: true, calendarEnabled: true }), {
    vp: true,
    calendar: false,
    notify: true,
    notes: true,
    converter: true,
    background: true,
  });
  assert.deepEqual(defaultUserFeatures({ vpEnabled: false, calendarEnabled: true }), {
    vp: false,
    calendar: true,
    notify: true,
    notes: true,
    converter: true,
    background: true,
  });
  assert.deepEqual(defaultUserFeatures({ vpEnabled: true, calendarEnabled: false }), {
    vp: true,
    calendar: false,
    notify: true,
    notes: true,
    converter: true,
    background: true,
  });
  assert.deepEqual(defaultUserFeatures({ vpEnabled: false, calendarEnabled: false }), allDisabled);
});

test('resolveUserFeatures applies overrides and global or account constraints', () => {
  assert.deepEqual(resolveUserFeatures(null, { vpEnabled: true, calendarEnabled: true }), allEnabled);
  assert.deepEqual(resolveUserFeatures({ calendar: false, notes: false }, { vpEnabled: true, calendarEnabled: true }), {
    ...allEnabled,
    calendar: false,
    notes: false,
  });
  assert.deepEqual(resolveUserFeatures({ vp: true, notify: true, calendar: true }, { vpOnly: true, vpEnabled: true, calendarEnabled: true }), {
    vp: true,
    calendar: false,
    notify: true,
    notes: true,
    converter: true,
    background: true,
  });
  assert.deepEqual(resolveUserFeatures(allEnabled, { vpEnabled: false, calendarEnabled: true }), {
    ...allEnabled,
    vp: false,
  });
  assert.deepEqual(resolveUserFeatures(allEnabled, { vpEnabled: true, calendarEnabled: false }), {
    ...allEnabled,
    calendar: false,
  });
  assert.deepEqual(resolveUserFeatures(allEnabled, { vpEnabled: false, calendarEnabled: false }), allDisabled);
  assert.deepEqual(resolveUserFeatures({ vp: false, calendar: false, notify: true, notes: true, converter: true, background: true }, { vpEnabled: true, calendarEnabled: true }), allDisabled);
  assert.deepEqual(resolveUserFeatures(allDisabled, { vpEnabled: true, calendarEnabled: true }), allDisabled);
});

test('override parsing ignores invalid values and the patch validator rejects bad input', () => {
  assert.deepEqual(parseUserFeatureOverrides('{"vp":false,"calendar":"no","extra":false}'), { vp: false });
  assert.deepEqual(parseUserFeatureOverrides('not json'), {});
  assert.deepEqual(parseUserFeatureOverrides(['vp']), {});
  assert.deepEqual(parseUserFeatureOverrides(null), {});

  assert.deepEqual(parseUserFeaturePatch(undefined), { ok: true, patch: {} });
  assert.deepEqual(parseUserFeaturePatch({ notes: false }), { ok: true, patch: { notes: false } });
  assert.deepEqual(parseUserFeaturePatch(null), { ok: false, error: 'Features müssen als Objekt übermittelt werden.' });
  assert.deepEqual(parseUserFeaturePatch(['vp']), { ok: false, error: 'Features müssen als Objekt übermittelt werden.' });
  assert.deepEqual(parseUserFeaturePatch({ unknown: true }), { ok: false, error: 'Unbekanntes Feature: unknown' });
  assert.deepEqual(parseUserFeaturePatch({ vp: 'true' }), { ok: false, error: 'Ungültiger Wert für Feature: vp' });
});

test('featureOverridesFromResolved stores only differences from defaults', () => {
  assert.deepEqual(featureOverridesFromResolved(allEnabled, allEnabled), {});
  assert.deepEqual(
    featureOverridesFromResolved({ ...allEnabled, converter: false, notify: false }, allEnabled),
    { notify: false, converter: false },
  );
  assert.deepEqual(featureOverridesFromResolved(allDisabled, allEnabled), allDisabled);
});

test('allFeaturesEnabled returns a fresh full feature map', () => {
  const first = allFeaturesEnabled();
  first.vp = false;
  assert.deepEqual(allFeaturesEnabled(), allEnabled);
});
