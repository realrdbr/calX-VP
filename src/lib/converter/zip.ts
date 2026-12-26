export type ZipData = Blob | ArrayBuffer | Uint8Array | string;

export interface ZipEntry {
  name: string;
  data: ZipData;
  date?: Date;
}

let crcTable: Uint32Array | null = null;

function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  crcTable = table;
  return table;
}

export function crc32(bytes: Uint8Array): number {
  const table = getCrcTable();
  let value = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    value = table[(value ^ bytes[index]!) & 0xff]! ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

async function toBytes(data: ZipData): Promise<Uint8Array> {
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (typeof Blob !== 'undefined' && data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  throw new Error('Nicht unterstützter ZIP-Inhalt.');
}

function sanitizeName(name: string): string {
  const parts = name
    .replace(/\\/g, '/')
    .split('/')
    .filter(part => part && part !== '.' && part !== '..')
    .map(part => part.replace(/[\u0000-\u001f\u007f]/g, '_'));
  return parts.join('/') || 'datei';
}

function dosDateTime(date: Date): { time: number; day: number } {
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  const year = Math.min(2107, Math.max(1980, safe.getFullYear()));
  const month = Math.min(12, Math.max(1, safe.getMonth() + 1));
  const dayOfMonth = Math.min(31, Math.max(1, safe.getDate()));
  const hours = Math.min(23, Math.max(0, safe.getHours()));
  const minutes = Math.min(59, Math.max(0, safe.getMinutes()));
  const seconds = Math.min(59, Math.max(0, safe.getSeconds()));
  return {
    time: ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | ((Math.floor(seconds / 2)) & 0x1f),
    day: (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (dayOfMonth & 0x1f),
  };
}

/**
 * Minimal ZIP writer using the STORE method. All data stays in the browser;
 * this is used for bulk downloads and document conversions with media files.
 */
export async function createZip(entries: ZipEntry[], fallbackDate = new Date()): Promise<Uint8Array<ArrayBuffer>> {
  if (entries.length > 0xffff) throw new Error('Zu viele Dateien für ein ZIP-Archiv.');
  const encoder = new TextEncoder();
  const prepared: Array<{
    nameBytes: Uint8Array;
    bytes: Uint8Array;
    crc: number;
    offset: number;
    time: number;
    day: number;
  }> = [];
  let localSize = 0;
  let centralSize = 0;
  for (const entry of entries) {
    const bytes = await toBytes(entry.data);
    if (bytes.byteLength > 0xffffffff) throw new Error('Datei ist zu groß für ein ZIP-Archiv.');
    const nameBytes = encoder.encode(sanitizeName(entry.name));
    if (nameBytes.byteLength > 0xffff) throw new Error('Dateiname ist zu lang für ein ZIP-Archiv.');
    const { time, day } = dosDateTime(entry.date ?? fallbackDate);
    const record = {
      nameBytes,
      bytes,
      crc: crc32(bytes),
      offset: localSize,
      time,
      day,
    };
    prepared.push(record);
    localSize += 30 + nameBytes.byteLength + bytes.byteLength;
    centralSize += 46 + nameBytes.byteLength;
  }
  const total = localSize + centralSize + 22;
  if (total > 0xffffffff) throw new Error('Das ZIP-Archiv wäre zu groß.');
  const output = new Uint8Array(total);
  const view = new DataView(output.buffer);
  const writeU16 = (offset: number, value: number) => view.setUint16(offset, value, true);
  const writeU32 = (offset: number, value: number) => view.setUint32(offset, value >>> 0, true);
  const flags = 0x0800; // UTF-8 file names
  let cursor = 0;
  for (const record of prepared) {
    writeU32(cursor, 0x04034b50);
    writeU16(cursor + 4, 20);
    writeU16(cursor + 6, flags);
    writeU16(cursor + 8, 0);
    writeU16(cursor + 10, record.time);
    writeU16(cursor + 12, record.day);
    writeU32(cursor + 14, record.crc);
    writeU32(cursor + 18, record.bytes.byteLength);
    writeU32(cursor + 22, record.bytes.byteLength);
    writeU16(cursor + 26, record.nameBytes.byteLength);
    writeU16(cursor + 28, 0);
    cursor += 30;
    output.set(record.nameBytes, cursor);
    cursor += record.nameBytes.byteLength;
    output.set(record.bytes, cursor);
    cursor += record.bytes.byteLength;
  }
  const centralStart = cursor;
  for (const record of prepared) {
    writeU32(cursor, 0x02014b50);
    writeU16(cursor + 4, 20);
    writeU16(cursor + 6, 20);
    writeU16(cursor + 8, flags);
    writeU16(cursor + 10, 0);
    writeU16(cursor + 12, record.time);
    writeU16(cursor + 14, record.day);
    writeU32(cursor + 16, record.crc);
    writeU32(cursor + 20, record.bytes.byteLength);
    writeU32(cursor + 24, record.bytes.byteLength);
    writeU16(cursor + 28, record.nameBytes.byteLength);
    writeU16(cursor + 30, 0);
    writeU16(cursor + 32, 0);
    writeU16(cursor + 34, 0);
    writeU16(cursor + 36, 0);
    writeU32(cursor + 38, 0);
    writeU32(cursor + 42, record.offset);
    cursor += 46;
    output.set(record.nameBytes, cursor);
    cursor += record.nameBytes.byteLength;
  }
  const centralEnd = cursor;
  writeU32(cursor, 0x06054b50);
  writeU16(cursor + 4, 0);
  writeU16(cursor + 6, 0);
  writeU16(cursor + 8, prepared.length);
  writeU16(cursor + 10, prepared.length);
  writeU32(cursor + 12, centralEnd - centralStart);
  writeU32(cursor + 16, centralStart);
  writeU16(cursor + 20, 0);
  return output;
}
