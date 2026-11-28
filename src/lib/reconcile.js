// Links an end-of-shift report and a deposit slip for one
// branch + shift date + shift, and decides the reconciliation status.
// A "matched" status is documentary reconciliation only: it does not prove
// the funds reached the bank account (that needs a bank statement import).

import { addDays } from './dates.js';
import { formatPeso } from './amounts.js';

export const STATUS = {
  AWAITING_EOS: 'awaiting_eos_report',
  AWAITING_DEPOSIT: 'awaiting_deposit_slip',
  MATCHED: 'matched',
  DISCREPANCY: 'amount_discrepancy',
  WRONG_ACCOUNT: 'incorrect_bank_account',
  OCR_VERIFY: 'ocr_verification_required',
  DUPLICATE: 'duplicate_submission_detected',
  OVERDUE: 'overdue_deposit',
  MANUAL: 'manually_reviewed', // set by an administrator (Phase 2)
  CORRECTION: 'correction_required', // set by an administrator (Phase 2)
};

export const STATUS_LABELS = {
  awaiting_eos_report: 'Awaiting end-of-shift report',
  awaiting_deposit_slip: 'Awaiting deposit slip',
  matched: 'Matched',
  amount_discrepancy: 'Amount discrepancy',
  incorrect_bank_account: 'Incorrect bank account',
  ocr_verification_required: 'OCR verification required',
  duplicate_submission_detected: 'Duplicate submission detected',
  overdue_deposit: 'Overdue deposit',
  manually_reviewed: 'Manually reviewed',
  correction_required: 'Correction required',
};

function isBankDay(isoDate, schedule) {
  const weekday = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  return !schedule.closedWeekdays.includes(weekday) && !schedule.holidays.includes(isoDate);
}

/**
 * Deposit deadline for a shift: the Nth bank business day after the shift
 * date, at the cut-off time (Manila). Returns { date, deadline: Date }.
 * Branch-specific schedules override the default.
 */
export function depositDeadline(shiftDate, shiftCode, branchCode, config) {
  const base = config.depositSchedule;
  const schedule = { ...base, ...(base.branchOverrides?.[branchCode] ?? {}) };
  let n = schedule.businessDaysAfterShift[shiftCode] ?? schedule.businessDaysAfterShift.default ?? 1;
  let d = shiftDate;
  if (n === 0 && !isBankDay(d, schedule)) n = 1; // same-day deposit impossible on a closed day
  while (n > 0) {
    d = addDays(d, 1);
    if (isBankDay(d, schedule)) n--;
  }
  return { date: d, deadline: new Date(`${d}T${schedule.cutoffTime}:00+08:00`) };
}

/**
 * report/deposit: stored parse results (or null). deposit.duplicates: list.
 * Returns { status, label, expectedCentavos, actualCentavos, differenceCentavos, deadline, notes }.
 */
export function reconcile({ branchCode, shiftDate, shift, report, deposit, config, now = new Date() }) {
  const notes = [];
  const expected = report?.expectedDepositCentavos ?? null;
  const actual = deposit?.amount?.centavos ?? null;
  const { date: deadlineDate, deadline } = depositDeadline(shiftDate, shift, branchCode, config);
  const out = (status) => ({
    status,
    label: STATUS_LABELS[status],
    expectedCentavos: expected,
    actualCentavos: actual,
    differenceCentavos: expected != null && actual != null ? actual - expected : null,
    deadline: deadline.toISOString(),
    deadlineDate,
    notes,
  });

  if (deposit?.duplicates?.some((d) => d.severity === 'block')) {
    notes.push('This deposit slip appears to have been submitted for another shift.');
    return out(STATUS.DUPLICATE);
  }
  if (!report) return out(STATUS.AWAITING_EOS);
  if (report.outcome !== 'accepted' || expected == null) {
    notes.push('End-of-shift report needs verification before reconciliation.');
    return out(STATUS.OCR_VERIFY);
  }
  if (!deposit) {
    if (now > deadline) {
      notes.push(`Deposit was due by ${deadlineDate} ${config.depositSchedule.cutoffTime}.`);
      return out(STATUS.OVERDUE);
    }
    return out(STATUS.AWAITING_DEPOSIT);
  }
  if (deposit.issues?.some((i) => ['account_not_authorised', 'wrong_bank_for_shift'].includes(i.code))) return out(STATUS.WRONG_ACCOUNT);
  if (deposit.outcome !== 'accepted' || actual == null) {
    notes.push('Deposit slip needs verification before reconciliation.');
    return out(STATUS.OCR_VERIFY);
  }
  const diff = actual - expected;
  if (Math.abs(diff) > config.reconciliation.toleranceCentavos) {
    notes.push(`Deposit is ${diff < 0 ? 'short' : 'over'} by ${formatPeso(Math.abs(diff))}.`);
    return out(STATUS.DISCREPANCY);
  }
  if (deposit.depositDate && deposit.depositDate > deadlineDate) notes.push(`Matched, but deposited after the deadline (${deadlineDate}).`);
  return out(STATUS.MATCHED);
}
