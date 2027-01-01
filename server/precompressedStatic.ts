import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';

// Liefert beim Build vorbereitete .br/.gz-Dateien vor express.static aus.
// Dadurch müssen große JS/CSS-Dateien nicht bei jeder Anfrage neu komprimiert werden.
export function precompressedStatic(distPath: string) {
  const root = path.resolve(distPath);
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const acceptEncoding = String(req.headers['accept-encoding'] ?? '');
    const wantsBrotli = /\bbr\b/i.test(acceptEncoding);
    const wantsGzip = /\bgzip\b/i.test(acceptEncoding);
    if (!wantsBrotli && !wantsGzip) return next();
    let pathname = '';
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      return next();
    }
    if (pathname === '/' || pathname === '/index.html' || !/\.[a-z0-9]{1,8}$/i.test(pathname)) return next();
    if (pathname.includes('\0') || pathname.includes('\\')) return next();
    const filePath = path.resolve(root, `.${pathname}`);
    if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`)) return next();
    let stats: fs.Stats;
    try {
      stats = fs.statSync(filePath);
    } catch {
      return next();
    }
    if (!stats.isFile()) return next();
    const variants = wantsBrotli ? ['.br', '.gz'] : ['.gz'];
    for (const extension of variants) {
      const variantPath = `${filePath}${extension}`;
      let variantStats: fs.Stats;
      try {
        variantStats = fs.statSync(variantPath);
      } catch {
        continue;
      }
      if (!variantStats.isFile()) continue;
      const encoding = extension === '.br' ? 'br' : 'gzip';
      res.setHeader('Content-Encoding', encoding);
      res.setHeader('Vary', 'Accept-Encoding');
      res.type(path.extname(filePath) || 'application/octet-stream');
      const cacheControl = filePath.includes(`${path.sep}assets${path.sep}`)
        && /-[A-Za-z0-9_-]{8,}\.(?:js|css|svg|png|woff2?)$/i.test(filePath)
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=300';
      res.setHeader('Cache-Control', cacheControl);
      res.setHeader('Last-Modified', stats.mtime.toUTCString());
      const etag = `W/"${stats.size.toString(16)}-${Math.trunc(stats.mtimeMs).toString(16)}-${encoding}"`;
      res.setHeader('ETag', etag);
      if (req.headers['if-none-match'] === etag) {
        res.statusCode = 304;
        res.end();
        return;
      }
      res.setHeader('Content-Length', String(variantStats.size));
      res.statusCode = 200;
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(variantPath);
      stream.on('error', (error) => {
        console.error('[Static] Komprimierte Datei konnte nicht gelesen werden:', error);
        if (!res.headersSent) next();
        else res.destroy();
      });
      stream.pipe(res);
      return;
    }
    next();
  };
}
