import { test } from 'node:test';
import assert from 'node:assert/strict';
import { processSubmission } from '../src/backend/processSubmission.js';
import { buildConfig } from '../src/lib/configBuilder.js';
import { hamming } from '../src/lib/duplicates.js';
import { config as pocConfig } from './helpers.js';

// ── Database rows equivalent to the seed migration ──
const B = { CP360: 'b-cp360', T3: 'b-t3' };
function rows() {
  const { holidays, ...schedule } = pocConfig.depositSchedule;
  return {
    settings: ['eos', 'deposit', 'reconciliation', 'imageQuality', 'duplicates', 'bankFormats', 'dateOrder'].map((key) => ({ key, value: pocConfig[key] }))
      .concat([{ key: 'depositSchedule', value: schedule }]),
    branches: [{ id: B.CP360, code: 'CP360', name: 'Cart CP360', active: true }, { id: B.T3, code: 'T3', name: 'Cart T3', active: true }],
    shifts: [{ code: 'AM', name: 'AM shift', active: true }, { code: 'PM', name: 'PM shift', active: true }],
    holidays: holidays.map((d) => ({ holiday_date: d })),
    bankFormats: pocConfig.banks.banks.map(({ id, name, calibrated, ...rules }) => ({ id, name, rules, calibrated, updated_at: 'v1' })),
    bankAccounts: [
      { id: 'acct-secb', bank_id: 'SECURITY_BANK', account_number: '1111111111111', holder: 'SB Co Cafe Corp', active: true },
      { id: 'acct-bdo', bank_id: 'BDO', account_number: '222222222222', holder: 'BDO Fri', active: true },
    ],
    assignments: [
      { bank_account_id: 'acct-secb', branch_id: null, shift_weekdays: [6, 0, 1, 2, 3, 4], active: true },
      { bank_account_id: 'acct-bdo', branch_id: null, shift_weekdays: [5], active: true },
    ],
  };
}

/** In-memory stand-in for the Supabase-backed deps, with the same unique rules as the database. */
function fakeDeps({ visionText }) {
  const db = { records: [], submissions: [], samples: [], images: {}, visionCalls: 0 };
  const profiles = { admin: { role: 'admin', active: true }, cartT3: { role: 'cart', active: true }, cartCP: { role: 'cart', active: true } };
  const access = { cartT3: [B.T3], cartCP: [B.CP360] };
  const active = (s) => ['accepted', 'review'].includes(s.state);
  let n = 0;
  const deps = {
    loadConfig: async () => buildConfig(rows()),
    getProfile: async (id) => profiles[id] ?? null,
    userHasBranch: async (id, b) => (access[id] ?? []).includes(b),
    callVision: async () => {
      db.visionCalls++;
      return { responses: [{ fullTextAnnotation: { text: visionText.shift() } }] };
    },
    putImage: async (path, b64) => {
      db.images[path] = b64;
    },
    sha256: async (b64) => `sha-${b64}`,
    findDuplicateSlips: async ({ sha256, fingerprints, dhash, recordKey }) => {
      const hits = [];
      for (const s of db.submissions.filter((x) => x.doc_type === 'deposit' && active(x))) {
        const rec = db.records.find((r) => r.id === s.record_id);
        const key = `${rec.code}|${rec.shift_date}|${rec.shift_code}`;
        if (key === recordKey) continue;
        if (sha256 && s.image_sha256 === sha256) hits.push({ type: 'exact_image', severity: 'block', otherRecordKey: key });
        else if (fingerprints.some((f) => s.fingerprints.includes(f.key))) hits.push({ type: 'same_validation', severity: 'block', otherRecordKey: key });
        else if (dhash && hamming(dhash, s.image_dhash) <= 4) hits.push({ type: 'similar_image', severity: 'review', otherRecordKey: key });
      }
      return hits;
    },
    getOrCreateRecord: async (branchId, date, shift) => {
      let r = db.records.find((x) => x.branch_id === branchId && x.shift_date === date && x.shift_code === shift);
      if (!r) db.records.push((r = { id: `r${++n}`, branch_id: branchId, code: branchId === B.T3 ? 'T3' : 'CP360', shift_date: date, shift_code: shift }));
      return r;
    },
    activeSubmission: async (recordId, docType) => db.submissions.find((s) => s.record_id === recordId && s.doc_type === docType && active(s)) ?? null,
    insertSubmission: async (row) => {
      if (active(row) && db.submissions.some((s) => active(s) && s.record_id === row.record_id && s.doc_type === row.doc_type)) throw { code: '23505' };
      db.submissions.push(row);
      return row;
    },
    supersede: async (id) => {
      db.submissions.find((s) => s.id === id).state = 'superseded';
    },
    updateRecord: async (id, patch) => Object.assign(db.records.find((r) => r.id === id), patch),
    insertSample: async (row) => {
      db.samples.push(row);
      return row;
    },
    newId: () => `id${++n}`,
  };
  return { deps, db };
}

