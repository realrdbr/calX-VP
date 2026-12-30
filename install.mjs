#!/usr/bin/env node
// CALLE installieren und optional starten.
// Braucht nur Node.js (22.16+), npm, tar, Docker mit Compose und Bash mit
// Auf Windows laeuft der Start ueber WSL oder ein kompatibles Bash.

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline/promises';

const REPO_URL = 'https://github.com/realrdbr/calle';
const BRANCH_CANDIDATES = ['rebranding', 'main', 'master'];
const MIN_NODE = [22, 16, 0];
const IS_WINDOWS = process.platform === 'win32';
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const MAX_ARCHIVE_BYTES = 500 * 1024 * 1024;

let debug = process.env.CALLE_INSTALL_DEBUG === '1';

function log(message) {
  console.log(`[calle] ${message}`);
}

function warn(message) {
  console.warn(`[calle] HINWEIS: ${message}`);
}

function fail(message) {
  const error = new Error(message);
  error.expected = true;
  throw error;
}

function usage() {
  console.log(`CALLE herunterladen, installieren und starten

Nutzung:
  node install.mjs [--dir ORDNER]

Optionen:
  --dir ORDNER   Zielordner (Standard: vorhandene CALLE-Installation,
                 sonst ~/calle)
  -h, --help     Diese Hilfe anzeigen

Ablauf:
  1. Laedt die Quelldateien von ${REPO_URL} herunter.
  2. Installiert alle npm-Abhaengigkeiten.
  3. Erstellt bei Bedarf eine .env mit zufaelligen Geheimnissen.
  4. Fragt, ob CALLE starten darf, und fuehrt start-all aus.

Voraussetzungen:
  - Node.js 22.16 oder neuer, npm
  - tar (bei Windows enthalten), Docker mit Compose, laufender Docker-Dienst
  - Bash (Linux/macOS); Windows: WSL oder ein kompatibles Bash (Git Bash)
  - Vorhandene Installationen und .env-Dateien werden nicht ueberschrieben.
`);
}

function parseArgs(argv) {
  const result = { help: false, dir: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '-h' || arg === '--help') {
      result.help = true;
    } else if (arg === '--dir') {
      const value = argv[index + 1];
      if (!value || value.startsWith('-')) fail('--dir braucht einen Ordnerpfad.');
      result.dir = value;
      index += 1;
    } else if (arg.startsWith('--dir=')) {
      const value = arg.slice('--dir='.length);
      if (!value) fail('--dir braucht einen Ordnerpfad.');
      result.dir = value;
    } else {
      fail(`Unbekannte Option: ${arg}\nNutze "node install.mjs --help" fuer die Hilfe.`);
    }
  }
  return result;
}

function compareVersions(actual, required) {
  const left = actual.split('.').map((part) => Number.parseInt(part, 10));
  const right = required.split('.').map((part) => Number.parseInt(part, 10));
  for (let index = 0; index < 3; index += 1) {
    const a = Number.isFinite(left[index]) ? left[index] : 0;
    const b = Number.isFinite(right[index]) ? right[index] : 0;
    if (a !== b) return a < b ? -1 : 1;
  }
  return 0;
}

function expandHome(value) {
  if (value === '~') return os.homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

function isCalleDir(dir) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return pkg.name === 'calle'
      && fs.statSync(path.join(dir, 'start-all.sh')).isFile()
      && fs.statSync(path.join(dir, 'package-lock.json')).isFile();
  } catch {
    return false;
  }
}

function defaultTarget() {
  for (const candidate of [process.cwd(), SCRIPT_DIR]) {
    if (isCalleDir(candidate)) return candidate;
  }
  return path.join(os.homedir(), 'calle');
}

function inspectTarget(target) {
  let stat;
  try {
    stat = fs.statSync(target);
  } catch (error) {
    if (error.code === 'ENOENT') return { installed: false };
    throw error;
  }
  if (!stat.isDirectory()) fail(`Der Zielpfad ist kein Ordner: ${target}`);
  if (isCalleDir(target)) return { installed: true };
  if (fs.readdirSync(target).length === 0) return { installed: false, emptyDir: true };
  fail(`Der Ordner "${target}" ist nicht leer und enthaelt keine CALLE-Installation. Nichts wurde geloescht oder ueberschrieben. Waehle mit --dir einen anderen Ordner.`);
}

function envWithNodePath() {
  const env = { ...process.env };
  const key = Object.keys(env).find((name) => name.toLowerCase() === 'path') || 'PATH';
  env[key] = `${path.dirname(process.execPath)}${path.delimiter}${env[key] || ''}`;
  return env;
}

