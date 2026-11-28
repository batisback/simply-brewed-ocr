import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLayout } from '../src/lib/layout.js';
import { parseEos } from '../src/lib/eos.js';
import { parseDeposit, accountMatches } from '../src/lib/deposit.js';
import { findDates, findTimes, findShiftMarkers } from '../src/lib/dates.js';
import { fakeVision, config, T3_EOS_ROWS, BDO_SLIP_ROWS, ctxT3 } from './helpers.js';

const textLayout = (text) => buildLayout({ responses: [{ fullTextAnnotation: { text } }] });

test('dates, times and shift markers', () => {
  assert.deepEqual(findDates('Nov 27, 2026').map((d) => d.iso), ['2026-11-27']);
  assert.deepEqual(findDates('11/28/2026').map((d) => d.iso), ['2026-11-28']);
  assert.deepEqual(findDates('28NOV2026').map((d) => d.iso), ['2026-11-28']);
  assert.deepEqual(findDates('27 Nov', { defaultYear: 2026 }).map((d) => d.iso), ['2026-11-27']);
  assert.equal(findDates('03/04/2026')[0].ambiguousOrder, true);
  assert.equal(findDates('5,100.00').length, 0);
  assert.equal(findTimes('11:55:21')[0].time, '11:55:21');
  assert.equal(findTimes('3:05 PM')[0].time, '15:05:00');
  assert.equal(findTimes('PHP 5.100.00').length, 0);
  assert.deepEqual(findShiftMarkers('T3 FriPM')[0], { shift: 'PM', weekday: 'fri', raw: 'FriPM' });
});

test('layout rebuilds rows even when Vision lists columns separately and the page is skewed', () => {
  const layout = buildLayout(fakeVision(T3_EOS_ROWS, { columnFirst: true, angleDeg: 4 }));
  assert.equal(layout.source, 'geometry');
  assert.ok(layout.rows.some((r) => r.text === 'Cash 5,100'));
  assert.ok(layout.rows.some((r) => r.text === 'GCash 3,903'));
});

test('T3 sample end-of-shift report is accepted with the right figures', () => {
  const r = parseEos(buildLayout(fakeVision(T3_EOS_ROWS, { columnFirst: true })), ctxT3, config);
  assert.equal(r.fields.cash.centavos, 510000);
  assert.equal(r.fields.gcash.centavos, 390300);
  assert.equal(r.fields.expenses.centavos, 8500);
  assert.equal(r.fields.totalSales.centavos, 908800);
  assert.equal(r.math.balanced, true);
  assert.equal(r.expectedDepositCentavos, 510000);
  assert.equal(r.outcome, 'accepted', JSON.stringify(r.issues));
});

test('end-of-shift report: arithmetic error goes to review', () => {
  const r = parseEos(textLayout('T3 FriPM Nov 27, 2026\nCash 5,100\nGCash 3,903\nExpenses 85\nTotal 9,188'), ctxT3, config);
  assert.equal(r.outcome, 'review');
  assert.ok(r.issues.some((i) => i.code === 'math_mismatch'));
});

test('end-of-shift report: wrong branch, date and shift selections are flagged', () => {
  const r = parseEos(textLayout('T1 FriAM Nov 26, 2026\nCash 5,100\nGCash 3,903\nExpenses 85\nTotal 9,088'), ctxT3, config);
  const codes = r.issues.map((i) => i.code);
  assert.ok(codes.includes('branch_mismatch'));
  assert.ok(codes.includes('shift_mismatch'));
  assert.ok(codes.includes('date_mismatch'));
  assert.equal(r.outcome, 'review');
});

test('end-of-shift report: weekday that contradicts the date is flagged', () => {
  const r = parseEos(textLayout('T3 ThuPM Nov 27, 2026\nCash 5,100\nGCash 3,903\nExpenses 85\nTotal 9,088'), ctxT3, config);
  assert.ok(r.issues.some((i) => i.code === 'weekday_mismatch'));
});

test('end-of-shift report: missing field and unreadable photo', () => {
  const r = parseEos(textLayout('T3 FriPM Nov 27, 2026\nCash 5,100\nTotal 9,088'), ctxT3, config);
  assert.equal(r.outcome, 'review');
  assert.ok(r.issues.some((i) => i.code === 'missing_field' && i.field === 'gcash'));
  assert.equal(parseEos(textLayout('blurry nonsense'), ctxT3, config).outcome, 'retake');
  assert.equal(parseEos(textLayout(''), ctxT3, config).outcome, 'retake');
});

