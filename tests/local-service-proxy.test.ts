import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import { createLocalServiceProxy } from '../server/localServiceProxy.ts';
import { normalizeUsernameRoute } from '../server/usernameRoute.ts';

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

test('local service proxy forwards prefixed VP paths without changing the route or query', async () => {
  const upstream = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({
      url: request.url,
      forwardedFor: request.headers['x-forwarded-for'],
      host: request.headers.host,
    }));
  });
  const upstreamPort = await listen(upstream);
  const proxy = createLocalServiceProxy(`http://127.0.0.1:${upstreamPort}`, (url) =>
    normalizeUsernameRoute(url, 'vp') ? url : null);
  const app = express();
  app.use(proxy.middleware);
  app.use((_request, response) => response.status(404).end());
  const edge = createServer(app);
  const edgePort = await listen(edge);

  try {
    const response = await fetch(`http://127.0.0.1:${edgePort}/student/vp/lehrer?woche=2026-W49`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      url: '/student/vp/lehrer?woche=2026-W49',
      forwardedFor: '127.0.0.1',
      host: `127.0.0.1:${edgePort}`,
    });
    const unrelated = await fetch(`http://127.0.0.1:${edgePort}/student/calendar`);
    assert.equal(unrelated.status, 404);
  } finally {
    await Promise.all([upstream, edge].map(server => new Promise<void>((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve()))));
  }
});
