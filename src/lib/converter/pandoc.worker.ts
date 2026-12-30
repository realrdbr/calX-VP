import {
  PANDOC_READERS,
  PANDOC_STANDALONE_EXCEPTIONS,
  PANDOC_WRITERS,
  getOutputMime,
} from './formats';
import { createZip } from './zip';

interface PandocInstance {
  convert(
    options: Record<string, unknown>,
    stdin: string | null,
    files: Record<string, Blob>,
  ): Promise<{ files?: Record<string, Blob>; mediaFiles?: Record<string, Blob>; stderr?: string }>;
}

interface PandocModule {
  createPandocInstance(wasm: ArrayBuffer): Promise<PandocInstance>;
}

interface PandocRequest {
  moduleUrl: string;
  wasmUrl: string;
  input: ArrayBuffer;
  from: string;
  to: string;
  outputExtension: string;
  outputFileName: string;
}

type PandocReply =
  | { type: 'progress'; progress: number; label: string }
  | { type: 'done'; output: ArrayBuffer; mime: string; zipped: boolean }
  | { type: 'error'; message: string };

interface WorkerScope {
  onmessage: ((event: MessageEvent<PandocRequest>) => void) | null;
  postMessage(message: PandocReply, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
const EXTRACT_MEDIA_FORMATS = new Set(['md', 'html', 'txt', 'rst', 'tex', 'org', 'opml']);

function postProgress(progress: number, label: string): void {
  scope.postMessage({ type: 'progress', progress, label });
}

function describePandocError(result: { stderr?: string } | null, error?: unknown): string {
  const raw = result?.stderr?.trim() || (error instanceof Error ? error.message : String(error ?? ''));
  const lines = raw.split('\n').map(line => line.trim()).filter(Boolean);
  const detail = lines.find(line => /error|unknown|could not|not found|unsupported/i.test(line)) || lines[0] || '';
  if (/unknown (input|output) format/i.test(detail)) return 'Dieses Dokumentformat wird von der lokalen Engine nicht unterstützt.';
  if (/could not find|does not exist|not found|unexpected end|invalid zip|parse error/i.test(detail)) {
    return 'Die Dokumentdatei konnte nicht gelesen werden. Möglicherweise ist sie beschädigt.';
  }
  return detail ? `Dokument konnte nicht umgewandelt werden: ${detail.slice(0, 140)}` : 'Dokument konnte nicht umgewandelt werden.';
}

scope.onmessage = async (event: MessageEvent<PandocRequest>) => {
  const request = event.data;
  try {
    postProgress(8, 'Engine wird geladen …');
    const wasmResponse = await fetch(request.wasmUrl, { cache: 'force-cache' });
    if (!wasmResponse.ok) throw new Error(`Engine-Datei konnte nicht geladen werden (${wasmResponse.status}).`);
    const wasmBuffer = await wasmResponse.arrayBuffer();
    const mod = await import(/* @vite-ignore */ request.moduleUrl) as PandocModule;
    postProgress(24, 'Engine wird gestartet …');
    const pandoc = await mod.createPandocInstance(wasmBuffer);
    const reader = PANDOC_READERS[request.from];
    const writer = PANDOC_WRITERS[request.to];
    if (!reader || !writer) throw new Error('Das gewählte Format wird von der Dokument-Engine nicht unterstützt.');

    const inputName = `input.${request.from}`;
    const outputName = `output.${request.outputExtension}`;
    const options: Record<string, unknown> = {
      from: reader,
      to: writer,
      'input-files': [inputName],
      'output-file': outputName,
      standalone: !PANDOC_STANDALONE_EXCEPTIONS.has(request.to),
    };
    if (EXTRACT_MEDIA_FORMATS.has(request.to)) options['extract-media'] = 'media';

    postProgress(48, 'Dokument wird gelesen …');
    const inputBlob = new Blob([new Uint8Array(request.input)]);
    const result = await pandoc.convert(options, null, { [inputName]: inputBlob });
    postProgress(88, 'Datei wird vorbereitet …');
    const outputBlob = result.files?.[outputName];
    if (!outputBlob) throw new Error(describePandocError(result));
    const outputBytes = new Uint8Array(await outputBlob.arrayBuffer());
    if (!outputBytes.byteLength) throw new Error('Die Engine hat eine leere Datei erzeugt.');

    const mediaEntries = Object.entries(result.mediaFiles ?? {})
      .filter(([name, blob]) => name !== outputName && blob instanceof Blob && blob.size > 0);
    if (mediaEntries.length > 0) {
      const zipBytes = await createZip([
        { name: request.outputFileName, data: outputBytes },
        ...mediaEntries.map(([name, blob]) => ({ name: name.replace(/^\/+/, ''), data: blob })),
      ]);
      postProgress(96, 'Medien werden gebündelt …');
      const buffer = zipBytes.buffer as ArrayBuffer;
      scope.postMessage({ type: 'done', output: buffer, mime: 'application/zip', zipped: true }, [buffer]);
      return;
    }

    postProgress(96, 'Datei wird vorbereitet …');
    const buffer = outputBytes.buffer as ArrayBuffer;
    scope.postMessage({ type: 'done', output: buffer, mime: getOutputMime('document', request.to), zipped: false }, [buffer]);
  } catch (error) {
    scope.postMessage({
      type: 'error',
      message: error instanceof Error && error.message.startsWith('Die ') || error instanceof Error && error.message.startsWith('Das ')
        ? error.message
        : describePandocError(null, error),
    });
  }
};
