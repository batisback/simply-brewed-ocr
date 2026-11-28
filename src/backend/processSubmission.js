// Server-side processing of one photo submission. Runs inside the Supabase
// Edge Function; all database/storage/OCR access is injected through `deps`
// so the same logic is unit-tested in Node with an in-memory fake.
//
// deps = {
//   loadConfig()                                  -> config (see lib/configBuilder.js)
//   getProfile(userId)                            -> { role, active } | null
//   userHasBranch(userId, branchId)               -> boolean
//   callVision(base64)                            -> Vision API response
//   putImage(path, base64)                        -> void
//   sha256(base64)                                -> hex
//   findDuplicateSlips({ sha256, fingerprints, dhash, recordKey }) -> [{ type, severity, otherRecordKey }]
//   getOrCreateRecord(branchId, shiftDate, shift) -> { id, ... }
//   activeSubmission(recordId, docType)           -> submission row | null
//   insertSubmission(row)                         -> row with id (throws { code: '23505' } on a duplicate active row)
//   supersede(submissionId, byUserId)             -> void
//   updateRecord(recordId, patch)                 -> void
//   insertSample(row)                             -> row with id
//   newId()                                       -> uuid
// }

import { buildLayout } from '../lib/layout.js';
import { parseEos } from '../lib/eos.js';
import { parseDeposit } from '../lib/deposit.js';
import { reconcile } from '../lib/reconcile.js';
import { depositFingerprints } from '../lib/duplicates.js';
import { issue, outcomeOf } from '../lib/issues.js';
import { manilaToday, addDays } from '../lib/dates.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const ADMIN_ROLES = ['admin', 'reviewer'];

/** Small summary kept with each submission and used for reconciliation. */
export function summarise(parsed) {
  const base = { outcome: parsed.outcome, issues: parsed.issues };
  if (parsed.docType === 'eos') {
    return {
      ...base,
      expectedDepositCentavos: parsed.expectedDepositCentavos,
      fields: Object.fromEntries(Object.entries(parsed.fields ?? {}).map(([k, v]) => [k, { centavos: v.centavos, status: v.status, crossCheck: v.crossCheck ?? null }])),
      math: parsed.math,
      header: parsed.header,
    };
  }
  return {
    ...base,
    bank: parsed.bank,
    amount: { centavos: parsed.amount?.centavos ?? null, status: parsed.amount?.status ?? 'missing', reason: parsed.amount?.reason ?? null },
    depositDate: parsed.depositDate,
    depositTime: parsed.depositTime,
    account: parsed.account,
    reference: parsed.reference,
    duplicates: parsed.duplicates ?? [],
  };
}

function visionFromInput(input) {
  if (input.visionJson) return input.visionJson;
  if (input.ocrText) return { responses: [{ fullTextAnnotation: { text: input.ocrText } }] };
  return null;
}

async function processSample({ input, user, deps }) {
  const config = await deps.loadConfig();
  const id = deps.newId();
  let imagePath = null;
  let sha = null;
  if (input.imageBase64) {
    sha = await deps.sha256(input.imageBase64);
    imagePath = `samples/${manilaToday()}/${id}.jpg`;
    await deps.putImage(imagePath, input.imageBase64);
  }
  const vision = visionFromInput(input) ?? (input.imageBase64 ? await deps.callVision(input.imageBase64) : null);
  if (!vision) throw new HttpError(400, 'Provide a photo, OCR text or a saved Vision response.');
  const s = input.sample ?? {};
  const branch = config.branches.find((b) => b.id === s.branchId) ?? config.branches[0];
  const ctx = { branchCode: branch?.code, shiftDate: s.shiftDate ?? manilaToday(), shift: s.shift ?? 'PM', now: new Date() };
  const layout = buildLayout(vision);
  const parsed = s.kind === 'eos' ? parseEos(layout, ctx, config) : parseDeposit(layout, ctx, config);
  return deps.insertSample({
    id,
    kind: s.kind === 'eos' ? 'eos' : 'deposit',
    label: s.label ?? null,
    bank_id: s.kind === 'eos' ? null : parsed.bank?.id ?? s.bankId ?? null,
    branch_id: s.branchId ?? null,
    shift_date: s.shiftDate ?? null,
    shift_code: s.shift ?? null,
    image_path: imagePath,
    image_sha256: sha,
    ocr: vision,
    result: summarise(parsed),
    uploaded_by: user.id,
  });
}

