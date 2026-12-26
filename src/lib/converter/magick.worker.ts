import { MAGICK_FORMAT_ENUM, MAGICK_READ_FORMATS, getOutputMime } from './formats';

interface MagickImageLike {
  width: number;
  height: number;
  quality: number;
  backgroundColor: unknown;
  alpha(action: unknown): void;
  autoOrient?(): void;
  strip?(): void;
  resize(width: number, height: number): void;
  write(format: unknown, callback: (data: Uint8Array) => void): void;
  dispose?(): void;
}

interface MagickCollectionLike {
  length: number;
  [index: number]: MagickImageLike;
  write(format: unknown, callback: (data: Uint8Array) => void): void;
}

interface MagickModule {
  initializeImageMagick(wasm: Uint8Array): Promise<void>;
  MagickImage: {
    create(bytes: Uint8Array, settings?: unknown): MagickImageLike;
  };
  MagickImageCollection: {
    create(bytes: Uint8Array): MagickCollectionLike;
  };
  MagickReadSettings: new (settings: { format?: string }) => unknown;
  MagickColor: new (color: string) => unknown;
  MagickFormat: Record<string, unknown>;
  AlphaAction: { Remove: unknown };
}

interface MagickRequest {
  moduleUrl: string;
  wasmUrl: string;
  input: ArrayBuffer;
  from: string;
  to: string;
  quality: number;
}

type MagickReply =
  | { type: 'progress'; progress: number; label: string }
  | { type: 'done'; output: ArrayBuffer; mime: string }
  | { type: 'error'; message: string };

interface WorkerScope {
  onmessage: ((event: MessageEvent<MagickRequest>) => void) | null;
  postMessage(message: MagickReply, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

function postProgress(progress: number, label: string): void {
  scope.postMessage({ type: 'progress', progress, label });
}

function describeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const message = raw.split('\n').map(line => line.trim()).find(Boolean) || '';
  if (/NoDecodeDelegate|no decode delegate|Unable to read|not a valid|improper image|insufficient image|negative or zero image size|unexpected end/i.test(message)) {
    return 'Die Bilddatei konnte nicht gelesen werden. Prüfe, ob sie beschädigt ist oder das Format unterstützt wird.';
  }
  if (/NoEncodeDelegate|no encode delegate|Unable to write/i.test(message)) {
    return 'Das gewählte Zielformat konnte nicht geschrieben werden.';
  }
  if (/memory|allocation|Cannot allocate/i.test(message)) {
    return 'Die Bilddatei ist zu groß für die lokale Verarbeitung.';
  }
  return message ? `Bild konnte nicht umgewandelt werden: ${message.slice(0, 140)}` : 'Bild konnte nicht umgewandelt werden.';
}

function disposeCollection(collection: MagickCollectionLike | null): void {
  if (!collection) return;
  for (let index = 0; index < collection.length; index += 1) {
    try { collection[index]?.dispose?.(); } catch { /* bereits freigegeben */ }
  }
}

function writeCollection(collection: MagickCollectionLike, format: unknown, quality: number): Promise<Uint8Array> {
  for (let index = 0; index < collection.length; index += 1) {
    try { collection[index]!.quality = quality; } catch { /* Qualität optional */ }
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error: unknown, data?: Uint8Array) => {
      if (settled) return;
      settled = true;
      disposeCollection(collection);
      if (error) reject(error);
      else resolve(new Uint8Array(data ?? new Uint8Array(0)));
    };
    try {
      collection.write(format, (data: Uint8Array) => finish(null, data));
    } catch (error) {
      finish(error);
    }
  });
}

function writeImage(image: MagickImageLike, format: unknown, quality: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error: unknown, data?: Uint8Array) => {
      if (settled) return;
      settled = true;
      try { image.dispose?.(); } catch { /* ignorieren */ }
      if (error) reject(error);
      else resolve(new Uint8Array(data ?? new Uint8Array(0)));
    };
    try {
      image.quality = quality;
      image.write(format, (data: Uint8Array) => finish(null, data));
    } catch (error) {
      finish(error);
    }
  });
}

