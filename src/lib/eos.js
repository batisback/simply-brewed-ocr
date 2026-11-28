// End-of-shift report parser and validator.

import { extractAmountAfterLabel, formatPeso } from './amounts.js';
import { findDates, findShiftMarkers, weekdayOf } from './dates.js';
import { findLabelledAmounts, labelRegex, regionLayout } from './layout.js';
import { issue, outcomeOf } from './issues.js';

/** Pick a single value from candidate readings of one field. */
export function resolveField(candidates, { minConfidence = 0 } = {}) {
  const usable = candidates.filter((c) => c.centavos != null);
  const values = [...new Set(usable.map((c) => c.centavos))];
  if (!candidates.length) return { status: 'missing', centavos: null, candidates };
  if (!usable.length || candidates.some((c) => c.ambiguous && c.centavos == null)) {
    return { status: 'ambiguous', centavos: null, candidates, reason: candidates.find((c) => c.reason)?.reason ?? 'unreadable value' };
  }
  if (values.length > 1) {
    return { status: 'ambiguous', centavos: null, candidates, reason: `conflicting readings: ${values.map(formatPeso).join(' vs ')}` };
  }
  const best = usable[0];
  const ambiguous = usable.find((c) => c.ambiguous);
  if (ambiguous) return { status: 'ambiguous', centavos: best.centavos, candidates, reason: ambiguous.reason };
  const unverified = usable.some((c) => c.corrected || c.source === 'next-row' || (c.rowConf != null && c.rowConf < minConfidence));
  return {
    status: unverified ? 'unverified' : 'ok',
    centavos: best.centavos,
    raw: best.token,
    rowText: best.rowText,
    source: best.source,
    candidates,
    reason: unverified ? 'low confidence, character correction or value on next line' : null,
  };
}

function sumFormula(fields, formula) {
  let total = 0;
  const missing = [];
  for (const [sign, names] of [[1, formula.add ?? []], [-1, formula.subtract ?? []]]) {
    for (const name of names) {
      const v = fields[name]?.centavos;
      if (v == null) missing.push(name);
      else total += sign * v;
    }
  }
  return { total, missing };
}

export function headerChecks(layout, ctx, config, issues) {
  const text = layout.rows.map((r) => r.text).join('\n');
  const header = {};

  // Branch code written on the document.
  const codes = config.branches.map((b) => b.code);
  const foundCodes = codes.filter((c) => labelRegex(c).test(text));
  header.branch = { found: foundCodes };
  if (!foundCodes.length) {
    issues.push(issue('branch_not_found', 'warning', 'Branch code not found on the document.'));
  } else if (!foundCodes.includes(ctx.branchCode)) {
    issues.push(issue('branch_mismatch', 'review', `Selected branch ${ctx.branchCode} but the document shows ${foundCodes.join(', ')}.`));
  } else if (foundCodes.length > 1) {
    issues.push(issue('branch_ambiguous', 'warning', `Several branch codes appear: ${foundCodes.join(', ')}.`));
  }

  // Shift (AM/PM) and optional weekday, e.g. "FriPM".
  const markers = findShiftMarkers(text, config.shifts.map((s) => s.code));
  const shifts = [...new Set(markers.map((m) => m.shift))];
  header.shift = { found: markers.map((m) => m.raw) };
  if (!shifts.length) {
    issues.push(issue('shift_not_found', 'warning', 'Shift (AM/PM) not found on the document.'));
  } else if (!shifts.includes(ctx.shift)) {
    issues.push(issue('shift_mismatch', 'review', `Selected ${ctx.shift} shift but the document shows ${shifts.join(', ')}.`));
  } else if (shifts.length > 1) {
    issues.push(issue('shift_ambiguous', 'warning', `Both ${shifts.join(' and ')} appear on the document.`));
  }
  const expectedWeekday = weekdayOf(ctx.shiftDate);
  const weekdays = [...new Set(markers.filter((m) => m.weekday && m.shift === ctx.shift).map((m) => m.weekday))];
  if (weekdays.length && !weekdays.includes(expectedWeekday)) {
    issues.push(issue('weekday_mismatch', 'review', `Document says ${weekdays.join(', ')} but ${ctx.shiftDate} is a ${expectedWeekday}.`));
  }

  // Shift date.
  const dates = findDates(text, { order: config.dateOrder, defaultYear: +ctx.shiftDate.slice(0, 4) });
  header.date = { found: dates.map((d) => d.raw) };
  if (!dates.length) {
    issues.push(issue('date_not_found', 'warning', 'Shift date not found on the document.'));
  } else if (!dates.some((d) => d.iso === ctx.shiftDate || d.altIso === ctx.shiftDate)) {
    issues.push(issue('date_mismatch', 'review', `Selected ${ctx.shiftDate} but the document shows ${dates.map((d) => d.raw).join(', ')}.`));
  }
  return header;
}

/**
 * Parse an end-of-shift report.
 * ctx: { branchCode, shiftDate (YYYY-MM-DD), shift ('AM'|'PM') }
 */
