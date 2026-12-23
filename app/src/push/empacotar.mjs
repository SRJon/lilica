// Gera public/avisos-sw.js com o Firebase dentro: a CSP não aceita script de fora.
// `--mostrar` escreve na saída, para o teste comparar.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const aqui = dirname(fileURLToPath(import.meta.url));
const app = join(aqui, '../..');

const { outputFiles } = await build({
  absWorkingDir: app,
  entryPoints: ['src/push/avisos-sw.ts'],
  bundle: true,
  minify: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome109', 'firefox115', 'safari16.4'],
  legalComments: 'none',
  write: false,
  // O alvo mora aqui. O tsconfig do Expo mudaria a saída.
  tsconfigRaw: {},
});

const [{ text }] = outputFiles;
if (process.argv.includes('--mostrar')) process.stdout.write(text);
else writeFileSync(join(app, 'public/avisos-sw.js'), text);
