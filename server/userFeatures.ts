export const USER_FEATURE_KEYS = ['vp', 'calendar', 'notify', 'notes', 'converter', 'background'] as const;

export type UserFeatureKey = (typeof USER_FEATURE_KEYS)[number];
export type UserFeatures = Record<UserFeatureKey, boolean>;
export type UserFeatureOverrides = Partial<Record<UserFeatureKey, boolean>>;

export interface UserFeatureOptions {
  vpOnly?: boolean;
  vpEnabled?: boolean;
  calendarEnabled?: boolean;
  notifyEnabled?: boolean;
  notesEnabled?: boolean;
  converterEnabled?: boolean;
  backgroundEnabled?: boolean;
}

export const USER_FEATURE_LABELS: Record<UserFeatureKey, string> = {
  vp: 'Vertretungsplan',
  calendar: 'Kalender',
  notify: 'Notify',
  notes: 'Notizen',
  converter: 'Dateikonverter',
  background: 'Hintergrundentferner',
};

function isUserFeatureKey(value: string): value is UserFeatureKey {
  return (USER_FEATURE_KEYS as readonly string[]).includes(value);
}

function envFlag(name: string): boolean {
  return process.env[name] !== 'false';
}

function environmentOptions(options: UserFeatureOptions): Required<UserFeatureOptions> {
  return {
    vpOnly: options.vpOnly === true,
    vpEnabled: options.vpEnabled ?? envFlag('VP_APP_ENABLED'),
    calendarEnabled: options.calendarEnabled ?? envFlag('CALENDAR_APP_ENABLED'),
    notifyEnabled: options.notifyEnabled ?? envFlag('NOTIFY_APP_ENABLED'),
    notesEnabled: options.notesEnabled ?? envFlag('NOTES_APP_ENABLED'),
    converterEnabled: options.converterEnabled ?? envFlag('CONVERTER_APP_ENABLED'),
    backgroundEnabled: options.backgroundEnabled ?? envFlag('BACKGROUND_APP_ENABLED'),
  };
}

/**
 * Highest feature set that can ever be granted in this process. Global
 * feature flags are hard upper bounds and also apply to administrators.
 * VP and calendar are independent. Notify, notes and converter are extras
 * and require at least one main feature (VP or calendar).
 */
export function allFeaturesEnabled(): UserFeatures {
  const { vpEnabled, calendarEnabled, notifyEnabled, notesEnabled, converterEnabled, backgroundEnabled } = environmentOptions({});
  const baseEnabled = vpEnabled || calendarEnabled;
  return {
    vp: vpEnabled,
    calendar: calendarEnabled,
    notify: baseEnabled && notifyEnabled,
    notes: baseEnabled && notesEnabled,
    converter: baseEnabled && converterEnabled,
    background: baseEnabled && backgroundEnabled,
  };
}

export function defaultUserFeatures(options: UserFeatureOptions = {}): UserFeatures {
  const { vpOnly, vpEnabled, calendarEnabled, notifyEnabled, notesEnabled, converterEnabled, backgroundEnabled } = environmentOptions(options);
  const baseEnabled = vpEnabled || calendarEnabled;
  return {
    vp: vpEnabled,
    calendar: calendarEnabled && !vpOnly,
    notify: baseEnabled && notifyEnabled,
    notes: baseEnabled && notesEnabled,
    converter: baseEnabled && converterEnabled,
    background: baseEnabled && backgroundEnabled,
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
  const env = environmentOptions(options);
  const features = defaultUserFeatures(env);
  const parsed = parseUserFeatureOverrides(overrides);
  for (const key of USER_FEATURE_KEYS) {
    const value = parsed[key];
    if (typeof value === 'boolean') features[key] = value;
  }
  if (env.vpOnly) features.calendar = false;
  if (!env.vpEnabled) features.vp = false;
  if (!env.calendarEnabled) features.calendar = false;
  if (!env.notifyEnabled) features.notify = false;
  if (!env.notesEnabled) features.notes = false;
  if (!env.converterEnabled) features.converter = false;
  if (!env.backgroundEnabled) features.background = false;
  // Extras cannot exist alone: without VP and calendar they are disabled.
  if (!features.vp && !features.calendar) {
    features.notify = false;
    features.notes = false;
    features.converter = false;
    features.background = false;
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
