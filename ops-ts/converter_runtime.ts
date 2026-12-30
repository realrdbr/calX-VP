import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { gunzipSync } from "node:zlib";
import { atomicWriteFile, ensurePrivateDirectory, formatError, isMain, ROOT } from "./common.ts";

const STATE_DIR = join(ROOT, ".local-state", "converter");
const VERSIONS_DIR = join(STATE_DIR, "versions");
const STATE_FILE = join(STATE_DIR, "state.json");
const LOCK_FILE = join(STATE_DIR, "prepare.lock");
const REGISTRY_BASE = (process.env.CALLE_NPM_REGISTRY || "https://registry.npmjs.org").replace(/\/+$/, "");
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const LOCK_STALE_MS = 20 * 60 * 1000;
const MAX_TARBALL_BYTES = 160 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 320 * 1024 * 1024;
const MAX_JSON_CHARS = 30_000_000;
const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const RUNTIME_ID_PATTERN = /^[A-Za-z0-9._-]{3,160}$/;

const PACKAGE_NAMES = {
  magick: "@imagemagick/magick-wasm",
  pandoc: "pandoc-wasm",
  wasi: "@bjorn3/browser_wasi_shim",
  ffmpeg: "@ffmpeg/ffmpeg",
  ffmpegCore: "@ffmpeg/core",
} as const;

type PackageKey = keyof typeof PACKAGE_NAMES;

export interface PackageRelease {
  name: string;
  version: string;
  tarball: string;
  integrity: string;
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
}

export interface ConverterEngineAssets {
  name: string;
  version: string;
  entry: string;
  wasm: string;
}

export interface ConverterRuntimeState {
  schema: 1;
  runtimeId: string;
  previousRuntimeId: string | null;
  checkedAt: string;
  updatedAt: string;
  engines: {
    image: ConverterEngineAssets;
    document: ConverterEngineAssets & { wasiVersion: string };
    media: ConverterEngineAssets & {
      coreVersion: string;
      worker: string;
      core: string;
    };
  };
}

interface PreparedReleases {
  magick: PackageRelease;
  pandoc: PackageRelease;
  wasi: PackageRelease;
  ffmpeg: PackageRelease;
  ffmpegCore: PackageRelease;
}

interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: string;
}

const REQUIRED_ASSETS = [
  "magick/index.js",
  "magick/magick.wasm",
  "pandoc/core.js",
  "pandoc/pandoc.wasm",
  "pandoc/wasi/index.js",
  "pandoc/wasi/wasi.js",
  "pandoc/wasi/fd.js",
  "pandoc/wasi/fs_mem.js",
  "pandoc/wasi/fs_opfs.js",
  "pandoc/wasi/wasi_defs.js",
  "pandoc/wasi/debug.js",
  "pandoc/wasi/strace.js",
  "ffmpeg/index.js",
  "ffmpeg/classes.js",
  "ffmpeg/const.js",
  "ffmpeg/errors.js",
  "ffmpeg/types.js",
  "ffmpeg/utils.js",
  "ffmpeg/worker.js",
  "ffmpeg/core/ffmpeg-core.js",
  "ffmpeg/core/ffmpeg-core.wasm",
];

const WASI_FILES = ["index.js", "wasi.js", "fd.js", "fs_mem.js", "fs_opfs.js", "wasi_defs.js", "debug.js", "strace.js"];
const FFMPEG_WRAPPER_FILES = ["index.js", "classes.js", "const.js", "errors.js", "types.js", "utils.js", "worker.js"];

let stopping = false;

function log(message: string): void {
  console.log(`[Konverter] ${message}`);
}

function warn(message: string): void {
  console.warn(`[Konverter] ${message}`);
}

function packageUrl(name: string): string {
  return `${REGISTRY_BASE}/${name.replace("/", "%2F")}`;
}

function stringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string") result[key] = entry;
  }
  return result;
}

export function parseSemver(value: string): ParsedVersion | null {
  const match = SEMVER_PATTERN.exec(value.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? "",
  };
}

export function compareSemver(a: string, b: string): number {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return 0;
  for (const key of ["major", "minor", "patch"] as const) {
    if (left[key] !== right[key]) return left[key] - right[key];
  }
  if (left.prerelease === right.prerelease) return 0;
  if (!left.prerelease) return 1;
  if (!right.prerelease) return -1;
  const leftParts = left.prerelease.split(".");
  const rightParts = right.prerelease.split(".");
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const l = leftParts[index];
    const r = rightParts[index];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    if (l === r) continue;
    const lNumeric = /^\d+$/.test(l);
    const rNumeric = /^\d+$/.test(r);
    if (lNumeric && rNumeric) return Number(l) - Number(r);
    if (lNumeric !== rNumeric) return lNumeric ? -1 : 1;
    return l < r ? -1 : 1;
  }
  return 0;
}

