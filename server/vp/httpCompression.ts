import { brotliCompress, constants as zlibConstants, deflate, gzip } from 'node:zlib';

export type HttpEncoding = 'br' | 'gzip' | 'deflate';

export function selectHttpEncoding(header: string | readonly string[] | undefined): HttpEncoding | null {
  const raw = typeof header === 'string' ? header : header?.join(',') ?? '';
  if (!raw) return null;
  const accepted = new Map<string, number>();
  for (const part of raw.split(',')) {
    const [namePart, ...params] = part.trim().split(';');
    const name = namePart?.trim().toLowerCase();
    if (!name) continue;
    let quality = 1;
    for (const param of params) {
      const match = /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(param);
      if (!match) continue;
      const value = Number(match[1]);
      if (Number.isFinite(value)) quality = value;
    }
    accepted.set(name, quality);
  }
  const qualityOf = (name: HttpEncoding): number => {
    if (accepted.has(name)) return accepted.get(name)!;
    if (accepted.has('*')) return accepted.get('*')!;
    return 0;
  };
  for (const encoding of ['br', 'gzip', 'deflate'] as const) {
    if (qualityOf(encoding) > 0) return encoding;
  }
  return null;
}

export function compressHttpBody(body: Buffer, encoding: HttpEncoding): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const done = (error: Error | null, result: Buffer): void => {
      if (error) reject(error);
      else resolve(result);
    };
    if (encoding === 'br') {
      brotliCompress(body, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } }, done);
    } else if (encoding === 'gzip') {
      gzip(body, { level: 5 }, done);
    } else {
      deflate(body, { level: 5 }, done);
    }
  });
}

export function appendVary(existing: string | number | string[] | undefined, value: string): string {
  const current = Array.isArray(existing) ? existing.join(', ') : existing === undefined ? '' : String(existing);
  const values = current.split(',').map((entry) => entry.trim()).filter(Boolean);
  if (!values.some((entry) => entry.toLowerCase() === value.toLowerCase())) values.push(value);
  return values.join(', ');
}