function capture(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    timeout: 30000,
    ...options,
  });
  return {
    ok: !result.error && result.status === 0,
    status: result.status,
    stdout: (result.stdout || '').trim(),
    stderr: (result.stderr || '').trim(),
    error: result.error,
  };
}

function probeLocal(probeDir) {
  const env = envWithNodePath();
  const checks = capture(
    'bash',
    ['-c', 'missing=""; for c in docker node npm; do command -v "$c" >/dev/null 2>&1 || missing="$missing $c"; done; if [ -n "$missing" ]; then echo "$missing"; exit 1; fi'],
    { cwd: probeDir, env },
  );
  if (!checks.ok) {
    return { ok: false, missing: checks.stdout || 'bash' };
  }
  if (!capture('docker', ['compose', 'version'], { cwd: probeDir, env }).ok) {
    return { ok: false, missing: 'docker compose' };
  }
  if (!capture('docker', ['info'], { cwd: probeDir, env, timeout: 60000 }).ok) {
    return { ok: false, dockerNotRunning: true };
  }
  return { ok: true, kind: 'native', env };
}

function probeWsl(probeDir) {
  if (!IS_WINDOWS) return { ok: false };
  const base = ['--cd', probeDir];
  const checks = capture(
    'wsl.exe',
    [...base, 'bash', '-lc', 'missing=""; for c in docker node npm; do command -v "$c" >/dev/null 2>&1 || missing="$missing $c"; done; if [ -n "$missing" ]; then echo "$missing"; exit 1; fi'],
    { timeout: 30000 },
  );
  if (!checks.ok) {
    return { ok: false, missing: checks.stdout || 'WSL' };
  }
  const version = capture('wsl.exe', [...base, 'bash', '-lc', 'node -p "process.versions.node"'], { timeout: 30000 });
  if (!version.ok) return { ok: false, missing: 'node (WSL)' };
  if (compareVersions(version.stdout.trim(), MIN_NODE.join('.')) < 0) {
    return { ok: false, oldWslNode: version.stdout.trim() };
  }
  if (!capture('wsl.exe', [...base, 'bash', '-lc', 'docker compose version >/dev/null 2>&1'], { timeout: 30000 }).ok) {
    return { ok: false, missing: 'docker compose (WSL)' };
  }
  if (!capture('wsl.exe', [...base, 'bash', '-lc', 'docker info >/dev/null 2>&1'], { timeout: 60000 }).ok) {
    return { ok: false, wslDockerNotRunning: true };
  }
  return { ok: true, kind: 'wsl' };
}

function missingHint(missing) {
  const tools = missing.replace(/\s+/g, ' ').trim();
  const hints = [];
  if (/\bdocker compose\b/i.test(tools)) hints.push('Docker Compose Plugin installieren.');
  if (/\bdocker\b/i.test(tools) && !/compose/i.test(tools)) hints.push('Docker installieren (Windows/macOS: Docker Desktop, Linux: Docker Engine).');
  if (/\bnpm\b/i.test(tools)) hints.push('npm installieren (normalerweise zusammen mit Node.js).');
  if (/\bnode\b/i.test(tools)) hints.push('Node.js 22.16 oder neuer installieren.');
  if (/\btar\b/i.test(tools)) hints.push('tar installieren.');
  return hints.length ? ` ${hints.join(' ')}` : '';
}

function detectRunner(probeDir) {
  const local = probeLocal(probeDir);
  if (local.ok) return local;

  if (IS_WINDOWS) {
    const wsl = probeWsl(probeDir);
    if (wsl.ok) return wsl;
    if (wsl.oldWslNode) {
      fail(`Node.js in WSL ist zu alt (${wsl.oldWslNode}). Bitte in WSL Node.js 22.16 oder neuer installieren.`);
    }
    if (wsl.wslDockerNotRunning) {
      fail('Docker ist in WSL nicht erreichbar. Docker Desktop starten und die WSL-Integration fuer diese Distribution aktivieren.');
    }
    if (local.dockerNotRunning) {
      fail('Docker laeuft nicht. Docker Desktop beziehungsweise den Docker-Dienst starten und das Skript erneut ausfuehren.');
    }
    if (local.missing) {
      fail(
        `Start ist auf diesem System noch nicht moeglich.${missingHint(local.missing)}\n`
        + 'Unter Windows wird WSL mit Docker-Unterstuetzung und Node.js 22.16+ samt npm in WSL benoetigt '
        + '(Docker Desktop: WSL-Integration aktivieren). Alternativ ein kompatibles Bash mit docker und Node bereitstellen.',
      );
    }
    fail(`Start ist auf diesem System noch nicht moeglich.${missingHint(wsl.missing || '')}`);
  }

  if (local.dockerNotRunning) {
    fail('Docker ist nicht erreichbar. Bitte den Docker-Dienst starten und das Skript erneut ausfuehren.');
  }
  fail(`Es fehlen Programme fuer den Start:${local.missing || ' unbekannt'}.${missingHint(local.missing || '')}`);
}

