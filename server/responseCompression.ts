import { brotliCompress, constants as zlibConstants, gzip } from 'node:zlib';
import type { NextFunction, Request, Response } from 'express';

const MIN_COMPRESS_BYTES = 512;
const COMPRESSIBLE_TYPE = /^(?!text\/event-stream)(?:text\/|application\/(?:json|javascript|xml|xhtml\+xml|manifest\+json)|image\/svg\+xml)/i;
// Responses with credentials or session secrets stay uncompressed to reduce
// compression side-channel exposure. Plan data itself contains no credentials.
const SKIP_PATHS = new Set([
  '/api/session',
  '/api/session-status',
  '/api/login',
  '/api/logout',
  '/api/react/session',
  '/api/react/login',
  '/api/react/logout',
  '/api/react/pin',
  '/api/react/subscriptions',
  '/api/react/subscriptions/test',
  '/api/react/display-preferences',
  '/api/react/info/acknowledge',
  '/login',
  '/pin-aendern',
  '/abos',
  '/abos/test',
]);

function encodingQuality(header: string | undefined, name: string): number {
  if (!header) return 0;
  let wildcard = 0;
  for (const part of header.split(',')) {
    const [rawName, ...params] = part.trim().toLowerCase().split(';');
    if (!rawName) continue;
    let quality = 1;
    for (const param of params) {
      const match = /^q=([0-9.]+)$/.exec(param.trim());
      if (match) quality = Number(match[1]);
    }
    if (!Number.isFinite(quality)) quality = 0;
    if (rawName === name) return quality;
    if (rawName === '*') wildcard = quality;
  }
  return wildcard;
}

function pickEncoding(header: string | undefined): 'br' | 'gzip' | null {
  const br = encodingQuality(header, 'br');
  const gzipQuality = encodingQuality(header, 'gzip');
  if (br <= 0 && gzipQuality <= 0) return null;
  return br >= gzipQuality ? 'br' : 'gzip';
}

function appendVary(current: string | number | string[] | undefined, value: string): string {
  const existing = Array.isArray(current) ? current.join(', ') : String(current ?? '');
  const values = existing.split(',').map(entry => entry.trim()).filter(Boolean);
  if (!values.some(entry => entry.toLowerCase() === value.toLowerCase())) values.push(value);
  return values.join(', ');
}

function compressBuffer(buffer: Buffer, encoding: 'br' | 'gzip'): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (encoding === 'br') {
      brotliCompress(buffer, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
          [zlibConstants.BROTLI_PARAM_SIZE_HINT]: buffer.length,
        },
      }, (error, result) => error ? reject(error) : resolve(result));
      return;
    }
    gzip(buffer, { level: 6 }, (error, result) => error ? reject(error) : resolve(result));
  });
}

function bodyBuffer(body: unknown): Buffer | null {
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof Uint8Array) return Buffer.from(body);
  return null;
}

export function responseCompression(options: { enabled?: boolean } = {}) {
  const enabled = options.enabled ?? (process.env.COMPRESSION_ENABLED !== 'false');
  return (request: Request, response: Response, next: NextFunction): void => {
    if (!enabled || request.method === 'HEAD') {
      next();
      return;
    }
    const originalSend = response.send.bind(response);
    let intercepted = false;
    response.send = ((body?: unknown) => {
      if (intercepted) return originalSend(body);
      intercepted = true;
      try {
        const pathname = request.path.replace(/\/+$/, '') || '/';
        if (SKIP_PATHS.has(pathname)) return originalSend(body);
        if (response.getHeader('Content-Encoding')) return originalSend(body);
        const cacheControl = String(response.getHeader('Cache-Control') ?? '').toLowerCase();
        if (cacheControl.includes('no-transform')) return originalSend(body);
        const status = response.statusCode;
        if (status < 200 || status === 204 || status === 304) return originalSend(body);
        const buffer = bodyBuffer(body);
        if (!buffer || buffer.length < MIN_COMPRESS_BYTES) return originalSend(body);
        const contentType = String(response.getHeader('Content-Type') ?? '');
        if (!COMPRESSIBLE_TYPE.test(contentType)) return originalSend(body);
        response.setHeader('Vary', appendVary(response.getHeader('Vary'), 'Accept-Encoding'));
        const encoding = pickEncoding(request.headers['accept-encoding']);
        if (!encoding) return originalSend(body);
        response.setHeader('Content-Encoding', encoding);
        response.removeHeader('Content-Length');
        response.removeHeader('ETag');
        compressBuffer(buffer, encoding).then(compressed => {
          if (response.headersSent || response.writableEnded) return;
          response.setHeader('Content-Length', String(compressed.length));
          originalSend(compressed);
        }).catch(() => {
          if (response.headersSent || response.writableEnded) return;
          response.removeHeader('Content-Encoding');
          response.removeHeader('Content-Length');
          originalSend(body);
        });
        return response;
      } catch {
        return originalSend(body);
      }
    }) as Response['send'];
    next();
  };
}
