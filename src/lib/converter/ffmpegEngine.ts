import { buildFfmpegArgs, ffmpegInputName, ffmpegOutputName, parseFfmpegDuration, type QualityPreset } from './formats';
import { converterAssetUrl, type ConverterRuntimeManifest } from './runtime';

interface FFmpegInstance {
  load(config: { classWorkerURL: string; coreURL: string; wasmURL: string }): Promise<boolean | void>;
  exec(args: string[]): Promise<number>;
  writeFile(path: string, data: Uint8Array | string): Promise<boolean | void>;
  readFile(path: string): Promise<Uint8Array | string>;
  deleteFile?(path: string): Promise<boolean | void>;
  terminate(): void | Promise<void>;
  on(event: 'log' | 'progress', callback: (event: unknown) => void): void;
  off?(event: 'log' | 'progress', callback: (event: unknown) => void): void;
}

interface FFmpegModule {
  FFmpeg: new () => FFmpegInstance;
}

let instance: FFmpegInstance | null = null;
let pendingInstance: FFmpegInstance | null = null;
let loadedRuntimeId = '';
let loadingKey = '';
let loadingPromise: Promise<FFmpegInstance> | null = null;

function safeTerminate(ffmpeg: FFmpegInstance | null): void {
  if (!ffmpeg) return;
  try {
    const result = ffmpeg.terminate();
    if (result instanceof Promise) result.catch(() => undefined);
  } catch { /* Worker war bereits beendet */ }
}