function prepareImage(mod: MagickModule, image: MagickImageLike, to: string, quality: number): void {
  try { image.autoOrient?.(); } catch { /* optional */ }
  try { image.strip?.(); } catch { /* optional */ }
  image.quality = quality;
  if (to === 'jpg' || to === 'bmp' || to === 'pdf') {
    try {
      image.backgroundColor = new mod.MagickColor('#ffffff');
      image.alpha(mod.AlphaAction.Remove);
    } catch { /* Bild hat keinen Alphakanal */ }
  }
  if (to === 'ico' && (image.width > 256 || image.height > 256)) {
    const scale = Math.min(256 / image.width, 256 / image.height);
    try {
      image.resize(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
    } catch { /* Originalgröße beibehalten */ }
  }
}

function createSingleImage(mod: MagickModule, input: Uint8Array, from: string): MagickImageLike {
  try {
    return mod.MagickImage.create(input);
  } catch (firstError) {
    const readFormat = MAGICK_READ_FORMATS[from];
    if (!readFormat) throw firstError;
    return mod.MagickImage.create(input, new mod.MagickReadSettings({ format: readFormat }));
  }
}

scope.onmessage = async (event: MessageEvent<MagickRequest>) => {
  const request = event.data;
  try {
    postProgress(8, 'Engine wird geladen …');
    const wasmResponse = await fetch(request.wasmUrl, { cache: 'force-cache' });
    if (!wasmResponse.ok) throw new Error(`Engine-Datei konnte nicht geladen werden (${wasmResponse.status}).`);
    const wasmBytes = new Uint8Array(await wasmResponse.arrayBuffer());
    const mod = await import(/* @vite-ignore */ request.moduleUrl) as MagickModule;
    postProgress(24, 'Engine wird gestartet …');
    await mod.initializeImageMagick(wasmBytes);
    postProgress(38, 'Bild wird gelesen …');

    const input = new Uint8Array(request.input);
    const formatKey = MAGICK_FORMAT_ENUM[request.to];
    const format = formatKey ? mod.MagickFormat[formatKey] : undefined;
    if (!formatKey || format === undefined) throw new Error('Das gewählte Zielformat wird nicht unterstützt.');

    if (request.from === 'gif' && request.to === 'webp') {
      let collection: MagickCollectionLike | null = null;
      try {
        collection = mod.MagickImageCollection.create(input);
        if (collection.length > 1) {
          postProgress(62, 'Animation wird umgewandelt …');
          const output = await writeCollection(collection, format, request.quality);
          collection = null;
          if (!output.byteLength) throw new Error('Die Engine hat eine leere Datei erzeugt.');
          postProgress(94, 'Datei wird vorbereitet …');
          const buffer = output.buffer as ArrayBuffer;
          scope.postMessage({ type: 'done', output: buffer, mime: getOutputMime('image', request.to) }, [buffer]);
          return;
        }
      } catch {
        // Fall back to the first frame below.
      } finally {
        disposeCollection(collection);
      }
    }

    postProgress(48, 'Bild wird gelesen …');
    const image = createSingleImage(mod, input, request.from);
    postProgress(64, 'Bild wird umgewandelt …');
    prepareImage(mod, image, request.to, request.quality);
    const output = await writeImage(image, format, request.quality);
    if (!output.byteLength) throw new Error('Die Engine hat eine leere Datei erzeugt.');
    postProgress(94, 'Datei wird vorbereitet …');
    const buffer = output.buffer as ArrayBuffer;
    scope.postMessage({ type: 'done', output: buffer, mime: getOutputMime('image', request.to) }, [buffer]);
  } catch (error) {
    scope.postMessage({ type: 'error', message: describeError(error) });
  }
};