async function downloadRepository(target) {
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(parent, '.calle-install-'));
  const archivePath = path.join(workDir, 'source.tar.gz');
  const extractDir = path.join(workDir, 'extract');

  try {
    log(`Lade Quelldateien von ${REPO_URL} herunter ...`);
    let selectedSource = null;
    const failures = [];
    for (const branch of BRANCH_CANDIDATES) {
      const branchArchive = path.join(workDir, `${branch}.tar.gz`);
      const branchExtract = path.join(workDir, `extract-${branch}`);
      const url = `https://codeload.github.com/realrdbr/calle/tar.gz/refs/heads/${branch}`;
      let response;
      try {
        response = await fetch(url, {
          headers: { 'User-Agent': 'calle-install' },
          signal: AbortSignal.timeout(300000),
        });
      } catch (error) {
        failures.push(`${branch}: ${error.cause?.code || error.name || 'Netzwerkfehler'}`);
        continue;
      }
      if (!response.ok) {
        failures.push(`${branch}: HTTP ${response.status}`);
        continue;
      }
      const declaredSize = Number(response.headers.get('content-length') || 0);
      if (declaredSize > MAX_ARCHIVE_BYTES) {
        failures.push(`${branch}: Download zu gross`);
        continue;
      }
      const archive = Buffer.from(await response.arrayBuffer());
      if (archive.length < 1024 || archive.length > MAX_ARCHIVE_BYTES) {
        failures.push(`${branch}: unerwartete Groesse`);
        continue;
      }
      fs.writeFileSync(branchArchive, archive, { mode: 0o600 });
      fs.mkdirSync(branchExtract);
      const tar = spawnSync('tar', ['-xzf', branchArchive, '-C', branchExtract], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 120000,
      });
      if (tar.error || tar.status !== 0) {
        failures.push(`${branch}: Entpacken fehlgeschlagen`);
        continue;
      }
      const entries = fs.readdirSync(branchExtract, { withFileTypes: true }).filter((entry) => !entry.name.startsWith('.'));
      let sourceDir = null;
      if (entries.length === 1 && entries[0].isDirectory()) {
        const candidate = path.join(branchExtract, entries[0].name);
        if (fs.existsSync(path.join(candidate, 'package.json'))) sourceDir = candidate;
      } else if (fs.existsSync(path.join(branchExtract, 'package.json'))) {
        sourceDir = branchExtract;
      }
      if (sourceDir && isCalleDir(sourceDir)) {
        selectedSource = sourceDir;
        break;
      }
      failures.push(`${branch}: keine gueltige CALLE-Quelle`);
    }
    if (!selectedSource) {
      fail(`Keine gueltige CALLE-Quelle gefunden. Versuche: ${failures.join('; ')}.`);
    }
    const sourceDir = selectedSource;
    log('Quelldateien entpackt.')

    // Zielordner vor dem Verschieben erneut pruefen, damit nichts ueberschrieben wird.
    let targetExists = false;
    try {
      const stat = fs.statSync(target);
      targetExists = true;
      if (!stat.isDirectory()) fail(`Der Zielpfad ist kein Ordner: ${target}`);
      if (isCalleDir(target)) return;
      if (fs.readdirSync(target).length !== 0) {
        fail(`Der Ordner "${target}" wurde inzwischen befuellt. Nichts wurde ueberschrieben.`);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (targetExists) fs.rmdirSync(target);

    try {
      fs.renameSync(sourceDir, target);
    } catch (error) {
      fail(`Die Dateien konnten nicht nach "${target}" verschoben werden (${error.code || error.message}).`);
    }
    log(`Quelldateien liegen in ${target}`);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function installDependencies(runner, target) {
  log('Installiere Abhaengigkeiten (npm ci) ...');
  let result;
  if (runner.kind === 'wsl') {
    result = spawnSync(
      'wsl.exe',
      ['--cd', target, 'bash', '-lc', 'export NODE_ENV=development; exec npm ci --include=dev --no-audit --no-fund'],
      { stdio: 'inherit', windowsHide: false },
    );
  } else {
    const command = IS_WINDOWS ? 'npm.cmd' : 'npm';
    result = spawnSync(command, ['ci', '--include=dev', '--no-audit', '--no-fund'], {
      cwd: target,
      stdio: 'inherit',
      env: { ...(runner.env || process.env), NODE_ENV: 'development' },
      shell: IS_WINDOWS,
      windowsHide: false,
    });
  }
  if (result.error) {
    fail(`npm ci konnte nicht gestartet werden (${result.error.code || result.error.message}).`);
  }
  if (result.status !== 0) {
    fail(`npm ci ist fehlgeschlagen (Exit ${result.status ?? 'Signal'}). Die Abhaengigkeiten sind unvollstaendig.`);
  }
}

function randomToken(bytes) {
  return randomBytes(bytes).toString('base64url');
}

function fillEmptyEnvValue(text, key, value) {
  const pattern = new RegExp(`^${key}=[^\\r\\n]*$`, 'm');
  if (pattern.test(text)) {
    return text.replace(pattern, (line) => {
      const current = line.slice(key.length + 1).trim();
      return current === '' ? `${key}=${value}` : line;
    });
  }
  return `${text.endsWith('\n') ? text : `${text}\n`}${key}=${value}\n`;
}

function readEnvValues(text) {
  const values = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const equals = line.indexOf('=');
    if (equals <= 0) continue;
    const key = line.slice(0, equals).trim();
    let value = line.slice(equals + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values.set(key, value);
  }
  return values;
}

function validateEncryptionKey(value) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  try {
    return Buffer.from(value, 'base64').length === 32;
  } catch {
    return false;
  }
}

function prepareEnvironment(target) {
  const envPath = path.join(target, '.env');
  const examplePath = path.join(target, '.env.example');

  if (fs.existsSync(envPath)) {
    log('Vorhandene .env bleibt unveraendert.');
    let text;
    try {
      text = fs.readFileSync(envPath, 'utf8');
    } catch (error) {
      fail(`Die .env konnte nicht gelesen werden (${error.code || error.message}).`);
    }
    const values = readEnvValues(text);
    if (!validateEncryptionKey(values.get('APP_ENCRYPTION_KEY') || '')) {
      fail(
        'In der vorhandenen .env fehlt ein gueltiger APP_ENCRYPTION_KEY (32 zufaellige Bytes als Base64).\n'
        + 'Erzeugen mit: node -e "console.log(require(\'node:crypto\').randomBytes(32).toString(\'base64\'))"\n'
        + 'Dann in .env eintragen und erneut starten. Die .env wurde nicht veraendert.',
      );
    }
    if ((values.get('ADMIN_PANEL_PASSWORD') || '').length < 12) {
      fail(
        'In der vorhandenen .env fehlt ein ADMIN_PANEL_PASSWORD mit mindestens 12 Zeichen.\n'
        + 'Erzeugen mit: node -e "console.log(require(\'node:crypto\').randomBytes(24).toString(\'base64url\'))"\n'
        + 'Dann in .env eintragen und erneut starten. Die .env wurde nicht veraendert.',
      );
    }
    if (!values.get('DB_PASSWORD')) warn('DB_PASSWORD in der vorhandenen .env ist leer.');
    const missingSchool = ['SCHULNUMMER', 'BENUTZERNAME', 'PASSWORT'].filter((key) => !values.get(key));
    if (missingSchool.length) {
      warn(`In .env noch leer: ${missingSchool.join(', ')}. Fuer den Planabruf bitte Schulzugang eintragen.`);
    }
    return;
  }

  if (!fs.existsSync(examplePath)) {
    fail(`Weder .env noch .env.example wurden in "${target}" gefunden.`);
  }
  let content;
  try {
    content = fs.readFileSync(examplePath, 'utf8');
  } catch (error) {
    fail(`.env.example konnte nicht gelesen werden (${error.code || error.message}).`);
  }

  const generated = {
    DB_PASSWORD: randomToken(24),
    DB_ROOT_PASSWORD: randomToken(24),
    ETHERPAD_API_KEY: randomToken(32),
    APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    ADMIN_PANEL_PASSWORD: randomToken(24),
  };
  for (const [key, value] of Object.entries(generated)) {
    content = fillEmptyEnvValue(content, key, value);
  }
  if (!content.endsWith('\n')) content += '\n';

  try {
    fs.writeFileSync(envPath, content, { mode: 0o600, flag: 'wx' });
    try { fs.chmodSync(envPath, 0o600); } catch { /* Auf Windows nicht immer moeglich. */ }
  } catch (error) {
    fail(`Die .env konnte nicht erstellt werden (${error.code || error.message}).`);
  }
  log('Neue .env aus .env.example erstellt und mit zufaelligen Geheimnissen gefuellt.');
  log('Admin-Passwort und Zugangsdaten stehen in der .env. Bitte SCHULNUMMER, BENUTZERNAME und PASSWORT eintragen.');
}

async function askYesNo(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(question);
    return /^(j|ja|y|yes)$/i.test(answer.trim());
  } catch {
    return false;
  } finally {
    rl.close();
  }
}