test('end-of-shift report: corrected characters are accepted only when totals balance', () => {
  const ok = parseEos(textLayout('T3 FriPM Nov 27, 2026\nCash 5,1OO\nGCash 3,903\nExpenses 85\nTotal 9,088'), ctxT3, config);
  assert.equal(ok.fields.cash.status, 'unverified');
  assert.equal(ok.outcome, 'accepted');
  const bad = parseEos(textLayout('T3 FriPM Nov 27, 2026\nCash 5,1OO\nGCash 3,903\nExpenses 85\nTotal 9,000'), ctxT3, config);
  assert.ok(bad.issues.some((i) => i.code === 'unverified_field'));
});

test('BDO sample slip: amount from machine validation, not handwriting', () => {
  const r = parseDeposit(buildLayout(fakeVision(BDO_SLIP_ROWS)), ctxT3, config);
  assert.equal(r.bank.id, 'BDO');
  assert.equal(r.amount.centavos, 510000);
  assert.equal(r.amount.status, 'ok');
  assert.equal(r.amount.primary.length, 1);
  assert.equal(r.amount.secondary.length, 1);
  assert.equal(r.depositDate, '2026-11-28');
  assert.equal(r.depositTime, '11:55:21');
  // Account not printed in this sample: a warning only (requireAccountMatch=false)
  assert.equal(r.outcome, 'accepted', JSON.stringify(r.issues));
});

test('BDO slip: disagreeing printed amounts are never auto-approved', () => {
  const rows = BDO_SLIP_ROWS.map((r) => (r[0][0] === 'PHP' ? [['PHP', 50], ['5.700.00', 110]] : r));
  const r = parseDeposit(buildLayout(fakeVision(rows)), ctxT3, config);
  assert.equal(r.amount.status, 'ambiguous');
  assert.equal(r.amount.centavos, null);
  assert.equal(r.outcome, 'review');
});

test('BDO slip: only handwriting, no validation -> retake', () => {
  const r = parseDeposit(textLayout('BDO\nDEPOSIT SLIP\nAmount 5100\nT3 FriPM'), ctxT3, config);
  assert.equal(r.amount.centavos, null);
  assert.equal(r.outcome, 'retake');
});

test('BDO slip: missing "Host accepted" or cross-check -> review', () => {
  const noHost = parseDeposit(textLayout('BDO\nMachine Validation\n11/28/2026 11:55:21\nSavings Acct. Cash Deposit\nPHP 5,100.00\nCash In: 5,100.00'), ctxT3, config);
  assert.ok(noHost.issues.some((i) => i.code === 'not_confirmed'));
  assert.equal(noHost.outcome, 'review');
  const single = parseDeposit(textLayout('BDO\nMachine Validation\n11/28/2026 11:55:21\nCash In: 5,100.00\nHost accepted'), ctxT3, config);
  assert.equal(single.amount.status, 'unverified');
  assert.equal(single.outcome, 'review');
});

test('BDO slip: deposit dated before the shift is flagged', () => {
  const r = parseDeposit(textLayout('BDO\nMachine Validation\n11/20/2026 11:55:21\nSavings Acct. Cash Deposit\nPHP 5,100.00\nCash In: 5,100.00\nHost accepted'), ctxT3, config);
  assert.ok(r.issues.some((i) => i.code === 'deposit_before_shift'));
});

test('uncalibrated banks always need manual review', () => {
  const r = parseDeposit(textLayout('Security Bank\nCash Deposit\n11/28/2026 10:01:00\nCash Dep Amt: 5,100.00\nPHP 5,100.00'), ctxT3, config);
  assert.equal(r.bank.id, 'SECURITY_BANK');
  assert.equal(r.outcome, 'review');
  assert.ok(r.issues.some((i) => i.code === 'bank_uncalibrated'));
});

test('destination account verification', () => {
  assert.equal(accountMatches('XXXXXXXX7890', '001234567890'), true);
  assert.equal(accountMatches('0012-3456-7890', '001234567890'), true);
  assert.equal(accountMatches('0012-3456-7891', '001234567890'), false);
  const cfg = { ...config, bankAccounts: [{ id: 'a', bank: 'BDO', number: '001234567890', branches: ['T1'] }] };
  const r = parseDeposit(textLayout('BDO\nMachine Validation\n11/28/2026 11:55:21\nSavings Acct. 0012-3456-7890 Cash Deposit\nPHP 5,100.00\nCash In: 5,100.00\nHost accepted'), ctxT3, cfg);
  assert.equal(r.account.matchedAccountId, 'a');
  assert.equal(r.account.authorizedForBranch, false);
  assert.ok(r.issues.some((i) => i.code === 'account_not_authorised'));
});