export async function processSubmission({ input, user, deps, now = new Date() }) {
  const profile = await deps.getProfile(user.id);
  if (!profile?.active) throw new HttpError(403, 'Your account is not active.');
  const isAdmin = ADMIN_ROLES.includes(profile.role);

  if (input.kind === 'sample') {
    if (!isAdmin) throw new HttpError(403, 'Only administrators can add samples.');
    return { sample: await processSample({ input, user, deps }) };
  }

  // ── Validate the shift selection ──
  const docType = input.kind;
  if (!['eos', 'deposit'].includes(docType)) throw new HttpError(400, 'kind must be eos, deposit or sample');
  const config = await deps.loadConfig();
  const branch = config.branches.find((b) => b.id === input.branchId);
  if (!branch) throw new HttpError(400, 'Unknown or inactive branch.');
  if (!config.shifts.some((s) => s.code === input.shift)) throw new HttpError(400, 'Unknown shift.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.shiftDate ?? '')) throw new HttpError(400, 'Invalid shift date.');
  const today = manilaToday(now);
  if (input.shiftDate > today) throw new HttpError(400, 'The shift date cannot be in the future.');
  if (input.shiftDate < addDays(today, -60) && !isAdmin) throw new HttpError(400, 'The shift date is more than 60 days ago; ask an administrator.');
  if (!isAdmin && !(await deps.userHasBranch(user.id, branch.id))) throw new HttpError(403, `You are not authorised for branch ${branch.code}.`);
  if (input.replace && !isAdmin) throw new HttpError(403, 'Only administrators can replace a submission.');
  if (!input.imageBase64 && !isAdmin) throw new HttpError(400, 'A photo is required.');

  const recordKey = `${branch.code}|${input.shiftDate}|${input.shift}`;
  const subId = deps.newId();
  const base = {
    id: subId,
    doc_type: docType,
    branch_id: branch.id,
    shift_date: input.shiftDate,
    shift_code: input.shift,
    submitted_by: user.id,
    client_quality: input.clientQuality ?? null,
  };

  let imagePath = null;
  let sha = null;
  if (input.imageBase64) {
    sha = await deps.sha256(input.imageBase64);
    imagePath = `${branch.code}/${input.shiftDate}/${input.shift}/${docType}-${subId}.jpg`;
    await deps.putImage(imagePath, input.imageBase64); // original preserved, even for rejected photos
  }
  Object.assign(base, { image_path: imagePath, image_sha256: sha, image_dhash: input.clientQuality?.dhash ?? null });

  // ── Phone already judged the photo unusable: do not pay for OCR ──
  if (input.imageBase64 && input.clientQuality?.verdict === 'reject' && !input.force) {
    const issues = (input.clientQuality.issues ?? []).map((i) => ({ ...i, code: `photo_${i.code}` }));
    await deps.insertSubmission({ ...base, record_id: null, state: 'rejected', result: { outcome: 'retake', issues, ocrSkipped: true } });
    return { outcome: 'retake', ocrSkipped: true, issues, submissionId: subId };
  }

  // ── OCR + parse ──
  const vision = (isAdmin && visionFromInput(input)) || (await deps.callVision(input.imageBase64));
  const layout = buildLayout(vision);
  const ctx = { branchCode: branch.code, shiftDate: input.shiftDate, shift: input.shift, now };
  const parsed = docType === 'eos' ? parseEos(layout, ctx, config) : parseDeposit(layout, ctx, config);
  for (const ci of input.clientQuality?.issues ?? []) {
    parsed.issues.push({ ...ci, code: `photo_${ci.code}`, severity: ci.severity === 'retake' ? 'warning' : ci.severity });
  }

  let fingerprints = [];
  let blockingDuplicate = null;
  if (docType === 'deposit' && parsed.amount) {
    fingerprints = depositFingerprints(parsed);
    parsed.duplicates = await deps.findDuplicateSlips({ sha256: sha, fingerprints, dhash: base.image_dhash, recordKey });
    for (const d of parsed.duplicates) {
      parsed.issues.push(
        d.severity === 'block'
          ? issue('duplicate_slip', 'review', `This deposit slip (${d.type.replace('_', ' ')}) was already submitted for ${d.otherRecordKey}.`)
          : issue('similar_slip', 'review', `This photo looks very similar to a slip submitted for ${d.otherRecordKey}.`),
      );
    }
    blockingDuplicate = parsed.duplicates.find((d) => d.severity === 'block') ?? null;
  }
  parsed.outcome = outcomeOf(parsed.issues);
  const result = summarise(parsed);
  const ocrRows = layout.rows.map((r) => r.text);
  Object.assign(base, {
    ocr: vision,
    result,
    amount: docType === 'eos' ? parsed.expectedDepositCentavos : parsed.amount?.centavos ?? null,
    bank_id: parsed.bank?.id ?? null,
    deposit_date: parsed.depositDate ?? null,
    deposit_time: parsed.depositTime ?? null,
    reference: parsed.reference ?? null,
    fingerprints: fingerprints.map((f) => f.key),
  });

  if (parsed.outcome === 'retake') {
    await deps.insertSubmission({ ...base, record_id: null, state: 'rejected' });
    return { outcome: 'retake', issues: parsed.issues, parsed: result, ocrRows, submissionId: subId };
  }

  // ── Link to the one shift record for branch + date + shift ──
  const record = await deps.getOrCreateRecord(branch.id, input.shiftDate, input.shift);
  const existing = await deps.activeSubmission(record.id, docType);
  if (existing && !input.replace) {
    await deps.insertSubmission({ ...base, record_id: record.id, state: 'duplicate_attempt' });
    const msg = `A ${docType === 'eos' ? 'report' : 'deposit slip'} is already on file for ${recordKey}. Ask an administrator if it needs correcting.`;
    return { outcome: 'duplicate_submission', issues: [...parsed.issues, issue('already_submitted', 'review', msg)], parsed: result, ocrRows, submissionId: subId };
  }
  if (existing && input.replace) await deps.supersede(existing.id, user.id);

  const state = blockingDuplicate ? 'duplicate' : parsed.outcome === 'accepted' ? 'accepted' : 'review';
  try {
    await deps.insertSubmission({ ...base, record_id: record.id, state });
  } catch (e) {
    if (e?.code !== '23505') throw e;
    // Unique index: someone else's submission for this shift (or this slip) landed first.
    await deps.insertSubmission({ ...base, record_id: record.id, state: 'duplicate_attempt' });
    return { outcome: 'duplicate_submission', issues: [...parsed.issues, issue('already_submitted', 'review', `Another submission for ${recordKey} was saved at the same moment.`)], parsed: result, ocrRows, submissionId: subId };
  }

  // ── Reconcile with the other document ──
  const eos = docType === 'eos' && state !== 'duplicate' ? { result } : await deps.activeSubmission(record.id, 'eos');
  const dep = docType === 'deposit' ? { result } : await deps.activeSubmission(record.id, 'deposit');
  const rec = reconcile({
    branchCode: branch.code,
    shiftDate: input.shiftDate,
    shift: input.shift,
    report: eos?.result ?? null,
    deposit: dep?.result ?? null,
    config,
    now,
  });
  await deps.updateRecord(record.id, {
    expected_deposit: rec.expectedCentavos,
    actual_deposit: state === 'duplicate' ? null : rec.actualCentavos, // a reused slip is not a deposit for this shift
    status: rec.status,
    deadline: rec.deadline,
    notes: rec.notes,
  });
  return { outcome: state === 'duplicate' ? 'review' : parsed.outcome, issues: parsed.issues, parsed: result, ocrRows, reconciliation: rec, recordId: record.id, submissionId: subId };
}
