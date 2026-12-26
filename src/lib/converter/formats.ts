export type FileCategory = 'image' | 'document' | 'audio' | 'video';
export type QualityPreset = 'compact' | 'balanced' | 'high';

export interface FormatSpec {
  id: string;
  label: string;
  extensions: string[];
  mime: string;
  input: boolean;
  output: boolean;
}

export interface OutputOption {
  id: string;
  label: string;
  group?: 'video' | 'audio';
}

export interface InputInfo {
  category: FileCategory;
  format: string;
  spec: FormatSpec;
}

export interface CategoryLimit {
  maxBytes: number;
  maxLabel: string;
  maxDurationSeconds?: number;
  durationLabel?: string;
}

export interface QualityPresetInfo {
  id: QualityPreset;
  label: string;
  hint: string;
  imageQuality: number;
  audioKbps: number;
  videoCrf: number;
  webmCrf: number;
}

export const MAX_FILES = 20;

export const CATEGORY_LIMITS: Record<FileCategory, CategoryLimit> = {
  image: { maxBytes: 25 * 1024 * 1024, maxLabel: '25 MB' },
  document: { maxBytes: 20 * 1024 * 1024, maxLabel: '20 MB' },
  audio: { maxBytes: 60 * 1024 * 1024, maxLabel: '60 MB' },
  video: {
    maxBytes: 50 * 1024 * 1024,
    maxLabel: '50 MB',
    maxDurationSeconds: 120,
    durationLabel: '2 Min.',
  },
};

export const CATEGORY_LABELS: Record<FileCategory, string> = {
  image: 'Bild',
  document: 'Dokument',
  audio: 'Audio',
  video: 'Video',
};

export const QUALITY_PRESETS: Record<QualityPreset, QualityPresetInfo> = {
  compact: {
    id: 'compact',
    label: 'Kompakt',
    hint: 'Kleinere Dateien, schneller',
    imageQuality: 65,
    audioKbps: 96,
    videoCrf: 30,
    webmCrf: 38,
  },
  balanced: {
    id: 'balanced',
    label: 'Ausgewogen',
    hint: 'Guter Standard',
    imageQuality: 82,
    audioKbps: 192,
    videoCrf: 25,
    webmCrf: 32,
  },
  high: {
    id: 'high',
    label: 'Hoch',
    hint: 'Beste Qualität',
    imageQuality: 92,
    audioKbps: 256,
    videoCrf: 20,
    webmCrf: 26,
  },
};

export const QUALITY_ORDER: QualityPreset[] = ['compact', 'balanced', 'high'];

const IMAGE_FORMATS: FormatSpec[] = [
  { id: 'jpg', label: 'JPG', extensions: ['jpg', 'jpeg', 'jfif'], mime: 'image/jpeg', input: true, output: true },
  { id: 'png', label: 'PNG', extensions: ['png'], mime: 'image/png', input: true, output: true },
  { id: 'webp', label: 'WebP', extensions: ['webp'], mime: 'image/webp', input: true, output: true },
  { id: 'avif', label: 'AVIF', extensions: ['avif'], mime: 'image/avif', input: false, output: true },
  { id: 'gif', label: 'GIF', extensions: ['gif'], mime: 'image/gif', input: true, output: true },
  { id: 'bmp', label: 'BMP', extensions: ['bmp'], mime: 'image/bmp', input: true, output: true },
  { id: 'tiff', label: 'TIFF', extensions: ['tiff', 'tif'], mime: 'image/tiff', input: true, output: true },
  { id: 'ico', label: 'ICO', extensions: ['ico'], mime: 'image/x-icon', input: true, output: true },
  { id: 'psd', label: 'PSD', extensions: ['psd'], mime: 'image/vnd.adobe.photoshop', input: true, output: true },
  { id: 'pdf', label: 'PDF', extensions: ['pdf'], mime: 'application/pdf', input: false, output: true },
];