function partialVersion(raw: string): { major: number; minor: number; patch: number } | null {
  const parts = raw.replace(/^v/, "").split(".");
  if (!parts.length || parts.length > 3) return null;
  const values: number[] = [];
  for (let index = 0; index < 3; index += 1) {
    const part = parts[index];
    if (part === undefined || part === "x" || part === "*") {
      values.push(0);
    } else if (/^\d+$/.test(part)) {
      values.push(Number(part));
    } else {
      return null;
    }
  }
  return {
    major: values[0]!,
    minor: values[1]!,
    patch: values[2]!,
    wildcardMinor: parts[1] === undefined || parts[1] === "x" || parts[1] === "*",
    wildcardPatch: parts[2] === undefined || parts[2] === "x" || parts[2] === "*",
  } as { major: number; minor: number; patch: number };
}

function wildcardInfo(raw: string): { minor: boolean; patch: boolean } {
  const parts = raw.replace(/^v/, "").split(".");
  return {
    minor: parts.length < 2 || parts[1] === "x" || parts[1] === "*",
    patch: parts.length < 3 || parts[2] === "x" || parts[2] === "*",
  };
}

function comparatorMatches(version: ParsedVersion, token: string): boolean {
  if (!token || token === "*" || token === "x" || token === "X") return true;
  const match = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(token);
  if (!match) return false;
  const operator = match[1] ?? "=";
  const raw = match[2]!;
  const base = partialVersion(raw);
  if (!base) return false;
  const wild = wildcardInfo(raw);
  const current = `${version.major}.${version.minor}.${version.patch}`;
  const baseString = `${base.major}.${base.minor}.${base.patch}`;
  if (operator === "=") {
    if (wild.minor) return version.major === base.major;
    if (wild.patch) return version.major === base.major && version.minor === base.minor;
    return current === baseString;
  }
  if (operator === ">=") return wild.minor ? version.major >= base.major : compareSemver(current, baseString) >= 0;
  if (operator === ">") return wild.minor ? version.major > base.major : compareSemver(current, baseString) > 0;
  if (operator === "<=") return wild.minor ? version.major <= base.major : compareSemver(current, baseString) <= 0;
  if (operator === "<") return compareSemver(current, baseString) < 0;
  if (operator === "~") {
    const upper = `${base.major}.${base.minor + 1}.0`;
    return compareSemver(current, baseString) >= 0 && compareSemver(current, upper) < 0;
  }
  // Caret range: compatible changes within the left-most non-zero component.
  const upper = base.major > 0
    ? `${base.major + 1}.0.0`
    : base.minor > 0
      ? `0.${base.minor + 1}.0`
      : `0.0.${base.patch + 1}`;
  return compareSemver(current, baseString) >= 0 && compareSemver(current, upper) < 0;
}

export function satisfiesRange(version: string, range: string): boolean {
  const parsed = parseSemver(version);
  if (!parsed) return false;
  const rawRange = range.trim() || "*";
  if (parsed.prerelease && !rawRange.includes("-")) return false;
  const branches = rawRange.split("||").map(branch => branch.trim()).filter(Boolean);
  if (!branches.length) return false;
  return branches.some(branch => {
    const tokens = branch.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
    if (tokens.includes("-")) return false;
    return tokens.every(token => comparatorMatches(parsed, token));
  });
}

export function pickHighestSatisfying(versions: string[], range: string): string | null {
  const matching = versions
    .filter(version => parseSemver(version) && satisfiesRange(version, range))
    .sort(compareSemver);
  return matching.length ? matching[matching.length - 1]! : null;
}

export function parseIntegrity(value: string): { algorithm: "sha512" | "sha384" | "sha1"; digest: Buffer } | null {
  const tokens = value.trim().split(/\s+/).filter(Boolean).map(token => {
    const separator = token.indexOf("-");
    if (separator <= 0) return null;
    return { algorithm: token.slice(0, separator).toLowerCase(), digest: token.slice(separator + 1) };
  }).filter((token): token is { algorithm: string; digest: string } => Boolean(token));
  for (const algorithm of ["sha512", "sha384", "sha1"] as const) {
    const token = tokens.find(entry => entry.algorithm === algorithm);
    if (!token || !/^[A-Za-z0-9+/]+={0,2}$/.test(token.digest)) continue;
    const digest = Buffer.from(token.digest, "base64");
    if (!digest.length) continue;
    return { algorithm, digest };
  }
  return null;
}

export function verifyIntegrity(data: Buffer, integrity: string): boolean {
  const parsed = parseIntegrity(integrity);
  if (!parsed) return false;
  const actual = createHash(parsed.algorithm).update(data).digest();
  return actual.length === parsed.digest.length && timingSafeEqual(actual, parsed.digest);
}

