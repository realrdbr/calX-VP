export const USER_FEATURE_KEYS = ['vp', 'calendar', 'notify', 'notes', 'converter'] as const;

export type UserFeatureKey = (typeof USER_FEATURE_KEYS)[number];
export type UserFeatures = Record<UserFeatureKey, boolean>;
export type UserFeatureOverrides = Partial<Record<UserFeatureKey, boolean>>;

export interface UserFeatureOptions {
  vpOnly?: boolean;
  vpEnabled?: boolean;
  calendarEnabled?: boolean;
}

export const USER_FEATURE_LABELS: Record<UserFeatureKey, string> = {
  vp: 'Vertretungsplan',
  calendar: 'Kalender',
  notify: 'Notify',
  notes: 'Notizen',
  converter: 'Dateikonverter',
};

function isUserFeatureKey(value: string): value is UserFeatureKey {
  return (USER_FEATURE_KEYS as readonly string[]).includes(value);
}

function environmentOptions(options: UserFeatureOptions): Required<Omit<UserFeatureOptions, 'vpOnly'>> & { vpOnly: boolean } {
  return {
    vpOnly: options.vpOnly === true,
    vpEnabled: options.vpEnabled ?? (process.env.VP_APP_ENABLED !== 'false'),
    calendarEnabled: options.calendarEnabled ?? (process.env.CALENDAR_APP_ENABLED !== 'false'),
  };
}

export function allFeaturesEnabled(): UserFeatures {
  return { vp: true, calendar: true, notify: true, notes: true, converter: true };
}

export function defaultUserFeatures(options: UserFeatureOptions = {}): UserFeatures {
  const { vpOnly, vpEnabled, calendarEnabled } = environmentOptions(options);
  return {
    vp: vpEnabled,
    calendar: calendarEnabled && !vpOnly,
    notify: vpEnabled,
    notes: calendarEnabled,
    converter: calendarEnabled,
  };
}

export function parseUserFeatureOverrides(value: unknown): UserFeatureOverrides {
  let parsed = value;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed || '{}');
    } catch {
      return {};
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const overrides: UserFeatureOverrides = {};
  for (const key of USER_FEATURE_KEYS) {
    const raw = (parsed as Record<string, unknown>)[key];
    if (typeof raw === 'boolean') overrides[key] = raw;
  }
  return overrides;
}

export function resolveUserFeatures(overrides: unknown, options: UserFeatureOptions = {}): UserFeatures {
  const { vpOnly, vpEnabled, calendarEnabled } = environmentOptions(options);
  const features = defaultUserFeatures({ vpOnly, vpEnabled, calendarEnabled });
  const parsed = parseUserFeatureOverrides(overrides);
  for (const key of USER_FEATURE_KEYS) {
    const value = parsed[key];
    if (typeof value === 'boolean') features[key] = value;
  }
  if (vpOnly) features.calendar = false;
  if (!vpEnabled) {
    features.vp = false;
    features.notify = false;
  }
  if (!calendarEnabled) {
    features.calendar = false;
    features.notes = false;
    features.converter = false;
  }
  return features;
}

export function parseUserFeaturePatch(value: unknown):
  | { ok: true; patch: UserFeatureOverrides }
  | { ok: false; error: string } {
  if (value === undefined) return { ok: true, patch: {} };
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'Features müssen als Objekt übermittelt werden.' };
  }
  const entries = Object.entries(value as Record<string, unknown>);
  const patch: UserFeatureOverrides = {};
  for (const [key, raw] of entries) {
    if (!isUserFeatureKey(key)) return { ok: false, error: `Unbekanntes Feature: ${key}` };
    if (typeof raw !== 'boolean') return { ok: false, error: `Ungültiger Wert für Feature: ${key}` };
    patch[key] = raw;
  }
  return { ok: true, patch };
}

export function featureOverridesFromResolved(features: UserFeatures, defaults: UserFeatures): UserFeatureOverrides {
  const overrides: UserFeatureOverrides = {};
  for (const key of USER_FEATURE_KEYS) {
    if (features[key] !== defaults[key]) overrides[key] = features[key];
  }
  return overrides;
}
