import type { UserFeatureKey, UserFeatures } from '../types';
import {
  BACKGROUND_ENABLED,
  CALENDAR_ENABLED,
  CONVERTER_ENABLED,
  NOTES_ENABLED,
  NOTIFY_ENABLED,
  VERTRETUNGSPLAN_ENABLED,
} from './externalLinks';

function featureGloballyEnabled(feature: UserFeatureKey, vpGlobalEnabled = VERTRETUNGSPLAN_ENABLED): boolean {
  const baseEnabled = vpGlobalEnabled || CALENDAR_ENABLED;
  switch (feature) {
    case 'vp':
      return vpGlobalEnabled;
    case 'calendar':
      return CALENDAR_ENABLED;
    case 'notify':
      return baseEnabled && NOTIFY_ENABLED;
    case 'notes':
      return baseEnabled && NOTES_ENABLED;
    case 'converter':
      return baseEnabled && CONVERTER_ENABLED;
    case 'background':
      return baseEnabled && BACKGROUND_ENABLED;
  }
}

export function defaultClientFeatures(options: { vpOnly?: boolean; vpEnabled?: boolean } = {}): UserFeatures {
  const vpEnabled = (options.vpEnabled ?? true) && VERTRETUNGSPLAN_ENABLED;
  const baseEnabled = vpEnabled || CALENDAR_ENABLED;
  return {
    vp: vpEnabled,
    calendar: CALENDAR_ENABLED && !options.vpOnly,
    notify: baseEnabled && NOTIFY_ENABLED,
    notes: baseEnabled && NOTES_ENABLED,
    converter: baseEnabled && CONVERTER_ENABLED,
    background: baseEnabled && BACKGROUND_ENABLED,
  };
}

export function normalizeUserFeatures(value: unknown, fallback: UserFeatures = defaultClientFeatures()): UserFeatures {
  let parsed = value;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      parsed = null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...fallback };
  const source = parsed as Record<string, unknown>;
  return {
    vp: typeof source.vp === 'boolean' ? source.vp : fallback.vp,
    calendar: typeof source.calendar === 'boolean' ? source.calendar : fallback.calendar,
    notify: typeof source.notify === 'boolean' ? source.notify : fallback.notify,
    notes: typeof source.notes === 'boolean' ? source.notes : fallback.notes,
    converter: typeof source.converter === 'boolean' ? source.converter : fallback.converter,
    background: typeof source.background === 'boolean' ? source.background : fallback.background,
  };
}

export function isFeatureEnabled(
  feature: UserFeatureKey,
  features: UserFeatures,
  vpOnly: boolean,
  vpGlobalEnabled = VERTRETUNGSPLAN_ENABLED,
): boolean {
  if (!featureGloballyEnabled(feature, vpGlobalEnabled)) return false;
  if (feature === 'calendar') return features.calendar && !vpOnly;
  if (feature === 'vp') return vpGlobalEnabled && features.vp;
  // Notify, notes, converter and background are extras and require at least one main feature.
  const baseAvailable = (vpGlobalEnabled && features.vp) || (CALENDAR_ENABLED && !vpOnly && features.calendar);
  return features[feature] && baseAvailable;
}

export function getAccountHomePath(
  username: string,
  features: UserFeatures,
  vpGlobalEnabled = VERTRETUNGSPLAN_ENABLED,
  vpOnly = false,
): string {
  const base = `/${encodeURIComponent(username)}`;
  if (isFeatureEnabled('calendar', features, vpOnly, vpGlobalEnabled)) return `${base}/calendar`;
  if (isFeatureEnabled('vp', features, vpOnly, vpGlobalEnabled)) return `${base}/vp/`;
  if (isFeatureEnabled('notify', features, vpOnly, vpGlobalEnabled)) return `${base}/vp/abos`;
  if (isFeatureEnabled('notes', features, vpOnly, vpGlobalEnabled)) return `${base}/notes`;
  if (isFeatureEnabled('converter', features, vpOnly, vpGlobalEnabled)) return `${base}/converter`;
  if (isFeatureEnabled('background', features, vpOnly, vpGlobalEnabled)) return `${base}/background`;
  return `${base}/settings`;
}

export function requiredFeatureForAccountPath(username: string, pathname: string): UserFeatureKey | null {
  const base = `/${encodeURIComponent(username)}`;
  if (pathname === `${base}/calendar` || pathname.startsWith(`${base}/calendar/`)) return 'calendar';
  if (pathname === `${base}/notes` || pathname.startsWith(`${base}/notes/`)) return 'notes';
  if (pathname === `${base}/converter` || pathname.startsWith(`${base}/converter/`)) return 'converter';
  if (pathname === `${base}/background` || pathname.startsWith(`${base}/background/`)
    || pathname === `${base}/background-remover` || pathname.startsWith(`${base}/background-remover/`)
    || pathname === `${base}/hintergrund` || pathname.startsWith(`${base}/hintergrund/`)) return 'background';
  if (pathname === `${base}/vp/abos` || pathname.startsWith(`${base}/vp/abos/`)) return 'notify';
  if (pathname === `${base}/vp` || pathname.startsWith(`${base}/vp/`)) return 'vp';
  return null;
}
