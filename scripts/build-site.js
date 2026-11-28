// Builds the browser-only website into _site/ (for GitHub Pages).
//   node scripts/build-site.js
// Never includes config/local.json (private account numbers), .env or data/.

import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, '_site');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'config'), { recursive: true });
cpSync(join(ROOT, 'public'), OUT, { recursive: true });
cpSync(join(ROOT, 'src/lib'), join(OUT, 'lib'), { recursive: true });
cpSync(join(ROOT, 'src/pipeline.js'), join(OUT, 'pipeline.js'));
cpSync(join(ROOT, 'config/poc-config.json'), join(OUT, 'config/poc-config.json'));
cpSync(join(ROOT, 'config/banks.json'), join(OUT, 'config/banks.json'));
writeFileSync(join(OUT, 'mode.js'), '// Website build: browser-only, no live OCR.\nexport const STATIC = true;\n');
writeFileSync(join(OUT, '.nojekyll'), '');
console.log(`Website built in ${OUT}`);
