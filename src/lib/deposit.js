// Bank deposit slip parser.
//
// IMPORTANT: this module never receives the expected deposit amount. The
// deposit amount is read only from printed machine-validation anchors, and
// only afterwards compared with the end-of-shift report (see reconcile.js).
// It must never search the photo for "a number equal to the expected cash".

import { extractAmountAfterLabel, formatPeso } from './amounts.js';
import { addDays, findDates, findTimes, manilaToday, weekdayOf } from './dates.js';
import { detectBank } from './banks.js';
import { issue, outcomeOf } from './issues.js';
import { labelRegex } from './layout.js';

function amountsAfterAnchors(rows, anchors, rowFilter = () => true) {
  const out = [];
  rows.forEach((row, ri) => {
    if (!rowFilter(ri)) return;
    for (const re of anchors) {
      const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
      for (const m of row.text.matchAll(g)) {
        const a = extractAmountAfterLabel(row.text.slice(m.index + m[0].length), { maxSkipWords: 1 });
        if (a) out.push({ ...a, anchor: m[0].trim(), rowIndex: ri, rowText: row.text, rowConf: row.minConf });
      }
    }
  });
  return out;
}

const ACCOUNT_LABEL = /\b(?:acc(?:oun)?t|acct|a\/c|sa|ca|s\/a|c\/a)\b/i;

/** Compare an OCR'd account (may contain X/* masks) with a configured account number. */
export function accountMatches(read, configured) {
  const r = read.toUpperCase().replace(/[^0-9X*•]/g, '').replace(/[*•]/g, 'X');
  const c = configured.replace(/\D/g, '');
  if (!r || !c) return false;
  if (r.length === c.length) return [...r].every((ch, i) => ch === 'X' || ch === c[i]);
  const tail = r.match(/(\d{4,})$/)?.[1];
  return Boolean(tail && r.includes('X') && c.endsWith(tail));
}

function findAccountCandidates(rows) {
  const out = [];
  rows.forEach((row) => {
    for (const m of row.text.matchAll(/(?<![\d,.:/])(?:[\dXx*•]{2,6}[-\s]?){2,6}(?![\d,.:/])/g)) {
      const core = m[0].replace(/[^\dXx*•]/g, '');
      const digits = core.replace(/\D/g, '');
      if (core.length >= 10 && core.length <= 16 && digits.length >= 4) {
        out.push({ raw: m[0].trim(), labelled: ACCOUNT_LABEL.test(row.text), rowText: row.text });
      }
    }
  });
  return out;
}

