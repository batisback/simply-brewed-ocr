// Builds the configuration object used by the parsing/reconciliation code
// from database rows, so the admin website's settings drive everything.
//
// rows = {
//   settings:     [{ key, value }]            // eos, deposit, reconciliation, depositSchedule, imageQuality, duplicates, bankFormats, dateOrder
//   branches:     [{ id, code, name, active }]
//   shifts:       [{ code, name, active }]
//   holidays:     [{ holiday_date }]
//   bankFormats:  [{ id, name, rules, calibrated, updated_at }]
//   bankAccounts: [{ id, bank_id, account_number, holder, active }]
//   assignments:  [{ bank_account_id, branch_id|null, shift_weekdays:int[]|null, active }]
// }

import { compileBanks } from './banks.js';

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export function buildConfig(rows) {
  const settings = Object.fromEntries((rows.settings ?? []).map((s) => [s.key, s.value]));
  const branches = (rows.branches ?? []).filter((b) => b.active !== false);
  const branchCode = Object.fromEntries((rows.branches ?? []).map((b) => [b.id, b.code]));

  const banks = {
    version: (rows.bankFormats ?? []).map((b) => b.updated_at ?? '').sort().pop() || 'db',
    banks: (rows.bankFormats ?? []).map((b) => ({ id: b.id, name: b.name, ...(b.rules ?? {}), calibrated: Boolean(b.calibrated) })),
  };

  // One config account entry per (account, assignment).
  const bankAccounts = [];
  for (const acct of rows.bankAccounts ?? []) {
    if (acct.active === false) continue;
    const assigns = (rows.assignments ?? []).filter((a) => a.bank_account_id === acct.id && a.active !== false);
    for (const a of assigns) {
      bankAccounts.push({
        id: acct.id,
        bank: acct.bank_id,
        number: acct.account_number,
        holder: acct.holder,
        branches: a.branch_id ? [branchCode[a.branch_id]].filter(Boolean) : '*',
        shiftWeekdays: a.shift_weekdays?.length ? a.shift_weekdays.map((d) => WEEKDAYS[d]) : undefined,
        active: true,
      });
    }
  }

  const depositSchedule = { ...(settings.depositSchedule ?? {}) };
  depositSchedule.holidays = (rows.holidays ?? []).map((h) => h.holiday_date).sort();
  depositSchedule.branchOverrides ??= {};

  return {
    dateOrder: settings.dateOrder ?? 'MDY',
    branches: branches.map((b) => ({ code: b.code, name: b.name, id: b.id })),
    shifts: (rows.shifts ?? []).filter((s) => s.active !== false).map((s) => ({ code: s.code, name: s.name })),
    bankAccounts,
    eos: settings.eos,
    deposit: settings.deposit,
    reconciliation: settings.reconciliation,
    depositSchedule,
    imageQuality: settings.imageQuality,
    duplicates: settings.duplicates ?? { dhashThreshold: 4 },
    bankFormats: settings.bankFormats ?? { minCalibrationSamples: 10 },
    banks,
    bankRules: compileBanks(banks),
  };
}

export { WEEKDAYS };