export function parseEos(layout, ctx, config) {
  const rules = config.eos;
  const issues = [];

  if (!layout.text.trim() && !layout.rows.length) {
    issues.push(issue('no_text', 'retake', 'No text was detected. Retake the photo in good light, filling the frame with the report.'));
    return { docType: 'eos', fields: {}, header: {}, math: null, expectedDepositCentavos: null, issues, outcome: 'retake' };
  }

  // Read the figures from the report's Summary box when the template has one:
  // the same labels ("Total", "Cash") appear elsewhere on the form.
  let fieldRows = layout.rows;
  let outsideRows = layout.rows;
  if (rules.summaryRegion) {
    const summary = regionLayout(layout, rules.summaryRegion);
    if (summary.found && summary.rows.length) {
      fieldRows = summary.rows;
      outsideRows = regionLayout(layout, rules.summaryRegion, { invert: true }).rows;
    } else {
      issues.push(issue('summary_not_found', 'warning', `"${rules.summaryRegion.anchor}" box not found; reading the whole page.`));
    }
  }
  const raw = findLabelledAmounts(fieldRows, rules.fields, extractAmountAfterLabel, { dashAsZero: true });
  const fields = {};
  for (const name of Object.keys(rules.fields)) fields[name] = resolveField(raw[name], { minConfidence: rules.minWordConfidence });

  // Independent second readings elsewhere on the form (e.g. Cash Count total, Gcash Total).
  for (const cc of rules.crossChecks ?? []) {
    const f = fields[cc.field];
    let rows = outsideRows;
    if (cc.region) {
      const r = regionLayout(layout, cc.region);
      if (!r.found) continue;
      rows = r.rows;
    }
    const found = findLabelledAmounts(rows, { x: cc.labels }, extractAmountAfterLabel).x;
    const reading = resolveField(found, { minConfidence: rules.minWordConfidence });
    if (reading.centavos == null || reading.status === 'ambiguous' || f.centavos == null) continue;
    f.crossCheck = { label: cc.name, centavos: reading.centavos, rowText: reading.rowText };
    if (reading.centavos !== f.centavos) {
      issues.push(issue('cross_check_mismatch', 'review', `${rules.labels?.[cc.field] ?? cc.field} is ${formatPeso(f.centavos)} in the summary but ${formatPeso(reading.centavos)} in ${cc.name}.`, { field: cc.field }));
    } else if (f.status === 'unverified' && reading.status === 'ok') {
      f.status = 'ok'; // confirmed by an independent reading
      f.reason = `confirmed by ${cc.name}`;
    }
  }

  const foundCount = Object.values(fields).filter((f) => f.status !== 'missing').length;
  if (foundCount === 0) {
    issues.push(issue('no_financial_fields', 'retake', 'No financial fields could be read. The photo may be blurry, cropped, or not an end-of-shift report.'));
  }

  const header = headerChecks(layout, ctx, config, issues);

  for (const name of rules.requiredFields) {
    if (fields[name].status === 'missing') issues.push(issue('missing_field', 'review', `${rules.labels?.[name] ?? name} not found.`, { field: name }));
  }
  for (const [name, f] of Object.entries(fields)) {
    if (f.status === 'ambiguous') issues.push(issue('ambiguous_field', 'review', `${rules.labels?.[name] ?? name}: ${f.reason}.`, { field: name }));
  }

  // Arithmetic check using the company's accounting rule.
  const totalField = rules.totalFormula.totalField;
  const sum = sumFormula(
    Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, rules.optionalFields.includes(k) && v.status === 'missing' ? { centavos: 0 } : v])),
    rules.totalFormula,
  );
  const reported = fields[totalField]?.centavos ?? null;
  let math = null;
  if (!sum.missing.length && reported != null) {
    math = { computedCentavos: sum.total, reportedCentavos: reported, differenceCentavos: reported - sum.total, balanced: reported === sum.total };
    if (!math.balanced) {
      issues.push(issue('math_mismatch', 'review', `Figures do not add up: components total ${formatPeso(sum.total)} but report says ${formatPeso(reported)} (difference ${formatPeso(reported - sum.total)}).`));
    }
  } else if (foundCount > 0) {
    issues.push(issue('math_unchecked', 'review', `Arithmetic check not possible; missing ${[...sum.missing, ...(reported == null ? [totalField] : [])].join(', ')}.`));
  }

  // Low-confidence readings are only trusted when the arithmetic independently balances.
  for (const [name, f] of Object.entries(fields)) {
    if (f.status === 'unverified' && !math?.balanced) {
      issues.push(issue('unverified_field', 'review', `${rules.labels?.[name] ?? name} read with low confidence (${formatPeso(f.centavos)}) and the totals do not confirm it.`, { field: name }));
    }
  }

  const dep = sumFormula(fields, rules.expectedDepositFormula);
  const expectedDepositCentavos = dep.missing.length ? null : dep.total;
  if (expectedDepositCentavos != null && expectedDepositCentavos < 0) {
    issues.push(issue('negative_deposit', 'review', 'Expected deposit is negative.'));
  }
  if (Object.values(fields).some((f) => f.centavos != null && f.centavos > rules.maxAmountCentavos)) {
    issues.push(issue('implausible_amount', 'review', `An amount exceeds the configured maximum of ${formatPeso(rules.maxAmountCentavos)}.`));
  }

  return { docType: 'eos', fields, header, math, expectedDepositCentavos, issues, outcome: outcomeOf(issues) };
}
