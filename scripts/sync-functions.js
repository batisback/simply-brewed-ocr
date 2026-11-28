// Copies the shared parsing code into supabase/functions/_shared so the Edge
// Functions run exactly the same logic as the apps and the tests.
//   node scripts/sync-functions.js   (run automatically before deploying)
import { cpSync, rmSync, mkdirSync } from 'node:fs';
const OUT = 'supabase/functions/_shared';
rmSync(`${OUT}/lib`, { recursive: true, force: true });
rmSync(`${OUT}/backend`, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
cpSync('src/lib', `${OUT}/lib`, { recursive: true });
cpSync('src/backend', `${OUT}/backend`, { recursive: true });
console.log('Shared code copied to', OUT);