function findReference(text) {
  const m = text.match(/(?:ref(?:erence)?|trace|txn|trans(?:action)?|seq(?:uence)?|jrnl|journal|conf(?:irmation)?)\s*(?:no\.?|num(?:ber)?|#)?\s*[:.#]?\s*([A-Z0-9][A-Z0-9-]{3,})/i);
  return m ? m[1] : null;
}

/** Accounts this cart may deposit to for a given shift date (by the shift's weekday). */
export function assignedAccounts(branchCode, shiftDate, config) {
  const wd = weekdayOf(shiftDate);
  return config.bankAccounts.filter(
    (a) => a.active !== false && (a.branches === '*' || a.branches.includes(branchCode)) && (!a.shiftWeekdays || a.shiftWeekdays.includes(wd)),
  );
}

/**
 * ctx: { branchCode, shiftDate, now? }  -- deliberately no expected amount.
 */
export function parseDeposit(layout, ctx, config) {
  const issues = [];
  const rows = layout.rows;
  const text = rows.map((r) => r.text).join('\n');
  const result = { docType: 'deposit', bank: null, amount: null, depositDate: null, depositTime: null, account: null, reference: null, issues };

  if (!text.trim()) {
    issues.push(issue('no_text', 'retake', 'No text was detected. Retake the photo of the deposit slip in good light.'));
    return { ...result, outcome: 'retake' };
  }

  // 1. Identify the bank.
  const { bankId, candidates } = detectBank(text, config.bankRules);
  const rules = bankId ? config.bankRules[bankId] : null;
  result.bank = bankId ? { id: bankId, name: rules.name, calibrated: rules.calibrated, formatVersion: config.banks?.version ?? null } : null;
  if (candidates.length > 1) issues.push(issue('bank_ambiguous', 'review', `Several banks detected: ${candidates.join(', ')}.`));
  if (!rules) {
    issues.push(issue('bank_not_recognised', 'retake', 'Bank not recognised. Make sure the whole deposit slip, including the bank name and machine validation, is in the photo.'));
    return { ...result, outcome: outcomeOf(issues) };
  }
  if (!rules.primary.length) {
    issues.push(issue('bank_unsupported', 'review', `${rules.name} slips have no extraction rules yet; manual review required.`));
    return { ...result, outcome: outcomeOf(issues) };
  }
  if (!rules.calibrated) {
    issues.push(issue('bank_uncalibrated', 'review', `${rules.name} extraction rules are not yet calibrated with real slips; manual review required.`));
  }

  // 2. Locate the machine-validation block.
  const blockRows = rows.map((r, i) => (rules.validationBlock.some((re) => re.test(r.text)) ? i : -1)).filter((i) => i >= 0);
  const lo = blockRows.length ? Math.max(0, Math.min(...blockRows) - 2) : -1;
  const hi = blockRows.length ? Math.min(rows.length - 1, Math.max(...blockRows) + 3) : -2;
  const inBlock = (i) => i >= lo && i <= hi;

  // 3. Extract amounts independently from printed anchors only.
  const primary = amountsAfterAnchors(rows, rules.primary);
  const primaryRows = new Set(primary.map((p) => p.rowIndex));
  const secondary = amountsAfterAnchors(rows, rules.secondary, (i) => inBlock(i) && !primaryRows.has(i));
  const all = [...primary, ...secondary];
  const values = [...new Set(all.filter((a) => a.centavos != null).map((a) => a.centavos))];
  const amount = { centavos: null, status: 'missing', primary, secondary, reason: null };
  result.amount = amount;

  if (!blockRows.length) {
    issues.push(issue('no_machine_validation', all.length ? 'review' : 'retake', 'Machine validation printing not found. Photograph the slip so the bank\'s printed validation is fully visible.'));
  }
  if (!all.length) {
    if (blockRows.length) issues.push(issue('amount_unreadable', 'retake', 'The validated deposit amount could not be read. Retake the photo closer, without glare.'));
  } else if (values.length > 1 || all.some((a) => a.centavos == null)) {
    amount.status = 'ambiguous';
    amount.reason = values.length > 1 ? `printed amounts disagree: ${values.map(formatPeso).join(' vs ')}` : 'an amount could not be interpreted';
    issues.push(issue('amount_ambiguous', 'review', `Deposit amount is ambiguous (${amount.reason}).`));
  } else {
    amount.centavos = values[0];
    const flagged = all.find((a) => a.ambiguous || a.corrected || (a.rowConf != null && a.rowConf < config.deposit.minWordConfidence));
    if (!primary.length) {
      amount.status = 'unverified';
      amount.reason = `no "${rules.name}" machine-validated amount anchor (e.g. "Cash In:") found`;
    } else if (rules.requireCrossCheck && !secondary.length) {
      amount.status = 'unverified';
      amount.reason = 'only one printed amount found; no independent cross-check';
    } else if (flagged) {
      amount.status = 'unverified';
      amount.reason = flagged.reason ?? 'low OCR confidence or corrected characters';
    } else {
      amount.status = 'ok';
    }
    if (amount.status === 'unverified') issues.push(issue('amount_unverified', 'review', `Deposit amount ${formatPeso(amount.centavos)} needs verification: ${amount.reason}.`));
  }
  if (amount.centavos != null && amount.centavos > config.deposit.maxAmountCentavos) {
    issues.push(issue('implausible_amount', 'review', `Deposit amount exceeds the configured maximum of ${formatPeso(config.deposit.maxAmountCentavos)}.`));
  }
  if (amount.centavos === 0) issues.push(issue('zero_amount', 'review', 'Deposit amount reads as zero.'));

  // 4. Transaction accepted by the bank host?
  rules.confirmations.forEach((re, i) => {
    if (!re.test(text)) issues.push(issue('not_confirmed', 'review', `Validation text "${rules.confirmationPhrases[i]}" not found; the transaction may not have been accepted.`));
  });

  // 5. Actual deposit date/time (separate from the shift date).
  const blockText = blockRows.length ? rows.slice(lo, hi + 1).map((r) => r.text).join('\n') : '';
  const year = +ctx.shiftDate.slice(0, 4);
  let dates = findDates(blockText, { order: config.dateOrder, defaultYear: year });
  if (!dates.length) dates = findDates(text, { order: config.dateOrder, defaultYear: year });
  const distinct = [...new Set(dates.map((d) => d.iso))];
  if (distinct.length === 1) {
    result.depositDate = distinct[0];
    if (dates[0].ambiguousOrder) issues.push(issue('date_order_ambiguous', 'warning', `Deposit date "${dates[0].raw}" could be day/month or month/day.`));
  } else if (distinct.length > 1) {
    issues.push(issue('deposit_date_ambiguous', 'review', `Several dates found: ${dates.map((d) => d.raw).join(', ')}.`));
  } else {
    issues.push(issue('deposit_date_missing', 'review', 'Actual deposit date not found on the validation.'));
  }
  if (result.depositDate) {
    const today = manilaToday(ctx.now);
    if (result.depositDate < ctx.shiftDate) issues.push(issue('deposit_before_shift', 'review', `Deposit date ${result.depositDate} is before the shift date ${ctx.shiftDate}.`));
    if (result.depositDate > today) issues.push(issue('deposit_in_future', 'review', `Deposit date ${result.depositDate} is in the future.`));
    if (result.depositDate > addDays(ctx.shiftDate, config.deposit.maxLagDays)) {
      issues.push(issue('deposit_lag', 'review', `Deposit made more than ${config.deposit.maxLagDays} days after the shift.`));
    }
  }
  const times = findTimes(blockText || text);
  result.depositTime = times[0]?.time ?? null;

  // 6. Destination bank and account: must be the account assigned to this
  //    cart for the SHIFT's weekday (e.g. Fri shifts -> BDO, Sat-Thu -> Security Bank).
  const assigned = assignedAccounts(ctx.branchCode, ctx.shiftDate, config);
  result.expectedAccounts = assigned.map((a) => ({ id: a.id, bank: a.bank }));
  if (assigned.length && !assigned.some((a) => a.bank === bankId)) {
    const names = [...new Set(assigned.map((a) => config.bankRules[a.bank]?.name ?? a.bank))].join(' or ');
    issues.push(issue('wrong_bank_for_shift', 'review', `${weekdayOf(ctx.shiftDate)} shifts of ${ctx.branchCode} must be deposited to ${names}, but this slip is ${rules.name}.`));
  }
  const accounts = config.bankAccounts.filter((a) => a.active !== false);
  const acctCandidates = findAccountCandidates(rows);
  let matched = null;
  for (const cand of acctCandidates) {
    matched = accounts.find((a) => accountMatches(cand.raw, a.number));
    if (matched) {
      result.account = { raw: cand.raw, matchedAccountId: matched.id, bank: matched.bank, authorizedForBranch: assigned.some((a) => a.id === matched.id) };
      break;
    }
  }
  if (!matched) {
    const labelled = acctCandidates.find((c) => c.labelled);
    result.account = labelled ? { raw: labelled.raw, matchedAccountId: null, authorizedForBranch: false } : null;
  }
  if (result.account && !result.account.authorizedForBranch) {
    issues.push(issue('account_not_authorised', 'review', `Destination account ${result.account.raw} is not the assigned account for ${ctx.branchCode} ${weekdayOf(ctx.shiftDate)} shifts.`));
  } else if (!result.account) {
    issues.push(issue('account_not_found', config.deposit.requireAccountMatch ? 'review' : 'warning', 'Destination account number not found on the slip.'));
  }
  if (result.account?.bank && result.account.bank !== bankId) {
    issues.push(issue('account_bank_mismatch', 'review', `Account belongs to ${result.account.bank} but the slip looks like ${rules.name}.`));
  }

  result.reference = findReference(text);

  // 7. End-of-shift report photographed together with the slip: its printed
  //    footer names both banks, so require a separate photo.
  if (/gcash|cash\s*count|meal\s*stubs/i.test(text)) {
    issues.push(issue('combined_photo', 'retake', 'The photo includes the end-of-shift report. Photograph the deposit slip on its own.'));
  }

  return { ...result, outcome: outcomeOf(issues) };
}
