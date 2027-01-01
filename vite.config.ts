import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { defineConfig, type Plugin } from 'vite';

function precompressAssets(): Plugin {
  let outDir = path.resolve(process.cwd(), 'dist');
  return {
    name: 'calle-precompress-assets',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      if (!fs.existsSync(outDir)) return;
      const pending = [outDir];
      while (pending.length > 0) {
        const dir = pending.pop()!;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            pending.push(fullPath);
            continue;
          }
          if (!/\.(?:js|mjs|css|json|svg|txt|xml)$/i.test(entry.name)) continue;
          // index.html wird vom Server pro Anfrage mit Theme und Laufzeitwerten erzeugt.
          if (fullPath === path.join(outDir, 'index.html')) continue;
          const size = fs.statSync(fullPath).size;
          if (size < 1024) continue;
          const content = fs.readFileSync(fullPath);
          const brotli = brotliCompressSync(content, {
            params: {
              [zlibConstants.BROTLI_PARAM_QUALITY]: 9,
              [zlibConstants.BROTLI_PARAM_SIZE_HINT]: content.length,
            },
          });
          const gzip = gzipSync(content, { level: 9 });
          if (brotli.length < content.length) fs.writeFileSync(`${fullPath}.br`, brotli);
          if (gzip.length < content.length) fs.writeFileSync(`${fullPath}.gz`, gzip);
        }
      }
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss(), precompressAssets()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    worker: {
      format: 'es' as const,
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
