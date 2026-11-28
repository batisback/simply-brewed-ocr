// Bank format editor logic with no file or network access, shared by the
// local server (src/bankFormats.js) and the browser-only website version.

import { compileBank, compileBanks, validateBankFormat } from './banks.js';
import { buildLayout } from './layout.js';
import { parseDeposit } from './deposit.js';
import { manilaToday } from './dates.js';

export const LIST_KEYS = ['detect', 'validationBlock', 'primary', 'secondary', 'confirmations'];

/** Normalise an edited format: trim phrases, drop blanks, keep known keys only. */
export function cleanFormat(f) {
  const out = { id: String(f.id ?? '').trim().toUpperCase(), name: String(f.name ?? '').trim() };
  for (const k of LIST_KEYS) out[k] = (f[k] ?? []).map((p) => String(p).trim()).filter(Boolean);
  out.requireCrossCheck = f.requireCrossCheck !== false;
  out.calibrated = Boolean(f.calibrated);
  return out;
}

/** A copy of `config` in which `format` replaces (or adds) that bank's format. */
export function configWithDraft(config, format) {
  const banks = { ...config.banks, version: `${config.banks.version} + draft`, banks: [...config.banks.banks.filter((b) => b.id !== format.id), format] };
  return { ...config, banks, bankRules: compileBanks(banks) };
}

/** run: { info: {runId, branchCode, shiftDate, shift, sample, hasImage, expected}, vision } */
function parseRun(run, cfg) {
  const { info } = run;
  const layout = buildLayout(run.vision);
  const ctx = {
    branchCode: info.branchCode ?? cfg.branches[0].code,
    shiftDate: info.shiftDate ?? info.expected?.fields?.depositDate ?? manilaToday(),
    shift: info.shift ?? 'PM',
    now: new Date(),
  };
  return { layout, parsed: parseDeposit(layout, ctx, cfg) };
}

function summarise(info, parsed) {
  const expectedAmount = info.expected?.fields?.amount ?? null;
  return {
    runId: info.runId,
    sample: Boolean(info.sample),
    hasImage: Boolean(info.hasImage),
    bankId: parsed.bank?.id ?? null,
    amount: parsed.amount?.centavos ?? null,
    amountStatus: parsed.amount?.status ?? 'missing',
    amountReason: parsed.amount?.reason ?? null,
    depositDate: parsed.depositDate,
    depositTime: parsed.depositTime,
    outcome: parsed.outcome,
    issues: parsed.issues,
    expectedBank: info.expected?.fields?.bank ?? null,
    expectedAmount,
    correct: expectedAmount != null ? parsed.amount?.centavos === expectedAmount : null,
  };
}

/** Test a draft on one run (with OCR rows tagged by matching phrases). */
export function testFormatOnRun(rawFormat, run, config) {
  const format = cleanFormat(rawFormat);
  const errors = validateBankFormat(format);
  if (errors.length) return { errors };
  const { layout, parsed } = parseRun(run, configWithDraft(config, format));
  const c = compileBank(format);
  return {
    result: {
      ...summarise(run.info, parsed),
      amountReadings: [...(parsed.amount?.primary ?? []), ...(parsed.amount?.secondary ?? [])].map((a) => ({ anchor: a.anchor, centavos: a.centavos, rowText: a.rowText })),
    },
    rows: layout.rows.map((r) => ({ text: r.text, roles: LIST_KEYS.filter((k) => c[k].some((re) => re.test(r.text))) })),
  };
}

/** Test a draft on every saved deposit run that belongs to this bank. */
export function testFormatOnRuns(rawFormat, runs, config) {
  const format = cleanFormat(rawFormat);
  const errors = validateBankFormat(format);
  if (errors.length) return { errors };
  const cfg = configWithDraft(config, format);
  const results = runs
    .map((run) => summarise(run.info, parseRun(run, cfg).parsed))
    .filter((r) => r.bankId === format.id || r.expectedBank === format.id);
  const truth = results.filter((r) => r.expectedAmount != null);
  return {
    results,
    stats: {
      slips: results.length,
      withTruth: truth.length,
      correct: truth.filter((r) => r.correct).length,
      autoAccepted: truth.filter((r) => r.amountStatus === 'ok').length,
      incorrectApprovals: truth.filter((r) => r.amountStatus === 'ok' && !r.correct).length,
    },
  };
}

/** Errors that prevent saving (including the calibration gate); empty = may save. */
export function saveErrors(rawFormat, runs, config) {
  const format = cleanFormat(rawFormat);
  const errors = validateBankFormat(format);
  if (errors.length || !format.calibrated) return errors;
  const { stats } = testFormatOnRuns(format, runs, config);
  const min = config.bankFormats.minCalibrationSamples;
  const accuracy = stats.withTruth ? stats.correct / stats.withTruth : 0;
  if (stats.withTruth < min || stats.incorrectApprovals > 0 || accuracy < 0.9) {
    return [
      `Cannot mark ${format.name} as calibrated yet. Needs at least ${min} slips with saved ground truth (has ${stats.withTruth}), ` +
        `at least 90% read correctly (${stats.correct}/${stats.withTruth}) and no wrong amounts auto-accepted (${stats.incorrectApprovals}).`,
    ];
  }
  return [];
}

/** Returns a new banks document with the format saved and the version bumped. */
export function applyFormat(banksDoc, rawFormat, actor) {
  const format = cleanFormat(rawFormat);
  const banks = structuredClone(banksDoc);
  const i = banks.banks.findIndex((b) => b.id === format.id);
  if (i >= 0) banks.banks[i] = { ...banks.banks[i], ...format };
  else banks.banks.push(format);
  banks.version = new Date().toISOString();
  banks.lastChange = { by: actor, bank: format.id, at: banks.version };
  return banks;
}