const NOW = new Date('2026-11-28T03:00:00Z'); // Sat 11:00 Manila
const EOS_CP360 = 'Cart: CP360\nDay: FriPM\nDate: 27 Nov 26\nSummary\nCash: 10,727\nGcash: 4,210\nStubs: —\nExpense: —\nTotal: 14,937';
const BDO_SLIP = 'BDO Unibank\nMachine Validation\n11/28/2026 10:55:21\nSavings Acct. Cash Deposit\nPHP 10,727.00\nCash In: 10,727.00\nHost accepted';
const sub = (user, kind, extra = {}) => ({ user: { id: user }, input: { kind, branchId: B.CP360, shiftDate: '2026-11-27', shift: 'PM', imageBase64: `img-${kind}-${Math.random()}`, clientQuality: { verdict: 'ok', issues: [] }, ...extra }, now: NOW });

test('cart submits report then slip: linked into one record and matched', async () => {
  const { deps, db } = fakeDeps({ visionText: [EOS_CP360, BDO_SLIP] });
  const r1 = await processSubmission({ ...sub('cartCP', 'eos'), deps });
  assert.equal(r1.outcome, 'accepted', JSON.stringify(r1.issues));
  assert.equal(r1.reconciliation.status, 'awaiting_deposit_slip');
  const r2 = await processSubmission({ ...sub('cartCP', 'deposit'), deps });
  assert.equal(r2.reconciliation.status, 'matched');
  assert.equal(db.records.length, 1);
  assert.equal(db.records[0].expected_deposit, 1072700);
  assert.equal(db.records[0].actual_deposit, 1072700);
  assert.equal(Object.keys(db.images).length, 2); // originals preserved
});

test('cart cannot submit for a branch it is not assigned to', async () => {
  const { deps } = fakeDeps({ visionText: [EOS_CP360] });
  await assert.rejects(processSubmission({ ...sub('cartT3', 'eos'), deps }), /not authorised for branch CP360/);
});

test('photo rejected on the phone: no OCR cost, kept as rejected, slot stays free', async () => {
  const { deps, db } = fakeDeps({ visionText: [EOS_CP360] });
  const bad = sub('cartCP', 'eos', { clientQuality: { verdict: 'reject', issues: [{ code: 'blurry', severity: 'retake', message: 'blurry' }] } });
  const r = await processSubmission({ ...bad, deps });
  assert.equal(r.outcome, 'retake');
  assert.equal(db.visionCalls, 0);
  assert.equal(db.submissions[0].state, 'rejected');
  assert.equal(db.records.length, 0);
  const ok = await processSubmission({ ...sub('cartCP', 'eos'), deps });
  assert.equal(ok.outcome, 'accepted');
});

test('second report for the same shift is refused but recorded as an attempt', async () => {
  const { deps, db } = fakeDeps({ visionText: [EOS_CP360, EOS_CP360] });
  await processSubmission({ ...sub('cartCP', 'eos'), deps });
  const r = await processSubmission({ ...sub('cartCP', 'eos'), deps });
  assert.equal(r.outcome, 'duplicate_submission');
  assert.deepEqual(db.submissions.map((s) => s.state), ['accepted', 'duplicate_attempt']);
});

