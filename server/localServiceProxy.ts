import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Request, RequestHandler } from 'express';
import type { Duplex } from 'node:stream';

type PathRewriter = (requestUrl: string, method?: string) => string | null;
type ResponseTransformer = (request: Request, targetPath: string, contentType: string, body: Buffer) => Buffer | null;

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function forwardedHeaders(request: Request, targetHost: string): http.OutgoingHttpHeaders {
  const headers: http.OutgoingHttpHeaders = { ...request.headers };
  for (const header of HOP_BY_HOP_HEADERS) delete headers[header];
  headers.host = request.get('host') || targetHost;
  headers['x-forwarded-for'] = request.ip || request.socket.remoteAddress || '';
  headers['x-forwarded-host'] = request.get('host') || targetHost;
  headers['x-forwarded-proto'] = request.protocol;
  return headers;
}

function responseHeaders(response: IncomingMessage): http.OutgoingHttpHeaders {
  const headers: http.OutgoingHttpHeaders = { ...response.headers };
  for (const header of HOP_BY_HOP_HEADERS) delete headers[header];
  return headers;
}

function rawResponseHead(response: IncomingMessage): string {
  const status = response.statusCode ?? 502;
  const phrase = response.statusMessage ?? 'Bad Gateway';
  const headers = response.rawHeaders.reduce<string[]>((lines, value, index, list) => {
    if (index % 2 === 0) lines.push(`${value}: ${list[index + 1]}`);
    return lines;
  }, []);
  return `HTTP/${response.httpVersion} ${status} ${phrase}\r\n${headers.join('\r\n')}\r\n\r\n`;
}

export function createLocalServiceProxy(targetUrl: string, rewritePath: PathRewriter, transformResponse?: ResponseTransformer): {
  middleware: RequestHandler;
  handleUpgrade: (request: IncomingMessage, socket: Duplex, head: Buffer) => boolean;
} {
  const target = new URL(targetUrl);
  if (target.protocol !== 'http:' || target.pathname !== '/' || target.username || target.password || target.search || target.hash) {
    throw new TypeError('Local service proxy targets must be plain HTTP origins without credentials or a query.');
  }

  const middleware: RequestHandler = (request, response, next) => {
    const targetPath = rewritePath(request.url, request.method);
    if (targetPath === null) {
      next();
      return;
    }
    if (!targetPath.startsWith('/') || targetPath.startsWith('//')) {
      response.status(400).type('text/plain').send('Ungültiger Proxy-Pfad.');
      return;
    }

    const upstreamRequest = http.request({
      hostname: target.hostname,
      port: target.port || 80,
      method: request.method,
      path: targetPath,
      headers: { ...forwardedHeaders(request, target.host), ...(transformResponse ? { 'accept-encoding': 'identity' } : {}) },
    }, (upstream) => {
      upstream.on('error', (error) => response.destroy(error));
      const headers = responseHeaders(upstream);
      const contentType = String(headers['content-type'] ?? '');
      const isTransformable = Boolean(transformResponse && /(?:text\/html|javascript)/i.test(contentType) && request.method !== 'HEAD');
      if (!isTransformable) {
        response.writeHead(upstream.statusCode ?? 502, headers);
        upstream.pipe(response);
        return;
      }
      const chunks: Buffer[] = [];
      upstream.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      upstream.on('end', () => {
        let body = Buffer.concat(chunks);
        let transformed = false;
        try {
          const result = transformResponse!(request, targetPath, contentType, body);
          if (result) {
            body = result;
            transformed = true;
          }
        } catch (error) {
          console.error('[LocalProxy] Response transform failed:', error);
        }
        if (transformed) {
          delete headers['content-length'];
          delete headers.etag;
          delete headers['last-modified'];
          headers['cache-control'] = 'no-store';
        }
        response.writeHead(upstream.statusCode ?? 502, headers);
        response.end(body);
      });
    });
    upstreamRequest.setTimeout(120_000, () => upstreamRequest.destroy(new Error('Local service proxy timed out.')));
    upstreamRequest.on('error', (error) => {
      console.error('[LocalProxy] Upstream request failed:', error);
      if (response.headersSent) {
        response.destroy(error);
      } else {
        response.status(502).set('Cache-Control', 'no-store').type('text/plain').send('Der Vertretungsplan ist momentan nicht erreichbar.');
      }
    });
    request.on('aborted', () => upstreamRequest.destroy());
    request.pipe(upstreamRequest);
  };

  const handleUpgrade = (request: IncomingMessage, clientSocket: Duplex, head: Buffer): boolean => {
    const targetPath = rewritePath(request.url ?? '/', request.method);
    if (targetPath === null) return false;
    if (!targetPath.startsWith('/') || targetPath.startsWith('//')) {
      clientSocket.destroy();
      return true;
    }
    const headers: http.OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (!HOP_BY_HOP_HEADERS.has(name) && value !== undefined) headers[name] = value;
    }
    headers.host = request.headers.host || target.host;
    headers.connection = 'Upgrade';
    headers.upgrade = request.headers.upgrade || 'websocket';

    const upstreamRequest = http.request({
      hostname: target.hostname,
      port: target.port || 80,
      method: request.method,
      path: targetPath,
      headers,
    });
    upstreamRequest.on('upgrade', (upstreamResponse, upstreamSocket, upstreamHead) => {
      clientSocket.write(rawResponseHead(upstreamResponse));
      if (upstreamHead.length) clientSocket.write(upstreamHead);
      if (head.length) upstreamSocket.write(head);
      upstreamSocket.pipe(clientSocket).pipe(upstreamSocket);
    });
    upstreamRequest.on('response', (upstreamResponse) => {
      clientSocket.write(rawResponseHead(upstreamResponse));
      upstreamResponse.pipe(clientSocket);
    });
    upstreamRequest.on('error', (error) => {
      console.error('[LocalProxy] Upstream upgrade failed:', error);
      clientSocket.destroy();
    });
    clientSocket.on('error', () => upstreamRequest.destroy());
    upstreamRequest.end();
    return true;
  };

  return { middleware, handleUpgrade };
}

export function attachLocalProxyUpgrades(
  server: Server,
  proxies: ReadonlyArray<{ handleUpgrade: (request: IncomingMessage, socket: Duplex, head: Buffer) => boolean }>,
  destroyUnmatched = false,
): void {
  server.on('upgrade', (request, socket, head) => {
    for (const proxy of proxies) {
      if (proxy.handleUpgrade(request, socket, head)) return;
    }
    if (destroyUnmatched) socket.destroy();
  });
}