const DOCUMENT_FORMATS: FormatSpec[] = [
  { id: 'docx', label: 'Word (DOCX)', extensions: ['docx'], mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', input: true, output: true },
  { id: 'odt', label: 'OpenDocument (ODT)', extensions: ['odt'], mime: 'application/vnd.oasis.opendocument.text', input: true, output: true },
  { id: 'epub', label: 'EPUB', extensions: ['epub'], mime: 'application/epub+zip', input: true, output: true },
  { id: 'md', label: 'Markdown', extensions: ['md', 'markdown'], mime: 'text/markdown', input: true, output: true },
  { id: 'html', label: 'HTML', extensions: ['html', 'htm'], mime: 'text/html', input: true, output: true },
  { id: 'txt', label: 'Klartext (TXT)', extensions: ['txt'], mime: 'text/plain', input: true, output: true },
  { id: 'rtf', label: 'RTF', extensions: ['rtf'], mime: 'application/rtf', input: true, output: false },
  { id: 'rst', label: 'reStructuredText', extensions: ['rst'], mime: 'text/x-rst', input: true, output: true },
  { id: 'tex', label: 'LaTeX', extensions: ['tex', 'latex'], mime: 'application/x-tex', input: true, output: true },
  { id: 'org', label: 'Org-mode', extensions: ['org'], mime: 'text/org', input: true, output: true },
  { id: 'opml', label: 'OPML', extensions: ['opml'], mime: 'text/x-opml', input: true, output: true },
  { id: 'csv', label: 'CSV', extensions: ['csv'], mime: 'text/csv', input: true, output: false },
  { id: 'tsv', label: 'TSV', extensions: ['tsv'], mime: 'text/tab-separated-values', input: true, output: false },
];

const AUDIO_FORMATS: FormatSpec[] = [
  { id: 'mp3', label: 'MP3', extensions: ['mp3'], mime: 'audio/mpeg', input: true, output: true },
  { id: 'wav', label: 'WAV', extensions: ['wav'], mime: 'audio/wav', input: true, output: true },
  { id: 'flac', label: 'FLAC', extensions: ['flac'], mime: 'audio/flac', input: true, output: true },
  { id: 'ogg', label: 'OGG', extensions: ['ogg', 'oga'], mime: 'audio/ogg', input: true, output: true },
  { id: 'opus', label: 'Opus', extensions: ['opus'], mime: 'audio/opus', input: true, output: true },
  { id: 'm4a', label: 'M4A', extensions: ['m4a'], mime: 'audio/mp4', input: true, output: true },
  { id: 'aac', label: 'AAC', extensions: ['aac'], mime: 'audio/aac', input: true, output: true },
  { id: 'wma', label: 'WMA', extensions: ['wma'], mime: 'audio/x-ms-wma', input: true, output: false },
  { id: 'aiff', label: 'AIFF', extensions: ['aiff', 'aif'], mime: 'audio/aiff', input: true, output: false },
];

const VIDEO_INPUT_FORMATS: FormatSpec[] = [
  { id: 'mp4', label: 'MP4', extensions: ['mp4'], mime: 'video/mp4', input: true, output: false },
  { id: 'm4v', label: 'M4V', extensions: ['m4v'], mime: 'video/x-m4v', input: true, output: false },
  { id: 'webm', label: 'WebM', extensions: ['webm'], mime: 'video/webm', input: true, output: false },
  { id: 'mkv', label: 'MKV', extensions: ['mkv'], mime: 'video/x-matroska', input: true, output: false },
  { id: 'mov', label: 'MOV', extensions: ['mov'], mime: 'video/quicktime', input: true, output: false },
  { id: 'avi', label: 'AVI', extensions: ['avi'], mime: 'video/x-msvideo', input: true, output: false },
];

const VIDEO_OUTPUTS: FormatSpec[] = [
  { id: 'mp4', label: 'MP4 (H.264)', extensions: ['mp4'], mime: 'video/mp4', input: false, output: true },
  { id: 'webm', label: 'WebM (VP8)', extensions: ['webm'], mime: 'video/webm', input: false, output: true },
  { id: 'mkv', label: 'MKV (H.264)', extensions: ['mkv'], mime: 'video/x-matroska', input: false, output: true },
  { id: 'mov', label: 'MOV (H.264)', extensions: ['mov'], mime: 'video/quicktime', input: false, output: true },
  { id: 'gif', label: 'GIF (480 px, 10 fps)', extensions: ['gif'], mime: 'image/gif', input: false, output: true },
];

const CATEGORY_FORMATS: Record<FileCategory, FormatSpec[]> = {
  image: IMAGE_FORMATS,
  document: DOCUMENT_FORMATS,
  audio: AUDIO_FORMATS,
  video: [...VIDEO_INPUT_FORMATS, ...VIDEO_OUTPUTS],
};

const INPUT_BY_EXTENSION = new Map<string, InputInfo>();
for (const category of ['image', 'document', 'audio', 'video'] as FileCategory[]) {
  for (const spec of CATEGORY_FORMATS[category]) {
    if (!spec.input) continue;
    for (const extension of spec.extensions) {
      if (!INPUT_BY_EXTENSION.has(extension)) {
        INPUT_BY_EXTENSION.set(extension, { category, format: spec.id, spec });
      }
    }
  }
}
// Video output formats are not inputs for the video engine; GIF inputs stay in the image category.
for (const extension of ['mp4', 'm4v', 'webm', 'mkv', 'mov', 'avi']) {
  INPUT_BY_EXTENSION.set(extension, {
    category: 'video',
    format: extension,
    spec: VIDEO_INPUT_FORMATS.find(spec => spec.id === extension)!,
  });
}

const IMAGE_OUTPUT_LABELS: Record<string, string> = {
  jpg: 'JPG',
  png: 'PNG',
  webp: 'WebP',
  avif: 'AVIF',
  gif: 'GIF',
  bmp: 'BMP',
  tiff: 'TIFF',
  ico: 'ICO',
  psd: 'PSD',
  pdf: 'PDF',
};

export function getFileExtension(filename: string): string {
  const base = filename.split(/[\\/]/).pop() || filename;
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

export function getBaseName(filename: string): string {
  const base = filename.split(/[\\/]/).pop() || filename;
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base).trim() || 'datei';
}

export function detectInput(filename: string): InputInfo | null {
  const extension = getFileExtension(filename);
  if (!extension) return null;
  return INPUT_BY_EXTENSION.get(extension) ?? null;
}

export function getInputAccept(): string {
  return [...new Set([...INPUT_BY_EXTENSION.keys()].map(extension => `.${extension}`))].join(',');
}

export function getOutputOptions(category: FileCategory, fromFormat: string): OutputOption[] {
  if (category === 'image') {
    return IMAGE_FORMATS
      .filter(spec => spec.output && spec.id !== fromFormat)
      .map(spec => ({ id: spec.id, label: IMAGE_OUTPUT_LABELS[spec.id] || spec.label }));
  }
  if (category === 'document') {
    return DOCUMENT_FORMATS
      .filter(spec => spec.output && spec.id !== fromFormat)
      .map(spec => ({ id: spec.id, label: spec.label }));
  }
  if (category === 'audio') {
    return AUDIO_FORMATS
      .filter(spec => spec.output && spec.id !== fromFormat)
      .map(spec => ({ id: spec.id, label: spec.label }));
  }
  const videoOptions: OutputOption[] = VIDEO_OUTPUTS
    .filter(spec => spec.id !== fromFormat)
    .map(spec => ({ id: spec.id, label: spec.label, group: 'video' }));
  const audioOptions: OutputOption[] = AUDIO_FORMATS
    .filter(spec => spec.output)
    .map(spec => ({ id: spec.id, label: spec.label, group: 'audio' }));
  return [...videoOptions, ...audioOptions];
}

const DEFAULT_TARGETS: Record<FileCategory, Record<string, string[]>> = {
  image: {
    jpg: ['png', 'webp', 'pdf', 'avif'],
    png: ['jpg', 'webp', 'pdf', 'avif'],
    webp: ['png', 'jpg', 'pdf'],
    gif: ['webp', 'png', 'jpg'],
    bmp: ['png', 'jpg', 'webp'],
    tiff: ['png', 'jpg', 'pdf'],
    ico: ['png', 'webp'],
    psd: ['png', 'jpg'],
    default: ['png', 'jpg', 'webp', 'pdf'],
  },
  document: {
    docx: ['md', 'html', 'odt', 'epub'],
    odt: ['docx', 'md', 'html'],
    epub: ['docx', 'md', 'html'],
    md: ['docx', 'html', 'odt', 'pdf'],
    html: ['md', 'docx', 'txt'],
    txt: ['docx', 'md', 'html'],
    rtf: ['docx', 'md', 'html'],
    rst: ['docx', 'html', 'md'],
    tex: ['docx', 'md', 'html'],
    org: ['docx', 'md', 'html'],
    opml: ['md', 'docx', 'html'],
    csv: ['docx', 'html', 'odt'],
    tsv: ['docx', 'html', 'odt'],
    default: ['docx', 'md', 'html'],
  },
  audio: {
    mp3: ['wav', 'm4a', 'ogg', 'flac'],
    wav: ['mp3', 'm4a', 'flac', 'ogg'],
    flac: ['mp3', 'wav', 'm4a', 'ogg'],
    ogg: ['mp3', 'wav', 'm4a'],
    opus: ['mp3', 'wav', 'm4a'],
    m4a: ['mp3', 'wav', 'ogg'],
    aac: ['mp3', 'wav', 'm4a'],
    wma: ['mp3', 'wav', 'm4a'],
    aiff: ['mp3', 'wav', 'flac'],
    default: ['mp3', 'wav', 'm4a'],
  },
  video: {
    mp4: ['webm', 'mkv', 'mp3', 'mov'],
    webm: ['mp4', 'mkv', 'mp3', 'mov'],
    mkv: ['mp4', 'webm', 'mp3', 'mov'],
    mov: ['mp4', 'webm', 'mkv', 'mp3'],
    m4v: ['mp4', 'webm', 'mkv', 'mp3'],
    avi: ['mp4', 'webm', 'mkv', 'mp3'],
    default: ['mp4', 'webm', 'mp3'],
  },
};

export function getDefaultTarget(category: FileCategory, fromFormat: string): string {
  const options = getOutputOptions(category, fromFormat);
  const available = new Set(options.map(option => option.id));
  const preferred = DEFAULT_TARGETS[category][fromFormat] ?? DEFAULT_TARGETS[category].default ?? [];
  for (const candidate of preferred) {
    if (available.has(candidate)) return candidate;
  }
  return options[0]?.id ?? '';
}

export const PANDOC_READERS: Record<string, string> = {
  docx: 'docx',
  odt: 'odt',
  epub: 'epub',
  md: 'markdown',
  html: 'html',
  txt: 'markdown',
  rtf: 'rtf',
  rst: 'rst',
  tex: 'latex',
  org: 'org',
  opml: 'opml',
  csv: 'csv',
  tsv: 'tsv',
};

export const PANDOC_WRITERS: Record<string, string> = {
  docx: 'docx',
  odt: 'odt',
  epub: 'epub',
  md: 'markdown',
  html: 'html',
  txt: 'plain',
  rst: 'rst',
  tex: 'latex',
  org: 'org',
  opml: 'opml',
};

export const PANDOC_STANDALONE_EXCEPTIONS = new Set(['md', 'txt']);

export const MAGICK_FORMAT_ENUM: Record<string, string> = {
  jpg: 'Jpeg',
  png: 'Png',
  webp: 'WebP',
  avif: 'Avif',
  gif: 'Gif',
  bmp: 'Bmp',
  tiff: 'Tiff',
  ico: 'Ico',
  psd: 'Psd',
  pdf: 'Pdf',
};

export const MAGICK_READ_FORMATS: Record<string, string> = {
  jpg: 'JPEG',
  png: 'PNG',
  webp: 'WEBP',
  gif: 'GIF',
  bmp: 'BMP',
  tiff: 'TIFF',
  ico: 'ICO',
  psd: 'PSD',
};

export const FFMPEG_INPUT_NAME = 'input';
export const FFMPEG_OUTPUT_NAME = 'output';

export function ffmpegInputName(fromFormat: string): string {
  return `${FFMPEG_INPUT_NAME}.${fromFormat}`;
}

export function ffmpegOutputName(toFormat: string): string {
  return `${FFMPEG_OUTPUT_NAME}.${toFormat}`;
}

export function isVideoOutput(toFormat: string): boolean {
  return VIDEO_OUTPUTS.some(spec => spec.id === toFormat);
}

export function parseFfmpegDuration(logs: readonly string[]): number | null {
  const match = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(logs.join('\n'));
  if (!match) return null;
  const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

const AUDIO_CODEC_ARGS: Record<string, { codec: string; lossy?: boolean; extra?: string[] }> = {
  mp3: { codec: 'libmp3lame', lossy: true },
  wav: { codec: 'pcm_s16le' },
  flac: { codec: 'flac' },
  ogg: { codec: 'libvorbis', lossy: true },
  opus: { codec: 'libopus', lossy: true },
  m4a: { codec: 'aac', lossy: true, extra: ['-movflags', '+faststart'] },
  aac: { codec: 'aac', lossy: true },
};

export function buildFfmpegArgs(fromFormat: string, toFormat: string, quality: QualityPreset): string[] {
  const preset = QUALITY_PRESETS[quality];
  const inputName = ffmpegInputName(fromFormat);
  const outputName = ffmpegOutputName(toFormat);
  const kbps = `${preset.audioKbps}k`;
  // libvorbis lehnt sehr hohe Monobitraten beim Encoder-Setup ab.
  const vorbisKbps = `${Math.min(preset.audioKbps, 192)}k`;
  if (isVideoOutput(toFormat)) {
    if (toFormat === 'gif') {
      return [
        '-y', '-i', inputName,
        '-vf', 'fps=10,scale=480:-2:flags=lanczos',
        '-an', '-map_metadata', '-1',
        outputName,
      ];
    }
    const videoArgs = toFormat === 'webm'
      ? ['-c:v', 'libvpx', '-b:v', '0', '-crf', String(preset.webmCrf), '-deadline', 'realtime', '-cpu-used', '5', '-c:a', 'libvorbis', '-b:a', vorbisKbps]
      : ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', String(preset.videoCrf), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', kbps];
    const containerArgs = toFormat === 'mp4' || toFormat === 'mov' ? ['-movflags', '+faststart'] : [];
    return [
      '-y', '-i', inputName,
      '-map', '0:v:0', '-map', '0:a:0?',
      ...videoArgs,
      ...containerArgs,
      '-map_metadata', '-1',
      outputName,
    ];
  }
  const audio = AUDIO_CODEC_ARGS[toFormat];
  if (!audio) throw new Error(`Nicht unterstütztes Audioformat: ${toFormat}`);
  return [
    '-y', '-i', inputName,
    '-vn',
    '-c:a', audio.codec,
    ...(audio.lossy ? ['-b:a', audio.codec === 'libvorbis' ? vorbisKbps : kbps] : []),
    ...(audio.extra ?? []),
    '-map_metadata', '-1',
    outputName,
  ];
}

export function getOutputMime(category: FileCategory, format: string): string {
  if (category === 'video' && !isVideoOutput(format)) {
    return AUDIO_FORMATS.find(spec => spec.id === format)?.mime ?? 'application/octet-stream';
  }
  if (category === 'video') {
    return VIDEO_OUTPUTS.find(spec => spec.id === format)?.mime ?? 'application/octet-stream';
  }
  return CATEGORY_FORMATS[category].find(spec => spec.id === format && spec.output)?.mime ?? 'application/octet-stream';
}

export function getOutputExtension(category: FileCategory, format: string): string {
  if (category === 'video' && !isVideoOutput(format)) {
    return AUDIO_FORMATS.find(spec => spec.id === format)?.extensions[0] ?? format;
  }
  if (category === 'video') {
    return VIDEO_OUTPUTS.find(spec => spec.id === format)?.extensions[0] ?? format;
  }
  return CATEGORY_FORMATS[category].find(spec => spec.id === format && spec.output)?.extensions[0] ?? format;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) {
    const value = bytes / 1024;
    return `${value < 10 ? value.toFixed(1).replace('.', ',') : Math.round(value)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    const value = bytes / (1024 * 1024);
    return `${value < 10 ? value.toFixed(1).replace('.', ',') : Math.round(value)} MB`;
  }
  const value = bytes / (1024 * 1024 * 1024);
  return `${value.toFixed(1).replace('.', ',')} GB`;
}