function hasLauncher(target) {
  return fs.existsSync(path.join(target, 'start-all.mjs'));
}

function startCalle(runner, target) {
  log('Starte CALLE mit start-all ...');
  let result;
  if (hasLauncher(target)) {
    if (runner.kind === 'wsl') {
      result = spawnSync('wsl.exe', ['--cd', target, 'node', 'start-all.mjs'], {
        stdio: 'inherit',
        windowsHide: false,
      });
    } else {
      result = spawnSync(process.execPath, ['start-all.mjs'], {
        cwd: target,
        stdio: 'inherit',
        env: runner.env || envWithNodePath(),
        windowsHide: false,
      });
    }
  } else {
    if (runner.kind === 'wsl') {
      result = spawnSync('wsl.exe', ['--cd', target, 'bash', './start-all.sh'], {
        stdio: 'inherit',
        windowsHide: false,
      });
    } else {
      result = spawnSync('bash', ['./start-all.sh'], {
        cwd: target,
        stdio: 'inherit',
        env: runner.env || envWithNodePath(),
        windowsHide: false,
      });
    }
  }
  if (result.error) {
    fail(`start-all konnte nicht gestartet werden (${result.error.code || result.error.message}).`);
  }
  if (result.status !== 0) {
    fail(`start-all wurde mit Exit ${result.status ?? 'Signal'} beendet.`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }

  const currentNode = process.versions.node;
  if (compareVersions(currentNode, MIN_NODE.join('.')) < 0) {
    fail(`Node.js ${MIN_NODE.join('.')} oder neuer wird benoetigt (gefunden: ${currentNode}).`);
  }

  const target = path.resolve(expandHome(args.dir || defaultTarget()));
  log(`Zielordner: ${target}`);
  const targetState = inspectTarget(target);
  if (targetState.installed) {
    log('Vorhandene CALLE-Installation gefunden. Sie wird verwendet und nicht ueberschrieben.');
  }

  // Fuer die Vorabpruefung reicht der naechste vorhandene Ordner.
  let probeDir = target;
  while (!fs.existsSync(probeDir)) probeDir = path.dirname(probeDir);
  const runner = detectRunner(probeDir);
  log(runner.kind === 'wsl' ? 'Startumgebung: WSL.' : 'Startumgebung: lokales Bash.');

  if (!targetState.installed) {
    await downloadRepository(target);
  }
  installDependencies(runner, target);
  const localLauncher = path.join(SCRIPT_DIR, 'start-all.mjs');
  const targetLauncher = path.join(target, 'start-all.mjs');
  if (!fs.existsSync(targetLauncher) && fs.existsSync(localLauncher)) {
    fs.copyFileSync(localLauncher, targetLauncher);
  }
  prepareEnvironment(target);
  log('Installation abgeschlossen.');

  const shouldStart = await askYesNo('\nCALLE jetzt starten? [j/N] ');
  if (!shouldStart) {
    log('Start uebersprungen.');
    log(`Spaeter starten: cd "${target}" && node start-all.mjs`);
    if (IS_WINDOWS) {
      log('Unter Windows in WSL oder mit einem kompatiblen Bash ausfuehren.');
    }
    return;
  }

  startCalle(runner, target);
}

main().catch((error) => {
  if (error?.expected) {
    console.error(`[calle] FEHLER: ${error.message}`);
  } else {
    console.error(`[calle] FEHLER: ${error?.message || String(error)}`);
    if (debug && error?.stack) console.error(error.stack);
    console.error('Tipp: Mit CALLE_INSTALL_DEBUG=1 erneut starten fuer mehr Details.');
  }
  process.exitCode = 1;
});