function readCString(buffer: Buffer, offset: number, length: number): string {
  const slice = buffer.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end >= 0 ? end : slice.length).toString("utf8");
}

function safeRelativePath(path: string): string {
  if (!path || path.includes("\\") || path.includes("\0") || path.startsWith("/")) {
    throw new Error(`Unsicherer Zielpfad: ${path}`);
  }
  const segments = path.split("/");
  if (segments.some(segment => !segment || segment === "." || segment === "..")) {
    throw new Error(`Unsicherer Zielpfad: ${path}`);
  }
  return path;
}

/**
 * Extract only explicitly requested regular files from an npm tarball.
 * Returns a map of destination path -> file bytes. Archive paths are never
 * used as destination paths, so a crafted tarball cannot escape the runtime.
 */
export function extractPackageFiles(
  tarball: Buffer,
  wanted: Record<string, string>,
  licenseDestination?: string,
): Map<string, Buffer> {
  const extractions = new Map<string, Buffer>();
  let offset = 0;
  let licenseFound = false;
  while (offset + 512 <= tarball.length) {
    const header = tarball.subarray(offset, offset + 512);
    const name = readCString(header, 0, 100);
    const sizeField = readCString(header, 124, 12).trim();
    const type = String.fromCharCode(header[156] || 48);
    if (!name && !sizeField) break;
    if (!/^[0-7]*$/.test(sizeField)) throw new Error("Tarball enthält eine ungültige Dateigröße.");
    const size = sizeField ? Number.parseInt(sizeField, 8) : 0;
    if (!Number.isFinite(size) || size < 0) throw new Error("Tarball enthält eine ungültige Dateigröße.");
    offset += 512;
    if (offset + size > tarball.length) throw new Error("Tarball ist unvollständig.");
    const data = tarball.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;
    if (type !== "0" && type !== "\0" && type !== "") continue;
    let memberName = name;
    if (header.subarray(257, 263).toString("ascii") === "ustar\0") {
      const prefix = readCString(header, 345, 155);
      if (prefix) memberName = `${prefix}/${name}`;
    }
    memberName = memberName.replace(/^\.\//, "");
    if (memberName === "package" || memberName === "package/") continue;
    if (!memberName.startsWith("package/")) continue;
    const relative = memberName.slice("package/".length);
    if (Object.prototype.hasOwnProperty.call(wanted, relative)) {
      const destination = safeRelativePath(wanted[relative]!);
      if (!extractions.has(destination)) extractions.set(destination, Buffer.from(data));
    } else if (licenseDestination && !licenseFound && /^LICENSE(?:\.[A-Za-z0-9]+)?$/i.test(relative)) {
      extractions.set(safeRelativePath(licenseDestination), Buffer.from(data));
      licenseFound = true;
    }
  }
  return extractions;
}

export function rewritePandocCore(source: string): string {
  return source.replace(/from\s*(["'])@bjorn3\/browser_wasi_shim\1/g, 'from "./wasi/index.js"');
}

function findBareImport(source: string): string | null {
  // Only inspect real module statements at the start of a line (or dynamic
  // imports) so CLI option strings such as "--from" are never mistaken for
  // module imports.
  const patterns = [
    /^\s*import\s+(?:[\s\S]*?\bfrom\s+)?["']([^"'\n]+)["']/gm,
    /^\s*export\s+[\s\S]*?\bfrom\s+["']([^"'\n]+)["']/gm,
    /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1] ?? "";
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) return specifier;
    }
  }
  return null;
}

async function fetchJson<T>(url: string, timeoutMs: number): Promise<T> {
  const response = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "calle-converter-runtime" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`${url} antwortet mit HTTP ${response.status}.`);
  const text = await response.text();
  if (text.length > MAX_JSON_CHARS) throw new Error("Registry-Antwort ist unerwartet groß.");
  return JSON.parse(text) as T;
}

function parseRelease(name: string, document: unknown): PackageRelease {
  if (!document || typeof document !== "object") throw new Error(`Ungültige Registry-Antwort für ${name}.`);
  const entry = document as Record<string, unknown>;
  const version = typeof entry.version === "string" ? entry.version.trim() : "";
  if (!parseSemver(version)) throw new Error(`Unerwartete Version für ${name}: ${version || "leer"}.`);
  const dist = entry.dist && typeof entry.dist === "object" ? entry.dist as Record<string, unknown> : {};
  const tarball = typeof dist.tarball === "string" ? dist.tarball.trim() : "";
  const integrity = typeof dist.integrity === "string" ? dist.integrity.trim() : "";
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(tarball);
  } catch {
    throw new Error(`Ungültige Tarball-URL für ${name}.`);
  }
  if (parsedUrl.protocol !== "https:") throw new Error(`Tarball für ${name} muss über HTTPS geladen werden.`);
  if (!parseIntegrity(integrity)) throw new Error(`Keine unterstützte Integritätsangabe für ${name}.`);
  return {
    name,
    version,
    tarball: parsedUrl.toString(),
    integrity,
    dependencies: stringRecord(entry.dependencies),
    peerDependencies: stringRecord(entry.peerDependencies),
  };
}