test('admin replacement supersedes the old report and keeps it', async () => {
  const { deps, db } = fakeDeps({ visionText: [EOS_CP360] });
  await processSubmission({ ...sub('cartCP', 'eos'), deps });
  const r = await processSubmission({ ...sub('admin', 'eos', { imageBase64: null, ocrText: EOS_CP360.replace('10,727', '10,727'), replace: true }), deps });
  assert.equal(r.outcome, 'accepted');
  assert.deepEqual(db.submissions.map((s) => s.state), ['superseded', 'accepted']);
});

test('same deposit slip reused for another shift is flagged as duplicate', async () => {
  const { deps, db } = fakeDeps({ visionText: [BDO_SLIP, BDO_SLIP] });
  await processSubmission({ ...sub('cartCP', 'deposit'), deps });
  const again = sub('cartCP', 'deposit');
  again.input.shiftDate = '2026-11-20'; // a different Friday
  const r = await processSubmission({ ...again, deps });
  assert.equal(r.reconciliation.status, 'duplicate_submission_detected');
  assert.equal(db.submissions[1].state, 'duplicate');
  assert.equal(db.records[1].actual_deposit, null);
});

test('simultaneous submissions: database unique rule wins, second becomes an attempt', async () => {
  const { deps, db } = fakeDeps({ visionText: [EOS_CP360, EOS_CP360] });
  const origActive = deps.activeSubmission;
  deps.activeSubmission = async () => null; // both requests checked before either saved
  await processSubmission({ ...sub('cartCP', 'eos'), deps });
  const r = await processSubmission({ ...sub('cartCP', 'eos'), deps });
  deps.activeSubmission = origActive;
  assert.equal(r.outcome, 'duplicate_submission');
  assert.equal(db.submissions.filter((s) => s.state === 'accepted').length, 1);
});

test('input validation: future dates, unknown shift, missing photo, inactive user', async () => {
  const { deps } = fakeDeps({ visionText: [] });
  await assert.rejects(processSubmission({ ...sub('cartCP', 'eos', { shiftDate: '2026-12-01' }), deps }), /future/);
  await assert.rejects(processSubmission({ ...sub('cartCP', 'eos', { shift: 'XX' }), deps }), /Unknown shift/);
  await assert.rejects(processSubmission({ ...sub('cartCP', 'eos', { imageBase64: null, ocrText: 'x' }), deps }), /photo is required/);
  await assert.rejects(processSubmission({ ...sub('nobody', 'eos'), deps }), /not active/);
  await assert.rejects(processSubmission({ ...sub('cartCP', 'eos', { replace: true }), deps }), /Only administrators/);
});

test('samples: admins only, OCR stored with parsed result', async () => {
  const { deps, db } = fakeDeps({ visionText: [BDO_SLIP] });
  await assert.rejects(processSubmission({ user: { id: 'cartCP' }, input: { kind: 'sample', imageBase64: 'x', sample: { kind: 'deposit' } }, deps }), /Only administrators/);
  const r = await processSubmission({ user: { id: 'admin' }, input: { kind: 'sample', imageBase64: 'x', sample: { kind: 'deposit', label: 'BDO clear' } }, deps });
  assert.equal(r.sample.bank_id, 'BDO');
  assert.equal(db.samples[0].result.amount.centavos, 1072700);
});

test('config built from database rows applies the weekday account schedule', () => {
  const cfg = buildConfig(rows());
  assert.deepEqual(cfg.bankAccounts.map((a) => [a.bank, a.shiftWeekdays.join(',')]), [['SECURITY_BANK', 'sat,sun,mon,tue,wed,thu'], ['BDO', 'fri']]);
  assert.equal(cfg.depositSchedule.holidays.length, 7);
  assert.ok(cfg.bankRules.BDO.calibrated);
});
