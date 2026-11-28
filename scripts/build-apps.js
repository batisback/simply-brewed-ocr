// Builds the admin website (dist/admin) and the staff app (dist/staff).
//   node scripts/build-apps.js
// Connection details come from config/public.json, or SUPABASE_URL /
// SUPABASE_ANON_KEY environment variables. `--mock` builds against an
// in-memory fake database for automated UI tests (never published).
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync, readFileSync, existsSync } from 'node:fs';

const mock = process.argv.includes('--mock');
const pub = JSON.parse(readFileSync('config/public.json', 'utf8'));
const url = process.env.SUPABASE_URL || pub.supabaseUrl || (mock ? 'https://mock.local' : '');
const key = process.env.SUPABASE_ANON_KEY || pub.supabaseAnonKey || (mock ? 'mock' : '');
const outRoot = mock ? 'dist-mock' : 'dist';

rmSync(outRoot, { recursive: true, force: true });
for (const app of ['admin', 'staff']) {
  const out = `${outRoot}/${app}`;
  mkdirSync(out, { recursive: true });
  await build({
    entryPoints: [`apps/${app}/main.js`],
    bundle: true,
    format: 'esm',
    target: ['chrome90', 'safari14'],
    minify: !mock,
    sourcemap: mock,
    outfile: `${out}/app.js`,
    define: { __SB_URL__: JSON.stringify(url), __SB_KEY__: JSON.stringify(key) },
    alias: mock ? { '@supabase/supabase-js': './test/ui/mock-supabase.js' } : {},
    logLevel: 'warning',
  });
  cpSync(`apps/${app}/index.html`, `${out}/index.html`);
  cpSync('apps/shared/style.css', `${out}/style.css`);
  if (existsSync(`apps/${app}/icon.svg`)) cpSync(`apps/${app}/icon.svg`, `${out}/icon.svg`);
}
console.log(`Built ${outRoot}/admin and ${outRoot}/staff${url ? '' : ' (NOT CONNECTED: config/public.json is empty)'}`);