async function fetchLatestRelease(name: string): Promise<PackageRelease> {
  return parseRelease(name, await fetchJson<unknown>(`${packageUrl(name)}/latest`, 25_000));
}

async function fetchPackument(name: string): Promise<Record<string, unknown>> {
  const document = await fetchJson<unknown>(packageUrl(name), 30_000);
  if (!document || typeof document !== "object") throw new Error(`Ungültiges Registry-Dokument für ${name}.`);
  return document as Record<string, unknown>;
}

async function releaseFromPackument(name: string, version: string): Promise<PackageRelease> {
  const packument = await fetchPackument(name);
  const rawVersions = packument.versions && typeof packument.versions === "object"
    ? packument.versions as Record<string, unknown>
    : {};
  if (!rawVersions[version]) throw new Error(`Version ${version} von ${name} wurde nicht gefunden.`);
  return parseRelease(name, rawVersions[version]);
}

async function resolveRangeRelease(name: string, range: string, latest: PackageRelease | null = null): Promise<PackageRelease> {
  const wantedRange = range.trim() || "*";
  if (latest && satisfiesRange(latest.version, wantedRange)) return latest;
  const current = latest ?? await fetchLatestRelease(name);
  if (satisfiesRange(current.version, wantedRange)) return current;
  const packument = await fetchPackument(name);
  const versions = packument.versions && typeof packument.versions === "object"
    ? Object.keys(packument.versions as Record<string, unknown>)
    : [];
  const best = pickHighestSatisfying(versions, wantedRange);
  if (!best) throw new Error(`Keine Version von ${name} erfüllt ${wantedRange}.`);
  return releaseFromPackument(name, best);
}

async function resolveReleases(): Promise<PreparedReleases> {
  const [magick, pandoc, ffmpeg] = await Promise.all([
    fetchLatestRelease(PACKAGE_NAMES.magick),
    fetchLatestRelease(PACKAGE_NAMES.pandoc),
    fetchLatestRelease(PACKAGE_NAMES.ffmpeg),
  ]);
  let ffmpegCoreRange = ffmpeg.peerDependencies[PACKAGE_NAMES.ffmpegCore];
  if (!ffmpegCoreRange) {
    const full = await releaseFromPackument(ffmpeg.name, ffmpeg.version);
    ffmpegCoreRange = full.peerDependencies[PACKAGE_NAMES.ffmpegCore];
  }
  if (!ffmpegCoreRange) throw new Error("FFmpeg-Wrapper gibt keine kompatible Core-Version an.");
  let wasiRange = pandoc.dependencies[PACKAGE_NAMES.wasi];
  if (!wasiRange) {
    const full = await releaseFromPackument(pandoc.name, pandoc.version);
    wasiRange = full.dependencies[PACKAGE_NAMES.wasi];
  }
  const [ffmpegCore, wasi] = await Promise.all([
    resolveRangeRelease(PACKAGE_NAMES.ffmpegCore, ffmpegCoreRange),
    resolveRangeRelease(PACKAGE_NAMES.wasi, wasiRange || "*"),
  ]);
  return { magick, pandoc, wasi, ffmpeg, ffmpegCore };
}

async function downloadTarball(release: PackageRelease): Promise<Buffer> {
  const response = await fetch(release.tarball, {
    headers: { "User-Agent": "calle-converter-runtime" },
    signal: AbortSignal.timeout(120_000),
    redirect: "follow",
  });
  if (!response.ok) throw new Error(`Download von ${release.name}@${release.version} antwortet mit HTTP ${response.status}.`);
  const finalUrl = new URL(response.url || release.tarball);
  if (finalUrl.protocol !== "https:") throw new Error(`Download von ${release.name} wurde über HTTP umgeleitet.`);
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (declaredLength > MAX_TARBALL_BYTES) throw new Error(`Paket ${release.name} ist unerwartet groß.`);
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > MAX_TARBALL_BYTES) throw new Error(`Paket ${release.name} ist unerwartet groß.`);
  if (!verifyIntegrity(data, release.integrity)) {
    throw new Error(`Integritätsprüfung für ${release.name}@${release.version} fehlgeschlagen.`);
  }
  try {
    return gunzipSync(data, { maxOutputLength: MAX_ARCHIVE_BYTES });
  } catch {
    throw new Error(`Paket ${release.name}@${release.version} konnte nicht entpackt werden.`);
  }
}

