/** Runs every src test file (*.test.mjs). Vite builds each one first, so a test can import the app's TypeScript as it is written. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const src = fileURLToPath(new URL('../src', import.meta.url));
const tests = readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.test.mjs'));
const outDir = mkdtempSync(join(tmpdir(), 'lyne-admin-tests-'));
let status = 1;
try {
  await build({
    configFile: false,
    logLevel: 'error',
    css: { postcss: {} },
    resolve: { alias: { '@': src } },
    build: {
      ssr: true,
      outDir,
      emptyOutDir: true,
      rollupOptions: {
        input: Object.fromEntries(tests.map((f) => [f.replace(/\.test\.mjs$/, '').replaceAll(/[\\/]/g, '-'), join(src, f)])),
        output: { entryFileNames: '[name].test.mjs' },
      },
    },
  });
  ({ status } = spawnSync(process.execPath, ['--test', ...readdirSync(outDir).filter((f) => f.endsWith('.test.mjs')).map((f) => join(outDir, f))], { stdio: 'inherit' }));
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
process.exit(status ?? 1);
