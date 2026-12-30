import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  buildFfmpegArgs,
  detectInput,
  formatBytes,
  getDefaultTarget,
  getInputAccept,
  getOutputExtension,
  getOutputMime,
  getOutputOptions,
  parseFfmpegDuration,
  PANDOC_READERS,
  PANDOC_WRITERS,
  QUALITY_PRESETS,
} from '../src/lib/converter/formats.ts';
import { createZip, crc32 } from '../src/lib/converter/zip.ts';
import {
  compareSemver,
  extractPackageFiles,
  parseIntegrity,
  pickHighestSatisfying,
  rewritePandocCore,
  satisfiesRange,
  verifyIntegrity,
} from '../ops-ts/converter_runtime.ts';

function tarHeader(name: string, size: number): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  header.write('0000600\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.fill(32, 148, 156);
  header[156] = '0'.charCodeAt(0);
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return header;
}

function tarWithFiles(files: Array<{ name: string; content: Buffer | string }>): Buffer {
  const chunks: Buffer[] = [];
  for (const file of files) {
    const content = Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content);
    chunks.push(tarHeader(file.name, content.length), content, Buffer.alloc((512 - (content.length % 512)) % 512));
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

function storedZipEntries(zip: Uint8Array): Array<{ name: string; data: Uint8Array; method: number; crc: number }> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const entries: Array<{ name: string; data: Uint8Array; method: number; crc: number }> = [];
  let offset = 0;
  while (offset + 4 <= zip.byteLength) {
    const signature = view.getUint32(offset, true);
    if (signature === 0x02014b50) break;
    assert.equal(signature, 0x04034b50);
    const method = view.getUint16(offset + 8, true);
    const crc = view.getUint32(offset + 14, true);
    const compressed = view.getUint32(offset + 18, true);
    const size = view.getUint32(offset + 22, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    assert.equal(compressed, size);
    const name = new TextDecoder().decode(zip.subarray(offset + 30, offset + 30 + nameLength));
    const start = offset + 30 + nameLength + extraLength;
    entries.push({ name, data: zip.subarray(start, start + compressed), method, crc });
    offset = start + compressed;
  }
  assert.equal(view.getUint32(zip.byteLength - 22, true), 0x06054b50);
  return entries;
}

test('converter detects supported inputs and keeps unsupported formats blocked', () => {
  assert.deepEqual(
    { category: detectInput('FOTO.JPEG')?.category, format: detectInput('FOTO.JPEG')?.format },
    { category: 'image', format: 'jpg' },
  );
  assert.equal(detectInput('notizen.tif')?.format, 'tiff');
  assert.equal(detectInput('symbol.ico')?.format, 'ico');
  assert.equal(detectInput('brief.docx')?.category, 'document');
  assert.equal(detectInput('skript.markdown')?.format, 'md');
  assert.equal(detectInput('clip.MP4')?.category, 'video');
  assert.equal(detectInput('song.MP3')?.category, 'audio');
  for (const name of ['zeichnung.svg', 'bild.avif', 'foto.heic', 'dokument.pdf', 'ohne-endung']) {
    assert.equal(detectInput(name), null, name);
  }
  const accept = getInputAccept();
  assert.match(accept, /\.docx/);
  assert.match(accept, /\.mp4/);
  assert.doesNotMatch(accept, /\.svg|\.heic|\.pdf/);
});

test('converter default targets always differ from the source format', () => {
  assert.equal(getDefaultTarget('image', 'png'), 'jpg');
  assert.equal(getDefaultTarget('image', 'jpg'), 'png');
  assert.equal(getDefaultTarget('document', 'docx'), 'md');
  assert.match(getOutputOptions('image', 'jpg').map(option => option.id).join(','), /pdf/);
  assert.ok(!getOutputOptions('image', 'jpg').some(option => option.id === 'jpg'));
  assert.equal(getDefaultTarget('video', 'mp4'), 'webm');
  assert.equal(getDefaultTarget('video', 'webm'), 'mp4');
  const videoOptions = getOutputOptions('video', 'mp4');
  assert.ok(videoOptions.some(option => option.group === 'audio' && option.id === 'mp3'));
  assert.ok(!videoOptions.some(option => option.id === 'mp4'));
  const cases: Array<[Parameters<typeof getDefaultTarget>[0], string]> = [
    ['image', 'jpg'], ['image', 'png'], ['image', 'webp'], ['image', 'gif'], ['image', 'bmp'], ['image', 'tiff'], ['image', 'ico'], ['image', 'psd'],
    ['document', 'docx'], ['document', 'odt'], ['document', 'epub'], ['document', 'md'], ['document', 'html'], ['document', 'txt'], ['document', 'rtf'], ['document', 'rst'], ['document', 'tex'], ['document', 'org'], ['document', 'opml'], ['document', 'csv'], ['document', 'tsv'],
    ['audio', 'mp3'], ['audio', 'wav'], ['audio', 'flac'], ['audio', 'ogg'], ['audio', 'opus'], ['audio', 'm4a'], ['audio', 'aac'], ['audio', 'wma'], ['audio', 'aiff'],
    ['video', 'mp4'], ['video', 'm4v'], ['video', 'webm'], ['video', 'mkv'], ['video', 'mov'], ['video', 'avi'],
  ];
  for (const [category, format] of cases) {
    const target = getDefaultTarget(category, format);
    assert.ok(target, `${category}:${format}`);
    assert.notEqual(target, format, `${category}:${format}`);
  }
});

test('converter output helper map document formats to real Pandoc readers and writers', () => {
  assert.equal(PANDOC_READERS.md, 'markdown');
  assert.equal(PANDOC_READERS.txt, 'markdown');
  assert.equal(PANDOC_READERS.tex, 'latex');
  assert.equal(PANDOC_WRITERS.md, 'markdown');
  assert.equal(PANDOC_WRITERS.txt, 'plain');
  assert.equal(PANDOC_WRITERS.tex, 'latex');
  assert.equal(getOutputExtension('document', 'md'), 'md');
  assert.equal(getOutputExtension('video', 'mp3'), 'mp3');
  assert.equal(getOutputMime('video', 'mp3'), 'audio/mpeg');
  assert.equal(getOutputMime('image', 'jpg'), 'image/jpeg');
});

test('FFmpeg arguments stay local, strip metadata, and select the right codecs', () => {
  const mp3 = buildFfmpegArgs('mp4', 'mp3', 'compact');
  assert.ok(mp3.includes('input.mp4'));
  assert.ok(mp3.includes('output.mp3'));
  assert.ok(mp3.includes('libmp3lame'));
  assert.ok(mp3.includes('96k'));
  assert.ok(mp3.includes('-vn'));
  assert.deepEqual(mp3.slice(mp3.indexOf('-map_metadata'), mp3.indexOf('-map_metadata') + 2), ['-map_metadata', '-1']);
  const webm = buildFfmpegArgs('mp4', 'webm', 'high');
  assert.ok(webm.includes('libvpx'));
  assert.ok(webm.includes('libvorbis'));
  assert.ok(webm.includes(String(QUALITY_PRESETS.high.webmCrf)));
  assert.equal(webm[webm.indexOf('-b:a') + 1], '192k');
  assert.ok(!webm.includes('256k'));
  const ogg = buildFfmpegArgs('wav', 'ogg', 'high');
  assert.equal(ogg[ogg.indexOf('-b:a') + 1], '192k');
  const wav = buildFfmpegArgs('mp3', 'wav', 'balanced');
  assert.ok(wav.includes('pcm_s16le'));
  assert.ok(!wav.includes('-b:a'));
  const gif = buildFfmpegArgs('mov', 'gif', 'balanced');
  assert.ok(gif.includes('fps=10,scale=480:-2:flags=lanczos'));
  assert.throws(() => buildFfmpegArgs('mp3', 'exe', 'balanced'));
});

test('FFmpeg probe duration parser handles timed and untimed inputs', () => {
  assert.equal(parseFfmpegDuration(['  Duration: 00:02:10.04, start: 0.000000, bitrate: 7 kb/s']), 130.04);
  assert.equal(parseFfmpegDuration(['Duration: 01:00:00.50']), 3600.5);
  assert.equal(parseFfmpegDuration(['Duration: N/A, bitrate: N/A']), null);
  assert.equal(parseFfmpegDuration([]), null);
});

test('byte formatting and labeled limits are consistent', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1,5 KB');
  assert.equal(formatBytes(25 * 1024 * 1024), '25 MB');
});