async function fetchPackageFiles(
  release: PackageRelease,
  wanted: Record<string, string>,
  licenseDestination: string,
): Promise<Map<string, Buffer>> {
  log(`Lade ${release.name}@${release.version} …`);
  const tarball = await downloadTarball(release);
  const files = extractPackageFiles(tarball, wanted, licenseDestination);
  for (const destination of Object.values(wanted)) {
    if (!files.has(destination)) {
      throw new Error(`${release.name}@${release.version} enthält ${destination} nicht.`);
    }
  }
  return files;
}

async function buildRuntimeFiles(releases: PreparedReleases): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  const add = (source: Map<string, Buffer>) => {
    for (const [path, data] of source) files.set(path, data);
  };
  add(await fetchPackageFiles(releases.magick, {
    "dist/index.js": "magick/index.js",
    "dist/x86/magick.wasm": "magick/magick.wasm",
  }, "licenses/imagemagick.txt"));
  add(await fetchPackageFiles(releases.pandoc, {
    "src/core.js": "pandoc/core.js",
    "src/pandoc.wasm": "pandoc/pandoc.wasm",
  }, "licenses/pandoc.txt"));
  add(await fetchPackageFiles(releases.wasi, Object.fromEntries(
    WASI_FILES.map(file => [`dist/${file}`, `pandoc/wasi/${file}`]),
  ), "licenses/browser_wasi_shim.txt"));
  add(await fetchPackageFiles(releases.ffmpeg, Object.fromEntries(
    FFMPEG_WRAPPER_FILES.map(file => [`dist/esm/${file}`, `ffmpeg/${file}`]),
  ), "licenses/ffmpeg-wrapper.txt"));
  add(await fetchPackageFiles(releases.ffmpegCore, {
    "dist/esm/ffmpeg-core.js": "ffmpeg/core/ffmpeg-core.js",
    "dist/esm/ffmpeg-core.wasm": "ffmpeg/core/ffmpeg-core.wasm",
  }, "licenses/ffmpeg-core.txt"));

  const pandocCore = files.get("pandoc/core.js");
  if (!pandocCore) throw new Error("Pandoc-Core-Datei fehlt.");
  files.set("pandoc/core.js", Buffer.from(rewritePandocCore(pandocCore.toString("utf8")), "utf8"));
  return files;
}

