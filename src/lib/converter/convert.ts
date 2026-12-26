import {
  CATEGORY_LIMITS,
  QUALITY_PRESETS,
  getBaseName,
  getOutputExtension,
  getOutputMime,
  type FileCategory,
  type QualityPreset,
} from './formats';
import { convertMediaWithFfmpeg } from './ffmpegEngine';
import { converterAssetUrl, type ConverterRuntimeManifest } from './runtime';

export interface ConvertRequest {
  file: File;
  category: FileCategory;
  fromFormat: string;
  toFormat: string;
  runtime: ConverterRuntimeManifest;
  quality: QualityPreset;
  signal?: AbortSignal;
  onProgress: (progress: number, label: string) => void;
}

export interface ConvertResult {
  blob: Blob;
  filename: string;
}

type WorkerReply =
  | { type: 'progress'; progress: number; label: string }
  | { type: 'done'; output: ArrayBuffer; mime: string; zipped?: boolean }
  | { type: 'error'; message: string };

function abortError(): DOMException {
  return new DOMException('Die Konvertierung wurde abgebrochen.', 'AbortError');
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function runWorker(
  worker: Worker,
  request: Record<string, unknown>,
  transfer: Transferable[],
  signal: AbortSignal | undefined,
  onProgress: (progress: number, label: string) => void,
): Promise<Extract<WorkerReply, { type: 'done' }>> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
    };
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      action();
    };
    const onAbort = () => finish(() => reject(abortError()));
    if (signal?.aborted) {
      finish(() => reject(abortError()));
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const message = event.data;
      if (!message || typeof message !== 'object') return;
      if (message.type === 'progress') {
        onProgress(message.progress, message.label);
      } else if (message.type === 'error') {
        finish(() => reject(new Error(message.message || 'Konvertierung fehlgeschlagen.')));
      } else if (message.type === 'done') {
        finish(() => resolve(message));
      }
    };
    worker.onerror = event => {
      event.preventDefault();
      finish(() => reject(new Error('Die lokale Engine konnte nicht ausgeführt werden.')));
    };
    worker.onmessageerror = () => finish(() => reject(new Error('Die Engine-Antwort konnte nicht gelesen werden.')));
    try {
      worker.postMessage(request, transfer);
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error('Die lokale Engine konnte nicht gestartet werden.')));
    }
  });
}

export async function convertFile(request: ConvertRequest): Promise<ConvertResult> {
  const { file, category, fromFormat, toFormat, runtime, quality, signal, onProgress } = request;
  throwIfAborted(signal);
  const limit = CATEGORY_LIMITS[category];
  if (file.size > limit.maxBytes) throw new Error(`Die Datei ist zu groß (maximal ${limit.maxLabel}).`);
  const baseName = getBaseName(file.name);
  const outputExtension = getOutputExtension(category, toFormat);
  const outputFileName = `${baseName}.${outputExtension}`;
  onProgress(3, 'Datei wird gelesen …');
  const input = await file.arrayBuffer();
  throwIfAborted(signal);

  if (category === 'image') {
    const engine = runtime.engines.image;
    const worker = new Worker(new URL('./magick.worker.ts', import.meta.url), { type: 'module', name: 'calle-magick' });
    const result = await runWorker(worker, {
      moduleUrl: converterAssetUrl(runtime.runtimeId, engine.entry),
      wasmUrl: converterAssetUrl(runtime.runtimeId, engine.wasm),
      input,
      from: fromFormat,
      to: toFormat,
      quality: QUALITY_PRESETS[quality].imageQuality,
    }, [input], signal, onProgress);
    onProgress(100, 'Fertig');
    return {
      blob: new Blob([result.output], { type: result.mime || getOutputMime(category, toFormat) }),
      filename: outputFileName,
    };
  }

  if (category === 'document') {
    const engine = runtime.engines.document;
    const worker = new Worker(new URL('./pandoc.worker.ts', import.meta.url), { type: 'module', name: 'calle-pandoc' });
    const result = await runWorker(worker, {
      moduleUrl: converterAssetUrl(runtime.runtimeId, engine.entry),
      wasmUrl: converterAssetUrl(runtime.runtimeId, engine.wasm),
      input,
      from: fromFormat,
      to: toFormat,
      outputExtension,
      outputFileName,
    }, [input], signal, onProgress);
    onProgress(100, 'Fertig');
    return {
      blob: new Blob([result.output], { type: result.zipped ? 'application/zip' : (result.mime || getOutputMime(category, toFormat)) }),
      filename: result.zipped ? `${baseName}.zip` : outputFileName,
    };
  }

  if (category === 'audio' || category === 'video') {
    const output = await convertMediaWithFfmpeg(file, fromFormat, toFormat, runtime, quality, signal, onProgress, limit.maxDurationSeconds);
    onProgress(100, 'Fertig');
    return {
      blob: new Blob([output], { type: getOutputMime(category, toFormat) }),
      filename: outputFileName,
    };
  }

  throw new Error('Nicht unterstützter Dateityp.');
}
