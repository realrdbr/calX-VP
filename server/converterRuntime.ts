import express from 'express';
import fs from 'fs';
import path from 'path';

interface EngineAssets {
  name: string;
  version: string;
  entry: string;
  wasm: string;
  wasiVersion?: string;
  coreVersion?: string;
  worker?: string;
  core?: string;
}

interface RuntimeState {
  schema: 1;
  runtimeId: string;
  checkedAt: string;
  updatedAt: string;
  engines: {
    image: EngineAssets;
    document: EngineAssets;
    media: EngineAssets;
  };
}

const RUNTIME_ID_PATTERN = /^[A-Za-z0-9._-]{3,160}$/;
const ASSET_PATH_PATTERN = /^[A-Za-z0-9._/-]+$/;

function stateDirectory(): string {
  const configured = process.env.CONVERTER_RUNTIME_DIR?.trim();
  return configured || path.join(process.cwd(), '.local-state', 'converter');
}

function versionsDirectory(): string {
  return path.join(stateDirectory(), 'versions');
}

function readRuntimeState(): RuntimeState | null {
  try {
    const raw = fs.readFileSync(path.join(stateDirectory(), 'state.json'), 'utf8');
    const parsed = JSON.parse(raw) as Partial<RuntimeState>;
    if (!parsed || parsed.schema !== 1) return null;
    if (typeof parsed.runtimeId !== 'string' || !RUNTIME_ID_PATTERN.test(parsed.runtimeId)) return null;
    if (typeof parsed.checkedAt !== 'string' || typeof parsed.updatedAt !== 'string') return null;
    if (!parsed.engines || typeof parsed.engines !== 'object') return null;
    const engines = parsed.engines as Record<string, unknown>;
    for (const key of ['image', 'document', 'media']) {
      const engine = engines[key];
      if (!engine || typeof engine !== 'object') return null;
      const value = engine as Record<string, unknown>;
      if (typeof value.name !== 'string' || typeof value.version !== 'string') return null;
    }
    return parsed as RuntimeState;
  } catch {
    return null;
  }
}

function engineRoot(runtimeId: string): string {
  return path.resolve(versionsDirectory(), runtimeId);
}

function fileExists(file: string): boolean {
  try {
    const info = fs.lstatSync(file);
    return info.isFile() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

function runtimeDirectoryReady(runtimeId: string): boolean {
  const root = engineRoot(runtimeId);
  try {
    const info = fs.lstatSync(root);
    if (!info.isDirectory() || info.isSymbolicLink()) return false;
  } catch {
    return false;
  }
  return ['magick/index.js', 'magick/magick.wasm', 'pandoc/core.js', 'pandoc/pandoc.wasm', 'ffmpeg/index.js', 'ffmpeg/worker.js', 'ffmpeg/core/ffmpeg-core.js', 'ffmpeg/core/ffmpeg-core.wasm']
    .every(relative => fileExists(path.join(root, ...relative.split('/'))));
}

export function createConverterRuntimeRouter(): express.Router {
  const router = express.Router();

  router.get('/runtime', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const state = readRuntimeState();
    if (!state || !runtimeDirectoryReady(state.runtimeId)) {
      res.json({ ready: false });
      return;
    }
    res.json({
      ready: true,
      runtimeId: state.runtimeId,
      checkedAt: state.checkedAt,
      updatedAt: state.updatedAt,
      engines: state.engines,
    });
  });

  router.get('/engine/:runtimeId/*', (req, res) => {
    const runtimeId = req.params.runtimeId || '';
    if (!RUNTIME_ID_PATTERN.test(runtimeId) || runtimeId.includes('..')) {
      res.status(400).type('text/plain').send('Ungültige Engine-Anfrage.');
      return;
    }
    const rawRelative = req.params[0] || '';
    const segments = rawRelative.split('/');
    if (!rawRelative || rawRelative.startsWith('/') || rawRelative.includes('\\') || rawRelative.includes('\0')
      || segments.some(segment => !segment || segment === '.' || segment === '..')) {
      res.status(400).type('text/plain').send('Ungültige Engine-Anfrage.');
      return;
    }
    const relative = segments.join('/');
    if (!ASSET_PATH_PATTERN.test(relative) || !/\.(?:js|wasm|txt)$/i.test(relative)) {
      res.status(404).type('text/plain').send('Nicht gefunden.');
      return;
    }
    const root = engineRoot(runtimeId);
    const file = path.resolve(root, ...segments);
    if (!file.startsWith(`${root}${path.sep}`)) {
      res.status(400).type('text/plain').send('Ungültige Engine-Anfrage.');
      return;
    }
    if (!fileExists(file)) {
      res.status(404).type('text/plain').send('Nicht gefunden.');
      return;
    }
    if (relative.endsWith('.js')) res.type('text/javascript; charset=utf-8');
    else if (relative.endsWith('.wasm')) res.type('application/wasm');
    else res.type('text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('Vary', 'Cookie, Authorization, X-Session-Token');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.sendFile(file, error => {
      if (error && !res.headersSent) res.status(404).type('text/plain').send('Nicht gefunden.');
    });
  });

  return router;
}

export function registerConverterRuntimeRoutes(app: express.Express, guard?: express.RequestHandler): void {
  if (guard) app.use('/api/converter', guard, createConverterRuntimeRouter());
  else app.use('/api/converter', createConverterRuntimeRouter());
}