async function pathIsUsableDirectory(path: string): Promise<boolean> {
  try {
    const info = await lstat(path);
    return info.isDirectory() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

async function assertRegularFile(path: string, minimumBytes: number | null, maximumBytes: number | null = null): Promise<Buffer> {
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`Erwartete Datei fehlt: ${path}`);
  if (minimumBytes !== null && info.size < minimumBytes) throw new Error(`Datei ist zu klein: ${path}`);
  if (maximumBytes !== null && info.size > maximumBytes) throw new Error(`Datei ist unerwartet groß: ${path}`);
  return readFile(path);
}

async function validateRuntimeDir(dir: string): Promise<void> {
  if (!(await pathIsUsableDirectory(dir))) throw new Error("Runtime-Verzeichnis ist ungültig.");
  for (const asset of REQUIRED_ASSETS) {
    const isWasm = asset.endsWith(".wasm");
    const minimum = asset === "magick/magick.wasm" ? 5_000_000
      : asset === "pandoc/pandoc.wasm" ? 20_000_000
        : asset === "ffmpeg/core/ffmpeg-core.wasm" ? 10_000_000
          : isWasm ? 1_000
            : 80;
    const data = await assertRegularFile(join(dir, ...asset.split("/")), minimum);
    const text = asset.endsWith(".js") ? data.toString("utf8") : "";
    if (asset === "magick/index.js" && (!text.includes("initializeImageMagick") || !text.includes("MagickImage"))) {
      throw new Error("ImageMagick-Modul hat eine unerwartete Struktur.");
    }
    if (asset === "pandoc/core.js") {
      if (!text.includes("createPandocInstance") || !text.includes("./wasi/index.js")) {
        throw new Error("Pandoc-Modul hat eine unerwartete Struktur.");
      }
      const bare = findBareImport(text);
      if (bare) throw new Error(`Pandoc-Modul benötigt nicht unterstützten Import: ${bare}`);
    }
    if (asset.startsWith("pandoc/wasi/") && asset.endsWith(".js")) {
      if (asset === "pandoc/wasi/index.js" && (!text.includes("WASI") || !text.includes("./wasi.js"))) {
        throw new Error("WASI-Shim hat eine unerwartete Struktur.");
      }
      const bare = findBareImport(text);
      if (bare) throw new Error(`WASI-Shim benötigt nicht unterstützten Import: ${bare}`);
    }
    if (asset.startsWith("ffmpeg/") && asset.endsWith(".js") && !asset.startsWith("ffmpeg/core/")) {
      const bare = findBareImport(text);
      if (bare) throw new Error(`FFmpeg-Wrapper benötigt nicht unterstützten Import: ${bare}`);
    }
    if (asset === "ffmpeg/index.js" && !text.includes("./classes.js")) {
      throw new Error("FFmpeg-Wrapper hat eine unerwartete Struktur.");
    }
    if (asset === "ffmpeg/classes.js" && (!text.includes("class FFmpeg") || !text.includes("classWorkerURL"))) {
      throw new Error("FFmpeg-Wrapper unterstützt die lokale Worker-Konfiguration nicht.");
    }
    if (asset === "ffmpeg/worker.js" && !text.includes("createFFmpegCore")) {
      throw new Error("FFmpeg-Worker hat eine unerwartete Struktur.");
    }
    if (asset === "ffmpeg/core/ffmpeg-core.js" && !text.includes("createFFmpegCore")) {
      throw new Error("FFmpeg-Core hat eine unerwartete Struktur.");
    }
  }
}

function sanitizeVersion(version: string): string {
  return version.replace(/[^0-9A-Za-z.-]/g, "-");
}

export function buildRuntimeId(releases: PreparedReleases): string {
  const id = [
    `m${sanitizeVersion(releases.magick.version)}`,
    `p${sanitizeVersion(releases.pandoc.version)}`,
    `w${sanitizeVersion(releases.wasi.version)}`,
    `f${sanitizeVersion(releases.ffmpeg.version)}`,
    `c${sanitizeVersion(releases.ffmpegCore.version)}`,
  ].join("_");
  if (!RUNTIME_ID_PATTERN.test(id)) throw new Error("Ungültige Runtime-ID.");
  return id;
}

function buildEngines(releases: PreparedReleases): ConverterRuntimeState["engines"] {
  return {
    image: {
      name: "ImageMagick",
      version: releases.magick.version,
      entry: "magick/index.js",
      wasm: "magick/magick.wasm",
    },
    document: {
      name: "Pandoc",
      version: releases.pandoc.version,
      wasiVersion: releases.wasi.version,
      entry: "pandoc/core.js",
      wasm: "pandoc/pandoc.wasm",
    },
    media: {
      name: "FFmpeg",
      version: releases.ffmpeg.version,
      coreVersion: releases.ffmpegCore.version,
      entry: "ffmpeg/index.js",
      worker: "ffmpeg/worker.js",
      core: "ffmpeg/core/ffmpeg-core.js",
      wasm: "ffmpeg/core/ffmpeg-core.wasm",
    },
  };
}

async function installRuntime(runtimeId: string, files: Map<string, Buffer>): Promise<void> {
  await ensurePrivateDirectory(VERSIONS_DIR);
  const finalDir = resolve(VERSIONS_DIR, runtimeId);
  if (!finalDir.startsWith(`${resolve(VERSIONS_DIR)}${sep}`)) throw new Error("Ungültiges Runtime-Ziel.");
  try {
    await validateRuntimeDir(finalDir);
    return;
  } catch {
    await rm(finalDir, { recursive: true, force: true }).catch(() => undefined);
  }
  const staging = await mkdtemp(join(VERSIONS_DIR, ".staging-"));
  await chmod(staging, 0o700);
  try {
    const entries = [...files.entries()].sort(([a], [b]) => a.localeCompare(b));
    for (const [relative, data] of entries) {
      const destination = resolve(staging, ...safeRelativePath(relative).split("/"));
      if (!destination.startsWith(`${resolve(staging)}${sep}`)) throw new Error("Unsicherer Zielpfad.");
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      await writeFile(destination, data, { mode: 0o600 });
    }
    await validateRuntimeDir(staging);
    try {
      await rename(staging, finalDir);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if ((code === "EEXIST" || code === "ENOTEMPTY") && await validateRuntimeDir(finalDir).then(() => true, () => false)) {
        await rm(staging, { recursive: true, force: true }).catch(() => undefined);
        return;
      }
      throw error;
    }
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

function validEngine(value: unknown, keys: string[]): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return keys.every(key => typeof record[key] === "string" && String(record[key]).length > 0);
}

function parseRuntimeState(value: unknown): ConverterRuntimeState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.schema !== 1) return null;
  if (typeof record.runtimeId !== "string" || !RUNTIME_ID_PATTERN.test(record.runtimeId)) return null;
  if (record.previousRuntimeId !== null && (typeof record.previousRuntimeId !== "string" || !RUNTIME_ID_PATTERN.test(record.previousRuntimeId))) return null;
  if (typeof record.checkedAt !== "string" || Number.isNaN(Date.parse(record.checkedAt))) return null;
  if (typeof record.updatedAt !== "string" || Number.isNaN(Date.parse(record.updatedAt))) return null;
  const engines = record.engines && typeof record.engines === "object" && !Array.isArray(record.engines)
    ? record.engines as Record<string, unknown>
    : null;
  if (!engines) return null;
  if (!validEngine(engines.image, ["name", "version", "entry", "wasm"])) return null;
  if (!validEngine(engines.document, ["name", "version", "wasiVersion", "entry", "wasm"])) return null;
  if (!validEngine(engines.media, ["name", "version", "coreVersion", "entry", "worker", "core", "wasm"])) return null;
  return {
    schema: 1,
    runtimeId: record.runtimeId,
    previousRuntimeId: record.previousRuntimeId as string | null,
    checkedAt: record.checkedAt,
    updatedAt: record.updatedAt,
    engines: {
      image: engines.image as unknown as ConverterRuntimeState["engines"]["image"],
      document: engines.document as unknown as ConverterRuntimeState["engines"]["document"],
      media: engines.media as unknown as ConverterRuntimeState["engines"]["media"],
    },
  };
}