test('ZIP writer stores files with correct CRCs, UTF-8 names, and safe paths', async () => {
  const zip = await createZip([
    { name: '../ordner/über.txt', data: 'Hallo Welt' },
    { name: 'a\\b.bin', data: Uint8Array.of(1, 2, 3), date: new Date(2026, 0, 2, 3, 4, 5) },
  ]);
  const entries = storedZipEntries(zip);
  assert.deepEqual(entries.map(entry => entry.name), ['ordner/über.txt', 'a/b.bin']);
  assert.equal(entries[0]!.method, 0);
  assert.equal(new TextDecoder().decode(entries[0]!.data), 'Hallo Welt');
  assert.deepEqual([...entries[1]!.data], [1, 2, 3]);
  for (const entry of entries) assert.equal(entry.crc, crc32(entry.data));
});

test('runtime integrity checks select the strongest hash and reject tampering', () => {
  const data = Buffer.from('converter-runtime-data');
  const sha512 = `sha512-${createHash('sha512').update(data).digest('base64')}`;
  const sha1 = `sha1-${createHash('sha1').update(data).digest('base64')}`;
  assert.equal(parseIntegrity(`${sha1} ${sha512}`)?.algorithm, 'sha512');
  assert.equal(verifyIntegrity(data, sha512), true);
  assert.equal(verifyIntegrity(Buffer.from('tampered'), sha512), false);
  assert.equal(verifyIntegrity(data, 'sha256-abc'), false);
  assert.equal(parseIntegrity('not-an-integrity-value'), null);
});

