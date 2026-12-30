#!/usr/bin/env node
// Cross-platform launcher for start-all.sh.
// Windows runs the shell script through WSL or a compatible Bash.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(ROOT, 'start-all.sh');
const args = process.argv.slice(2);

if (!fs.existsSync(SCRIPT)) {
  console.error('[start-all] start-all.sh wurde nicht gefunden. Bitte im CALLE-Ordner ausfuehren.');
  process.exit(1);
}

function run(command, commandArgs, options = {}) {
  return spawnSync(command, commandArgs, {
    stdio: 'inherit',
    windowsHide: false,
    ...options,
  });
}

let result;
if (process.platform === 'win32') {
  const wsl = run('wsl.exe', ['--cd', ROOT, 'bash', './start-all.sh', ...args]);
  if (wsl.error) {
    const bash = run('bash', ['./start-all.sh', ...args], { cwd: ROOT });
    if (bash.error) {
      console.error('[start-all] WSL oder ein kompatibles Bash wurde nicht gefunden.');
      console.error('Windows: Bitte WSL mit Docker-Unterstuetzung installieren oder Git Bash mit flock und setsid verwenden.');
      process.exit(1);
    }
    result = bash;
  } else {
    result = wsl;
  }
} else {
  result = run('bash', ['./start-all.sh', ...args], { cwd: ROOT });
}

if (result.error) {
  console.error(`[start-all] ${result.error.code || result.error.message}`);
  process.exit(1);
}
process.exit(result.status === null ? 1 : result.status);