async function readState(): Promise<ConverterRuntimeState | null> {
  try {
    return parseRuntimeState(JSON.parse(await readFile(STATE_FILE, "utf8")));
  } catch {
    return null;
  }
}

async function writeState(state: ConverterRuntimeState): Promise<void> {
  await ensurePrivateDirectory(STATE_DIR);
  await atomicWriteFile(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, 0o600);
}

async function runtimeIsUsable(state: ConverterRuntimeState): Promise<boolean> {
  if (!RUNTIME_ID_PATTERN.test(state.runtimeId)) return false;
  return validateRuntimeDir(resolve(VERSIONS_DIR, state.runtimeId)).then(() => true, () => false);
}

async function pruneVersions(state: ConverterRuntimeState): Promise<void> {
  const keep = new Set([state.runtimeId, ...(state.previousRuntimeId ? [state.previousRuntimeId] : [])]);
  const entries = await readdir(VERSIONS_DIR, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const fullPath = join(VERSIONS_DIR, entry.name);
    if (entry.name.startsWith(".staging-")) {
      const info = await lstat(fullPath).catch(() => null);
      if (info && info.isDirectory() && !info.isSymbolicLink() && Date.now() - info.mtimeMs > 60 * 60 * 1000) {
        await rm(fullPath, { recursive: true, force: true }).catch(() => undefined);
      }
      continue;
    }
    if (entry.isDirectory() && !keep.has(entry.name)) {
      await rm(fullPath, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

interface ResolveResult {
  state: ConverterRuntimeState;
  updated: boolean;
  refreshed: boolean;
  warning?: string;
}

async function resolveRuntime(options: { force?: boolean } = {}): Promise<ResolveResult> {
  await ensurePrivateDirectory(STATE_DIR);
  await ensurePrivateDirectory(VERSIONS_DIR);
  const existing = await readState();
  const usableExisting = existing ? await runtimeIsUsable(existing) : false;
  const fresh = Boolean(usableExisting && existing?.checkedAt && Date.now() - Date.parse(existing.checkedAt) < WEEK_MS);
  if (existing && usableExisting && fresh && !options.force) {
    return { state: existing, updated: false, refreshed: false };
  }

  let failure: unknown;
  try {
    log("Prüfe neueste Engine-Versionen …");
    const releases = await resolveReleases();
    const runtimeId = buildRuntimeId(releases);
    const nowIso = new Date().toISOString();
    const engines = buildEngines(releases);

    if (existing && existing.runtimeId === runtimeId && usableExisting) {
      const next: ConverterRuntimeState = { ...existing, checkedAt: nowIso, engines };
      await writeState(next);
      if (options.force) log("Engines sind bereits aktuell.");
      return { state: next, updated: false, refreshed: true };
    }

    const finalDir = resolve(VERSIONS_DIR, runtimeId);
    const installed = await validateRuntimeDir(finalDir).then(() => true, () => false);
    if (!installed) {
      log(`Lade ImageMagick ${releases.magick.version}, Pandoc ${releases.pandoc.version}, FFmpeg ${releases.ffmpeg.version} (Core ${releases.ffmpegCore.version}) …`);
      const files = await buildRuntimeFiles(releases);
      await installRuntime(runtimeId, files);
    }

    const changed = Boolean(existing && existing.runtimeId !== runtimeId);
    const next: ConverterRuntimeState = {
      schema: 1,
      runtimeId,
      previousRuntimeId: changed ? existing!.runtimeId : existing?.previousRuntimeId ?? null,
      checkedAt: nowIso,
      updatedAt: changed ? nowIso : existing?.updatedAt ?? nowIso,
      engines,
    };
    await writeState(next);
    await pruneVersions(next).catch(error => warn(`Alte Versionen konnten nicht aufgeräumt werden: ${formatError(error)}`));
    if (changed || !existing) {
      log(`Aktiv: ImageMagick ${engines.image.version}, Pandoc ${engines.document.version}, FFmpeg ${engines.media.version} (Core ${engines.media.coreVersion}).`);
    } else {
      log("Engines sind aktuell.");
    }
    return { state: next, updated: changed, refreshed: true };
  } catch (error) {
    failure = error;
  }

  if (existing && usableExisting) {
    return {
      state: existing,
      updated: false,
      refreshed: false,
      warning: `Update-Prüfung fehlgeschlagen, bleibe bei der vorhandenen Version: ${formatError(failure)}`,
    };
  }
  throw new Error(`Konverter-Engines konnten nicht geladen werden: ${formatError(failure)}`);
}

class LockBusyError extends Error {
  constructor() {
    super("Eine andere Instanz bereitet die Konverter-Engines bereits vor.");
    this.name = "LockBusyError";
  }
}

async function withLock<T>(run: () => Promise<T>): Promise<T> {
  await ensurePrivateDirectory(STATE_DIR);
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  for (let attempt = 0; attempt < 2 && !handle; attempt += 1) {
    try {
      handle = await open(LOCK_FILE, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let stale = false;
      try {
        const info = await lstat(LOCK_FILE);
        stale = Date.now() - info.mtimeMs > LOCK_STALE_MS;
      } catch {
        stale = false;
      }
      if (stale) {
        await unlink(LOCK_FILE).catch(() => undefined);
        continue;
      }
      throw new LockBusyError();
    }
  }
  if (!handle) throw new LockBusyError();
  try {
    await handle.writeFile(`${process.pid} ${new Date().toISOString()} ${randomBytes(4).toString("hex")}\n`);
    return await run();
  } finally {
    await handle.close().catch(() => undefined);
    await unlink(LOCK_FILE).catch(() => undefined);
  }
}

export async function prepareRuntime(options: { force?: boolean; allowFailure?: boolean } = {}): Promise<{ state: ConverterRuntimeState; updated: boolean } | null> {
  try {
    const result = await withLock(() => resolveRuntime({ force: options.force }));
    if (result.warning) warn(result.warning);
    return { state: result.state, updated: result.updated };
  } catch (error) {
    if (options.allowFailure) {
      warn(formatError(error));
      return null;
    }
    throw error;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolvePromise => {
    const finish = () => {
      clearTimeout(timer);
      process.off("SIGTERM", finish);
      process.off("SIGINT", finish);
      resolvePromise();
    };
    const timer = setTimeout(finish, ms);
    process.on("SIGTERM", finish);
    process.on("SIGINT", finish);
  });
}

export async function loop(): Promise<void> {
  process.once("SIGTERM", () => { stopping = true; });
  process.once("SIGINT", () => { stopping = true; });
  log("Wöchentliche Update-Prüfung ist aktiv.");
  while (!stopping) {
    await sleep(CHECK_INTERVAL_MS);
    if (stopping) break;
    try {
      const result = await withLock(() => resolveRuntime());
      if (result.updated) log(`Neue Engine-Version wird übernommen: ${result.state.runtimeId}.`);
    } catch (error) {
      warn(`Update-Prüfung fehlgeschlagen: ${formatError(error)}`);
    }
  }
}

function parseArgs(args: string[]): { action: "prepare" | "loop"; force: boolean } {
  let action: "prepare" | "loop" = "prepare";
  let force = false;
  for (const arg of args) {
    if (arg === "--prepare") action = "prepare";
    else if (arg === "--loop") action = "loop";
    else if (arg === "--force") force = true;
    else if (arg === "-h" || arg === "--help") {
      console.log("Usage: converter_runtime.ts [--prepare|--loop] [--force]");
      process.exit(0);
    } else {
      throw new Error(`Unbekannte Option: ${arg}`);
    }
  }
  return { action, force };
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { action, force } = parseArgs(args);
  if (action === "loop") {
    await loop();
    return;
  }
  const result = await prepareRuntime({ force });
  if (result) {
    const { engines } = result.state;
    log(`Bereit: ImageMagick ${engines.image.version}, Pandoc ${engines.document.version}, FFmpeg ${engines.media.version} (Core ${engines.media.coreVersion}).`);
  }
}

if (isMain(import.meta.url)) {
  main().catch(error => {
    console.error(`[Konverter] ${formatError(error)}`);
    process.exitCode = 1;
  });
}
