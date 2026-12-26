import { getApiUrl } from '../api';

export interface ConverterEngineAssets {
  name: string;
  version: string;
  entry: string;
  wasm: string;
}

export interface ConverterRuntimeManifest {
  ready: true;
  runtimeId: string;
  checkedAt: string;
  updatedAt: string;
  engines: {
    image: ConverterEngineAssets;
    document: ConverterEngineAssets & { wasiVersion: string };
    media: ConverterEngineAssets & {
      coreVersion: string;
      worker: string;
      core: string;
      wasm: string;
    };
  };
}

export type ConverterRuntimeResponse = ConverterRuntimeManifest | { ready: false };

const RUNTIME_ID_PATTERN = /^[A-Za-z0-9._-]{3,160}$/;
const ASSET_PATH_PATTERN = /^[A-Za-z0-9._/-]+$/;

function isAsset(value: unknown): value is ConverterEngineAssets {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.name === 'string' && typeof record.version === 'string'
    && typeof record.entry === 'string' && ASSET_PATH_PATTERN.test(record.entry)
    && typeof record.wasm === 'string' && ASSET_PATH_PATTERN.test(record.wasm);
}

function isManifest(value: unknown): value is ConverterRuntimeManifest {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (record.ready !== true || typeof record.runtimeId !== 'string' || !RUNTIME_ID_PATTERN.test(record.runtimeId)) return false;
  if (typeof record.checkedAt !== 'string' || typeof record.updatedAt !== 'string') return false;
  const engines = record.engines as Record<string, unknown> | undefined;
  if (!engines || !isAsset(engines.image) || !isAsset(engines.document) || !isAsset(engines.media)) return false;
  const media = engines.media as unknown as Record<string, unknown>;
  return typeof media.worker === 'string' && ASSET_PATH_PATTERN.test(media.worker)
    && typeof media.core === 'string' && ASSET_PATH_PATTERN.test(media.core)
    && typeof media.coreVersion === 'string';
}

export async function fetchConverterRuntime(): Promise<ConverterRuntimeResponse> {
  const response = await fetch(`${getApiUrl()}/api/converter/runtime`, {
    credentials: 'same-origin',
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`Konverter-Status konnte nicht geladen werden (${response.status}).`);
  const payload = await response.json() as unknown;
  if (payload && typeof payload === 'object' && (payload as { ready?: unknown }).ready === false) return { ready: false };
  if (!isManifest(payload)) throw new Error('Ungültige Konverter-Engine-Antwort.');
  return payload;
}

export function converterAssetUrl(runtimeId: string, relativePath: string): string {
  const segments = relativePath.split('/').filter(Boolean).map(segment => encodeURIComponent(segment));
  return `${getApiUrl()}/api/converter/engine/${encodeURIComponent(runtimeId)}/${segments.join('/')}`;
}