// ── Real template (CP360) ───────────────────────────────────────────────────
import { fakeVisionWords, CP360_EOS_WORDS, ctxCP360 } from './helpers.js';
import { reconcile, STATUS } from '../src/lib/reconcile.js';
import { validateBankFormat, compileBanks } from '../src/lib/banks.js';

test('CP360 report: figures come from the Summary box, cross-checked against Cash Count and Gcash Total', () => {
  const r = parseEos(buildLayout(fakeVisionWords(CP360_EOS_WORDS)), ctxCP360, config);
  assert.equal(r.fields.cash.centavos, 1072700);
  assert.equal(r.fields.gcash.centavos, 421000);
  assert.equal(r.fields.mealStubs.centavos, 0); // "—"
  assert.equal(r.fields.expenses.centavos, 0); // "—"
  assert.equal(r.fields.totalSales.centavos, 1493700);
  assert.equal(r.fields.cash.crossCheck.centavos, 1072700);
  assert.equal(r.fields.gcash.crossCheck.centavos, 421000);
  assert.equal(r.math.balanced, true);
  assert.equal(r.expectedDepositCentavos, 1072700);
  assert.deepEqual(r.header.branch.found, ['CP360']);
  assert.equal(r.outcome, 'accepted', JSON.stringify(r.issues));
});

test('CP360 report: Cash Count total that disagrees with the summary goes to review', () => {
  const words = CP360_EOS_WORDS.map((w) => (w[0] === 'P10,727' ? ['P10,772', ...w.slice(1)] : w));
  const r = parseEos(buildLayout(fakeVisionWords(words)), ctxCP360, config);
  assert.ok(r.issues.some((i) => i.code === 'cross_check_mismatch' && i.field === 'cash'));
  assert.equal(r.outcome, 'review');
});

test('CP360 report: unreadable summary total cannot be auto-approved', () => {
  const words = CP360_EOS_WORDS.filter((w) => w[0] !== '14,937');
  const r = parseEos(buildLayout(fakeVisionWords(words)), ctxCP360, config);
  assert.equal(r.outcome, 'review');
});

test('deposit must go to the account assigned for the shift weekday', () => {
  const bdo = 'BDO\nMachine Validation\n11/29/2026 10:00:00\nSavings Acct. Cash Deposit\nPHP 5,100.00\nCash In: 5,100.00\nHost accepted';
  const satShift = { ...ctxT3, shiftDate: '2026-11-28', now: new Date('2026-11-29T06:00:00Z') };
  const r = parseDeposit(textLayout(bdo), satShift, config); // Saturday shift must go to Security Bank
  assert.ok(r.issues.some((i) => i.code === 'wrong_bank_for_shift'));
  const rec = reconcile({ branchCode: 'T3', shiftDate: '2026-11-28', shift: 'PM', report: { outcome: 'accepted', expectedDepositCentavos: 510000 }, deposit: { ...r, outcome: 'review' }, config, now: satShift.now });
  assert.equal(rec.status, STATUS.WRONG_ACCOUNT);
  const fri = parseDeposit(textLayout(bdo.replace('11/29', '11/28')), ctxT3, config); // Friday shift -> BDO is right
  assert.ok(!fri.issues.some((i) => i.code === 'wrong_bank_for_shift'));
});

test('deposit photo that includes the end-of-shift report must be retaken', () => {
  const r = parseDeposit(textLayout('BDO\nMachine Validation\nCash In: 5,100.00\nPHP 5,100.00\nHost accepted\nCash Count\nGcash Total: 3,903'), ctxT3, config);
  assert.equal(r.outcome, 'retake');
});

test('a new bank format added as data is used without code changes', () => {
  const fmt = { id: 'NEWBANK', name: 'New Bank', detect: ['new bank'], validationBlock: ['deposit validated'], primary: ['amt deposited'], secondary: ['php'], confirmations: ['approved'], requireCrossCheck: true, calibrated: true };
  assert.deepEqual(validateBankFormat(fmt), []);
  assert.ok(validateBankFormat({ ...fmt, id: 'bad id', detect: [] }).length >= 2);
  const banks = { version: 't', banks: [...config.banks.banks, fmt] };
  const cfg = { ...config, banks, bankRules: compileBanks(banks), bankAccounts: [] };
  const r = parseDeposit(textLayout('New Bank\nDeposit validated 11/28/2026 09:15:02\nAMT DEPOSITED 5,100.00\nPHP 5,100.00\nApproved'), ctxT3, cfg);
  assert.equal(r.bank.id, 'NEWBANK');
  assert.equal(r.amount.centavos, 510000);
  assert.equal(r.amount.status, 'ok');
});