function abortError(): DOMException {
  return new DOMException('Die Konvertierung wurde abgebrochen.', 'AbortError');
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

export async function resetMediaEngine(): Promise<void> {
  const current = instance;
  const pending = pendingInstance;
  instance = null;
  pendingInstance = null;
  loadingPromise = null;
  loadingKey = '';
  loadedRuntimeId = '';
  safeTerminate(current);
  if (pending && pending !== current) safeTerminate(pending);
}

export async function ensureMediaEngine(
  runtime: ConverterRuntimeManifest,
  onStage?: (label: string) => void,
): Promise<FFmpegInstance> {
  if (instance && loadedRuntimeId === runtime.runtimeId) return instance;
  if (loadingPromise && loadingKey === runtime.runtimeId) return loadingPromise;
  await resetMediaEngine();
  const runtimeId = runtime.runtimeId;
  const engine = runtime.engines.media;
  const key = runtimeId;
  loadingKey = key;
  loadedRuntimeId = key;
  const promise = (async () => {
    onStage?.('Audio/Video-Engine wird geladen …');
    let mod: FFmpegModule;
    try {
      mod = await import(/* @vite-ignore */ converterAssetUrl(runtimeId, engine.entry)) as FFmpegModule;
    } catch {
      throw new Error('Die Audio/Video-Engine konnte nicht geladen werden.');
    }
    if (typeof mod.FFmpeg !== 'function') throw new Error('Die Audio/Video-Engine hat eine unerwartete Struktur.');
    const ffmpeg = new mod.FFmpeg();
    pendingInstance = ffmpeg;
    try {
      await ffmpeg.load({
        classWorkerURL: converterAssetUrl(runtimeId, engine.worker),
        coreURL: converterAssetUrl(runtimeId, engine.core),
        wasmURL: converterAssetUrl(runtimeId, engine.wasm),
      });
    } catch {
      if (pendingInstance === ffmpeg) pendingInstance = null;
      safeTerminate(ffmpeg);
      throw new Error('Die Audio/Video-Engine konnte nicht gestartet werden.');
    }
    if (pendingInstance !== ffmpeg) {
      safeTerminate(ffmpeg);
      throw new Error('Die Audio/Video-Engine wurde beendet.');
    }
    pendingInstance = null;
    instance = ffmpeg;
    return ffmpeg;
  })();
  loadingPromise = promise;
  try {
    const ffmpeg = await promise;
    if (loadingKey === key) loadingPromise = null;
    return ffmpeg;
  } catch (error) {
    if (loadingKey === key) {
      loadingPromise = null;
      loadingKey = '';
      loadedRuntimeId = '';
      instance = null;
    }
    throw error;
  }
}

function describeFfmpegError(logs: string[], error?: unknown): string {
  const lines = logs.map(line => line.trim()).filter(Boolean);
  const technical = error instanceof Error ? error.message : '';
  const relevant = [...lines].reverse().find(line => /unknown encoder|invalid data|no such file|could not find codec|does not contain any stream|output file #0 does not contain|conversion failed|error|invalid argument|not supported/i.test(line))
    || lines[lines.length - 1]
    || technical;
  const normalized = relevant.replace(/^\[[^\]]+\]\s*/, '').trim();
  if (/unknown encoder|encoder not found/i.test(normalized)) return 'Das gewählte Ausgabeformat wird nicht unterstützt.';
  if (/no such file|does not contain any stream|matches no streams/i.test(normalized)) {
    return 'Die Datei enthält keine passende Audiospur.';
  }
  if (/invalid data|could not find codec|moov atom not found|could not open|invalid argument|not supported/i.test(normalized)) {
    return 'Die Mediendatei konnte nicht gelesen werden. Möglicherweise ist sie beschädigt oder das Format wird nicht unterstützt.';
  }
  if (/memory|allocation/i.test(normalized)) return 'Die Datei ist zu groß für die lokale Verarbeitung.';
  if (/terminated|worker/i.test(normalized) || /terminated|worker/i.test(technical)) {
    return 'Die Audio/Video-Engine wurde unerwartet beendet. Bitte versuche es erneut.';
  }
  return normalized
    ? `Die Mediendatei konnte nicht umgewandelt werden: ${normalized.slice(0, 140)}`
    : 'Die Mediendatei konnte nicht umgewandelt werden.';
}

export async function convertMediaWithFfmpeg(
  file: File,
  fromFormat: string,
  toFormat: string,
  runtime: ConverterRuntimeManifest,
  quality: QualityPreset,
  signal: AbortSignal | undefined,
  onProgress: (progress: number, label: string) => void,
  maxDurationSeconds?: number,
): Promise<Uint8Array<ArrayBuffer>> {
  throwIfAborted(signal);
  let ffmpeg: FFmpegInstance;
  try {
    ffmpeg = await ensureMediaEngine(runtime, label => onProgress(6, label));
  } catch (error) {
    throwIfAborted(signal);
    throw error;
  }
  throwIfAborted(signal);

  const inputName = ffmpegInputName(fromFormat);
  const outputName = ffmpegOutputName(toFormat);
  const logs: string[] = [];
  let keepInstance = true;
  const onAbort = () => {
    keepInstance = false;
    void resetMediaEngine();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const onLog = (event: unknown) => {
    const message = (event as { message?: unknown } | null)?.message;
    if (typeof message === 'string' && message.trim()) {
      logs.push(message.trim());
      if (logs.length > 80) logs.shift();
    }
  };
  const onProgressEvent = (event: unknown) => {
    const value = (event as { progress?: unknown } | null)?.progress;
    if (typeof value === 'number' && Number.isFinite(value)) {
      const clamped = Math.max(0, Math.min(1, value));
      onProgress(20 + Math.round(clamped * 72), 'Wird umgewandelt …');
    }
  };

  try {
    onProgress(13, 'Datei wird vorbereitet …');
    const bytes = new Uint8Array(await file.arrayBuffer());
    throwIfAborted(signal);
    await ffmpeg.writeFile(inputName, bytes);
    throwIfAborted(signal);
    if (maxDurationSeconds && Number.isFinite(maxDurationSeconds)) {
      onProgress(17, 'Videolänge wird geprüft …');
      const probeLogs: string[] = [];
      const onProbeLog = (event: unknown) => {
        const message = (event as { message?: unknown } | null)?.message;
        if (typeof message === 'string' && message.trim()) probeLogs.push(message.trim());
      };
      ffmpeg.on('log', onProbeLog);
      try {
        try { await ffmpeg.exec(['-hide_banner', '-i', inputName]); } catch { /* Probe endet ohne Ausgabedatei */ }
      } finally {
        ffmpeg.off?.('log', onProbeLog);
      }
      throwIfAborted(signal);
      const duration = parseFfmpegDuration(probeLogs);
      if (duration === null) {
        throw new Error('Die Videolänge konnte nicht geprüft werden. Erlaubt sind Videos bis 2 Min.');
      }
      if (duration > maxDurationSeconds) {
        const whole = Math.round(duration);
        const minutes = Math.floor(whole / 60);
        const rest = whole % 60;
        throw new Error(`Video ist zu lang (${minutes}:${String(rest).padStart(2, '0')} Min.). Erlaubt sind maximal 2 Min.`);
      }
    }
    onProgress(20, 'Wird umgewandelt …');
    ffmpeg.on('log', onLog);
    ffmpeg.on('progress', onProgressEvent);
    let exitCode = -1;
    try {
      exitCode = await ffmpeg.exec(buildFfmpegArgs(fromFormat, toFormat, quality));
    } catch (error) {
      keepInstance = false;
      if (signal?.aborted) throw abortError();
      throw new Error(describeFfmpegError(logs, error));
    } finally {
      ffmpeg.off?.('log', onLog);
      ffmpeg.off?.('progress', onProgressEvent);
    }
    if (signal?.aborted) throw abortError();
    if (exitCode !== 0) throw new Error(describeFfmpegError(logs));
    onProgress(94, 'Datei wird vorbereitet …');
    const output = await ffmpeg.readFile(outputName);
    if (typeof output === 'string') throw new Error('Die Engine hat keine gültige Ausgabedatei erzeugt.');
    const copied = new Uint8Array(output);
    if (!copied.byteLength) throw new Error('Die Engine hat eine leere Datei erzeugt.');
    return copied;
  } catch (error) {
    if (signal?.aborted) {
      keepInstance = false;
      throw abortError();
    }
    throw error instanceof Error ? error : new Error('Die Mediendatei konnte nicht umgewandelt werden.');
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (!keepInstance) {
      await resetMediaEngine();
    } else if (instance === ffmpeg) {
      try { await ffmpeg.deleteFile?.(inputName); } catch { /* optional */ }
      try { await ffmpeg.deleteFile?.(outputName); } catch { /* optional */ }
    }
  }
}
