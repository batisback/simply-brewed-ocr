// Bank format editor for the local server: reads saved runs from disk and
// writes config/banks.json, keeping every previous version.
//
// Changing a format can loosen financial controls, so in Phase 2 this is
// admin-only and every save is written to the audit log.

import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, loadBanks, BANKS_FILE, ROOT } from './config.js';
import { testFormatOnRun, testFormatOnRuns, saveErrors, applyFormat } from './lib/bankFormatTools.js';

export const RUNS = join(ROOT, 'data/runs');
const HISTORY = join(ROOT, 'config/bank-format-history');
const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);

export function runInfo(runId) {
  const dir = join(RUNS, runId);
  const meta = readJson(join(dir, 'meta.json')) ?? readJson(join(dir, 'result.json'));
  if (!meta) return null;
  return {
    runId,
    docType: meta.docType,
    sample: Boolean(meta.sample),
    branchCode: meta.branchCode ?? null,
    shiftDate: meta.shiftDate ?? null,
    shift: meta.shift ?? null,
    receivedAt: meta.receivedAt,
    hasImage: existsSync(join(dir, 'image.jpg')),
    hasVision: existsSync(join(dir, 'vision.json')),
    expected: readJson(join(dir, 'expected.json')),
  };
}

export function listDepositRuns() {
  if (!existsSync(RUNS)) return [];
  return readdirSync(RUNS).sort().reverse().map(runInfo).filter((r) => r && r.docType === 'deposit' && r.hasVision);
}

const loadRun = (info) => ({ info, vision: readJson(join(RUNS, info.runId, 'vision.json')) });

export function testFormat(format, { runId } = {}) {
  const config = loadConfig();
  if (runId) {
    const info = runInfo(runId);
    if (!info?.hasVision) return { errors: ['Saved slip not found.'] };
    return testFormatOnRun(format, loadRun(info), config);
  }
  return testFormatOnRuns(format, listDepositRuns().map(loadRun), config);
}

export function saveFormat(format, actor = 'poc-user') {
  const errors = saveErrors(format, listDepositRuns().map(loadRun), loadConfig());
  if (errors.length) return { ok: false, errors };
  const banks = loadBanks();
  mkdirSync(HISTORY, { recursive: true });
  writeFileSync(join(HISTORY, `${banks.version.replace(/[:.]/g, '-')}.json`), JSON.stringify(banks, null, 2));
  const updated = applyFormat(banks, format, actor);
  writeFileSync(BANKS_FILE, JSON.stringify(updated, null, 2));
  return { ok: true, version: updated.version };
}
