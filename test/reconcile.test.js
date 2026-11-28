import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcile, depositDeadline, STATUS } from '../src/lib/reconcile.js';
import { findDuplicates, depositFingerprints, dHash, hamming } from '../src/lib/duplicates.js';
import { assessImage } from '../src/lib/quality.js';
import { config } from './helpers.js';

const base = { branchCode: 'T3', shiftDate: '2026-11-27', shift: 'PM', config };
const report = { outcome: 'accepted', expectedDepositCentavos: 510000 };
const deposit = (centavos, extra = {}) => ({ outcome: 'accepted', amount: { centavos }, depositDate: '2026-11-28', issues: [], ...extra });

test('deadline skips Sundays and holidays', () => {
  assert.equal(depositDeadline('2026-11-27', 'PM', 'T3', config).date, '2026-11-28'); // Fri PM -> Sat
  assert.equal(depositDeadline('2026-11-28', 'PM', 'T3', config).date, '2026-12-01'); // Sat PM -> skip Sun + Nov 30 holiday
  assert.equal(depositDeadline('2026-11-27', 'AM', 'T3', config).date, '2026-11-27'); // AM same day
  assert.equal(depositDeadline('2026-11-29', 'AM', 'T3', config).date, '2026-12-01'); // AM on a closed Sunday -> next open day
});

test('reconciliation statuses', () => {
  const now = new Date('2026-11-28T02:00:00Z'); // Sat 10:00 Manila
  assert.equal(reconcile({ ...base, report: null, deposit: null, now }).status, STATUS.AWAITING_EOS);
  assert.equal(reconcile({ ...base, report, deposit: null, now }).status, STATUS.AWAITING_DEPOSIT);
  assert.equal(reconcile({ ...base, report, deposit: null, now: new Date('2026-11-28T08:00:00Z') }).status, STATUS.OVERDUE); // Sat 16:00
  const matched = reconcile({ ...base, report, deposit: deposit(510000), now });
  assert.equal(matched.status, STATUS.MATCHED);
  assert.equal(matched.differenceCentavos, 0);
  const short = reconcile({ ...base, report, deposit: deposit(500000), now });
  assert.equal(short.status, STATUS.DISCREPANCY);
  assert.equal(short.differenceCentavos, -10000);
  assert.equal(reconcile({ ...base, report: { outcome: 'review', expectedDepositCentavos: 510000 }, deposit: deposit(510000), now }).status, STATUS.OCR_VERIFY);
  assert.equal(reconcile({ ...base, report, deposit: deposit(510000, { outcome: 'review' }), now }).status, STATUS.OCR_VERIFY);
  assert.equal(reconcile({ ...base, report, deposit: deposit(510000, { issues: [{ code: 'account_not_authorised' }] }), now }).status, STATUS.WRONG_ACCOUNT);
  assert.equal(reconcile({ ...base, report, deposit: deposit(510000, { duplicates: [{ severity: 'block' }] }), now }).status, STATUS.DUPLICATE);
});

test('duplicate slips across shifts are detected; same amount alone is not a duplicate', () => {
  const slip = { bank: { id: 'BDO' }, reference: null, depositDate: '2026-11-28', depositTime: '11:55:21', amount: { centavos: 510000 } };
  const index = [{ recordKey: 'T3|2026-11-27|PM', sha256: 'aaa', dhash: '0f0f0f0f0f0f0f0f', fingerprints: depositFingerprints(slip), runId: 'r1' }];
  const sameImage = findDuplicates({ recordKey: 'T1|2026-11-27|PM', sha256: 'aaa', dhash: null, fingerprints: [] }, index);
  assert.equal(sameImage[0].type, 'exact_image');
  const retaken = findDuplicates({ recordKey: 'T3|2026-11-28|AM', sha256: 'bbb', dhash: 'ffffffffffffffff', fingerprints: depositFingerprints(slip) }, index);
  assert.equal(retaken[0].type, 'same_validation');
  const sameAmountOtherTime = { ...slip, depositTime: '14:02:10' };
  assert.equal(findDuplicates({ recordKey: 'T1|2026-11-27|PM', sha256: 'ccc', dhash: 'ffffffffffffffff', fingerprints: depositFingerprints(sameAmountOtherTime) }, index).length, 0);
  const similar = findDuplicates({ recordKey: 'T1|2026-11-27|PM', sha256: 'ddd', dhash: '0f0f0f0f0f0f0f0e', fingerprints: [] }, index);
  assert.equal(similar[0].severity, 'review');
});

test('image quality: blur and darkness are rejected before OCR', () => {
  const w = 400, h = 300;
  const make = (fn) => {
    const px = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const v = fn(x, y);
      px.set([v, v, v, 255], (y * w + x) * 4);
    }
    return px;
  };
  const t = config.imageQuality;
  const orig = { width: 1600, height: 1200 };
  // Sharp "text": thin dark strokes on light paper, with a darker table margin.
  const sharp = make((x, y) => (x < 20 || y < 20 || x > w - 20 || y > h - 20 ? 90 : (y % 12 < 2 && x % 7 < 4 ? 30 : 220)));
  assert.equal(assessImage(sharp, w, h, orig, t).verdict, 'ok');
  const flat = make(() => 200);
  assert.ok(assessImage(flat, w, h, orig, t).issues.some((i) => i.code === 'blurry'));
  const dark = make((x, y) => (y % 12 < 2 && x % 7 < 4 ? 5 : 30));
  assert.ok(assessImage(dark, w, h, orig, t).issues.some((i) => i.code === 'too_dark'));
  assert.equal(assessImage(sharp, w, h, { width: 640, height: 480 }, t).verdict, 'reject');
  const g = new Float32Array(w * h).map((_, i) => i % w);
  assert.equal(dHash(g, w, h).length, 16);
  assert.equal(hamming('ff', '0f'), 4);
});
