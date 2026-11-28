// Processing pipeline shared by the server and the evaluation script:
// OCR JSON -> layout -> parse/validate -> duplicate checks -> link to the
// shift record -> reconcile.

import { buildLayout } from './lib/layout.js';
import { parseEos } from './lib/eos.js';
import { parseDeposit } from './lib/deposit.js';
import { reconcile } from './lib/reconcile.js';
import { depositFingerprints, findDuplicates } from './lib/duplicates.js';
import { issue, outcomeOf } from './lib/issues.js';

export const recordKey = (r) => `${r.branchCode}|${r.shiftDate}|${r.shift}`;

export function parseOnly(vision, ctx, config) {
  const layout = buildLayout(vision);
  const parsed = ctx.docType === 'eos' ? parseEos(layout, ctx, config) : parseDeposit(layout, ctx, config);
  return { layout, parsed };
}

export function refreshReconciliation(record, config, now = new Date()) {
  record.reconciliation = reconcile({
    branchCode: record.branchCode,
    shiftDate: record.shiftDate,
    shift: record.shift,
    report: record.eos ?? null,
    deposit: record.deposit ?? null,
    config,
    now,
  });
  return record;
}

function summarise(parsed, meta) {
  const common = { runId: meta.runId, submittedAt: meta.receivedAt, outcome: parsed.outcome, issues: parsed.issues, sha256: meta.sha256 };
  if (parsed.docType === 'eos') {
    return {
      ...common,
      expectedDepositCentavos: parsed.expectedDepositCentavos,
      fields: Object.fromEntries(Object.entries(parsed.fields).map(([k, v]) => [k, { centavos: v.centavos, status: v.status }])),
    };
  }
  return {
    ...common,
    bank: parsed.bank,
    amount: { centavos: parsed.amount?.centavos ?? null, status: parsed.amount?.status ?? 'missing' },
    depositDate: parsed.depositDate,
    depositTime: parsed.depositTime,
    account: parsed.account,
    reference: parsed.reference,
    duplicates: parsed.duplicates ?? [],
  };
}

/**
 * meta: { runId, docType, branchCode, shiftDate, shift, receivedAt, sha256, dhash }
 * store: { records, slipIndex, attempts } (mutated)
 */
export function processDocument({ vision, meta, clientIssues = [], replace = false, store, config, now = new Date() }) {
  const ctx = { docType: meta.docType, branchCode: meta.branchCode, shiftDate: meta.shiftDate, shift: meta.shift, now };
  const { layout, parsed } = parseOnly(vision, ctx, config);

  // Photo warnings from the phone (a forced upload turns a rejection into a warning).
  for (const ci of clientIssues) parsed.issues.push({ ...ci, code: `photo_${ci.code}`, severity: ci.severity === 'retake' ? 'warning' : ci.severity });

  const key = recordKey(meta);
  const existing = store.records[key]?.[meta.docType];

  if (meta.docType === 'deposit' && parsed.amount) {
    const fingerprints = depositFingerprints(parsed);
    parsed.duplicates = findDuplicates({ recordKey: key, sha256: meta.sha256, dhash: meta.dhash, fingerprints }, store.slipIndex, config.duplicates);
    for (const d of parsed.duplicates) {
      parsed.issues.push(
        d.severity === 'block'
          ? issue('duplicate_slip', 'review', `This deposit slip (${d.type.replace('_', ' ')}) was already submitted for ${d.otherRecordKey}.`)
          : issue('similar_slip', 'review', `This photo looks very similar to a slip submitted for ${d.otherRecordKey}.`),
      );
    }
    parsed.fingerprints = fingerprints;
  }
  parsed.outcome = outcomeOf(parsed.issues);

  const attempt = { runId: meta.runId, key, docType: meta.docType, at: meta.receivedAt, outcome: parsed.outcome };
  store.attempts.push(attempt);

  const response = (outcome, record) => ({
    ...meta,
    outcome,
    layout: { source: layout.source, skewDegrees: layout.skewDegrees, text: layout.text, rows: layout.rows.map((r) => ({ text: r.text, minConf: r.minConf })) },
    parsed,
    record: record ?? store.records[key] ?? null,
  });

  if (parsed.outcome === 'retake') return response('retake'); // slot stays free

  if (existing && !replace) {
    attempt.outcome = 'duplicate_submission';
    parsed.issues.push(issue('already_submitted', 'review', `A ${meta.docType === 'eos' ? 'report' : 'deposit slip'} is already on file for ${key}. Corrections must go through an administrator.`));
    return response('duplicate_submission');
  }

  const record = (store.records[key] ??= { branchCode: meta.branchCode, shiftDate: meta.shiftDate, shift: meta.shift, history: [] });
  if (existing) record.history.push({ ...existing, supersededAt: meta.receivedAt, docType: meta.docType });
  record[meta.docType] = summarise(parsed, meta);

  if (meta.docType === 'deposit') {
    store.slipIndex = store.slipIndex.filter((s) => s.recordKey !== key);
    store.slipIndex.push({ recordKey: key, runId: meta.runId, sha256: meta.sha256, dhash: meta.dhash, fingerprints: parsed.fingerprints ?? [] });
  }
  refreshReconciliation(record, config, now);
  return response(parsed.outcome, record);
}
