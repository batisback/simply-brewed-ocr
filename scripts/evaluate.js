// Accuracy evaluation against saved ground truth.
//
// For every data/runs/<id>/ that has both vision.json and expected.json,
// re-runs the CURRENT parsing rules (no OCR cost) and reports:
//   - field extraction accuracy
//   - automatic acceptance rate
//   - incorrect automatic approvals (accepted but a value is wrong) -> must be 0
//
//   node scripts/evaluate.js [--verbose]

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseOnly } from '../src/pipeline.js';
import { formatPeso } from '../src/lib/amounts.js';
import { loadConfig } from '../src/config.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RUNS = join(ROOT, 'data/runs');
const config = loadConfig();
const verbose = process.argv.includes('--verbose');

const stats = { eos: { docs: 0, accepted: 0, badApprovals: 0, fields: 0, correct: 0 }, deposit: { docs: 0, accepted: 0, badApprovals: 0, fields: 0, correct: 0 } };
const failures = [];

for (const id of existsSync(RUNS) ? readdirSync(RUNS).sort() : []) {
  const dir = join(RUNS, id);
  if (!existsSync(join(dir, 'expected.json')) || !existsSync(join(dir, 'vision.json'))) continue;
  const exp = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8'));
  const vision = JSON.parse(readFileSync(join(dir, 'vision.json'), 'utf8'));
  const meta = JSON.parse(readFileSync(join(dir, existsSync(join(dir, 'meta.json')) ? 'meta.json' : 'result.json'), 'utf8'));
  const ctx = { docType: exp.docType, branchCode: exp.branchCode ?? meta.branchCode ?? config.branches[0].code, shiftDate: exp.shiftDate ?? meta.shiftDate ?? exp.fields.depositDate ?? new Date().toISOString().slice(0, 10), shift: exp.shift ?? meta.shift ?? 'PM', now: new Date() };
  const { parsed } = parseOnly(vision, ctx, config);
  const s = stats[exp.docType];
  s.docs++;
  const accepted = parsed.outcome === 'accepted';
  if (accepted) s.accepted++;

  const got = exp.docType === 'eos'
    ? Object.fromEntries(Object.entries(parsed.fields).map(([k, f]) => [k, f.centavos]))
    : { amount: parsed.amount?.centavos ?? null, depositDate: parsed.depositDate, bank: parsed.bank?.id ?? null };
  const wrong = [];
  for (const [k, v] of Object.entries(exp.fields)) {
    if (v == null) continue; // not on the document
    s.fields++;
    if (got[k] === v) s.correct++;
    else wrong.push(`${k}: got ${typeof v === 'number' ? formatPeso(got[k]) : got[k]} expected ${typeof v === 'number' ? formatPeso(v) : v}`);
  }
  if (accepted && wrong.length) {
    s.badApprovals++;
    failures.push(`INCORRECT AUTO-APPROVAL ${id}: ${wrong.join('; ')}`);
  } else if (verbose && wrong.length) {
    failures.push(`${id} (${parsed.outcome}): ${wrong.join('; ')}`);
  }
}

const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : 'n/a');
for (const [type, s] of Object.entries(stats)) {
  console.log(`\n${type === 'eos' ? 'End-of-shift reports' : 'Deposit slips'}: ${s.docs} documents`);
  console.log(`  field accuracy          ${pct(s.correct, s.fields)} (${s.correct}/${s.fields})`);
  console.log(`  automatically accepted  ${pct(s.accepted, s.docs)} (${s.accepted}/${s.docs})`);
  console.log(`  incorrect approvals     ${s.badApprovals}  (target: 0)`);
}
if (failures.length) console.log(`\n${failures.join('\n')}`);
if (!stats.eos.docs && !stats.deposit.docs) console.log('\nNo runs with ground truth yet. Process documents in the app and use "Save ground truth".');
process.exitCode = stats.eos.badApprovals + stats.deposit.badApprovals > 0 ? 1 : 0;
