import type { UserFeatureKey, UserFeatures } from '../types';
import { VERTRETUNGSPLAN_ENABLED } from './externalLinks';

export function defaultClientFeatures(options: { vpOnly?: boolean; vpEnabled?: boolean } = {}): UserFeatures {
  const vpEnabled = options.vpEnabled ?? VERTRETUNGSPLAN_ENABLED;
  return {
    vp: vpEnabled,
    calendar: !options.vpOnly,
    notify: vpEnabled,
    notes: true,
    converter: true,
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
  };
}

export function isFeatureEnabled(
  feature: UserFeatureKey,
  features: UserFeatures,
  vpOnly: boolean,
  vpGlobalEnabled = VERTRETUNGSPLAN_ENABLED,
): boolean {
  if (feature === 'calendar') return features.calendar && !vpOnly;
  if (feature === 'vp' || feature === 'notify') return vpGlobalEnabled && features[feature];
  return features[feature];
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
  return `${base}/settings`;
}

export function requiredFeatureForAccountPath(username: string, pathname: string): UserFeatureKey | null {
  const base = `/${encodeURIComponent(username)}`;
  if (pathname === `${base}/calendar` || pathname.startsWith(`${base}/calendar/`)) return 'calendar';
  if (pathname === `${base}/notes` || pathname.startsWith(`${base}/notes/`)) return 'notes';
  if (pathname === `${base}/converter` || pathname.startsWith(`${base}/converter/`)) return 'converter';
  if (pathname === `${base}/vp/abos` || pathname.startsWith(`${base}/vp/abos/`)) return 'notify';
  if (pathname === `${base}/vp` || pathname.startsWith(`${base}/vp/`)) return 'vp';
  return null;
}