test('runtime semver matching resolves compatible engine releases', () => {
  assert.ok(compareSemver('0.13.0', '0.12.9') > 0);
  assert.ok(compareSemver('1.0.0', '1.0.0-beta.1') > 0);
  assert.equal(satisfiesRange('0.13.0', '^0.13.0'), true);
  assert.equal(satisfiesRange('0.13.4', '^0.13.0'), true);
  assert.equal(satisfiesRange('0.14.0', '^0.13.0'), false);
  assert.equal(satisfiesRange('0.12.9', '^0.13.0'), false);
  assert.equal(satisfiesRange('1.4.2', '^1.2.0'), true);
  assert.equal(satisfiesRange('2.0.0', '^1.2.0'), false);
  assert.equal(satisfiesRange('0.4.9', '~0.4.2'), true);
  assert.equal(satisfiesRange('0.5.0', '~0.4.2'), false);
  assert.equal(satisfiesRange('0.4.3', '>=0.4.2 <0.5.0'), true);
  assert.equal(satisfiesRange('0.13.1', '^0.12.0 || ^0.13.0'), true);
  assert.equal(satisfiesRange('1.0.0-beta.1', '^1.0.0'), false);
  assert.equal(pickHighestSatisfying(['0.12.9', '0.13.0', '0.13.2', '0.14.0', '0.15.0-beta.1'], '^0.13.0'), '0.13.2');
  assert.equal(pickHighestSatisfying(['1.0.0', '2.0.0'], '^3.0.0'), null);
});

test('runtime tarball extraction copies only requested files and licenses', () => {
  const tar = tarWithFiles([
    { name: 'package/dist/index.js', content: 'module-code' },
    { name: 'package/LICENSE', content: 'license-text' },
    { name: 'package/scripts/postinstall.js', content: 'never-copy' },
  ]);
  const files = extractPackageFiles(tar, { 'dist/index.js': 'magick/index.js' }, 'licenses/imagemagick.txt');
  assert.deepEqual([...files.keys()].sort(), ['licenses/imagemagick.txt', 'magick/index.js']);
  assert.equal(files.get('magick/index.js')?.toString('utf8'), 'module-code');
  assert.equal(files.get('licenses/imagemagick.txt')?.toString('utf8'), 'license-text');
  assert.throws(() => extractPackageFiles(tar, { 'dist/index.js': '../escape.js' }));
  assert.throws(() => extractPackageFiles(tar, { 'dist/index.js': '/absolute.js' }));
});

test('Pandoc core rewrite keeps CLI strings intact and rewrites the WASI import', () => {
  const source = [
    'import { WASI } from "@bjorn3/browser_wasi_shim";',
    'if (arg === "--from") { options.from = argParts[++i]; }',
    'export function createPandocInstance() {}',
  ].join('\n');
  const rewritten = rewritePandocCore(source);
  assert.match(rewritten, /from "\.\/wasi\/index\.js"/);
  assert.doesNotMatch(rewritten, /@bjorn3\/browser_wasi_shim/);
  assert.match(rewritten, /options\.from = argParts/);
});
