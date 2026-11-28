// Bank-specific deposit slip formats, stored as data (config/banks.json) so
// they can be added or changed from the app without code changes.
//
// Each format lists plain phrases (case-insensitive, flexible spacing) or
// 're:<regular expression>':
//   detect           - text identifying the bank
//   validationBlock  - printed text marking the machine-validation area
//   primary          - labels whose following amount IS the machine-validated amount
//   secondary        - other printed labels in the validation area, used as a cross-check
//   confirmations    - text that must appear for an accepted transaction
//   requireCrossCheck- need a secondary reading that agrees before auto-accepting
//   calibrated       - false until tested on real slips; uncalibrated banks always
//                      go to manual review
//
// Handwritten staff annotations are ignored because only amounts that follow a
// printed anchor are used.

import { labelRegex } from './layout.js';

export function phraseRegex(phrase) {
  if (phrase.startsWith('re:')) return new RegExp(phrase.slice(3), 'i');
  const re = labelRegex(phrase);
  return new RegExp(re.source, 'i');
}

/** Validate an edited format. Returns a list of error messages (empty = valid). */
export function validateBankFormat(b) {
  const errors = [];
  if (!/^[A-Z0-9_]{2,30}$/.test(b.id ?? '')) errors.push('ID must be 2–30 capital letters, digits or underscores.');
  if (!String(b.name ?? '').trim()) errors.push('Name is required.');
  if (!b.detect?.length) errors.push('At least one "detect" phrase is required.');
  for (const key of ['detect', 'validationBlock', 'primary', 'secondary', 'confirmations']) {
    if (!Array.isArray(b[key] ?? [])) errors.push(`${key} must be a list.`);
    for (const p of b[key] ?? []) {
      try {
        phraseRegex(p);
      } catch (e) {
        errors.push(`${key}: invalid pattern "${p}" (${e.message})`);
      }
    }
  }
  if (b.calibrated && !b.primary?.length) errors.push('A calibrated format needs at least one machine-validated amount label.');
  return errors;
}

export function compileBank(b) {
  const list = (k) => (b[k] ?? []).map(phraseRegex);
  return {
    id: b.id,
    name: b.name,
    detect: list('detect'),
    validationBlock: list('validationBlock'),
    primary: list('primary'),
    secondary: list('secondary'),
    confirmations: list('confirmations'),
    confirmationPhrases: b.confirmations ?? [],
    requireCrossCheck: b.requireCrossCheck !== false,
    calibrated: Boolean(b.calibrated),
  };
}

export function compileBanks(banksJson) {
  return Object.fromEntries(banksJson.banks.map((b) => [b.id, compileBank(b)]));
}

export function detectBank(text, bankRules) {
  const scores = Object.values(bankRules)
    .map((r) => ({ id: r.id, score: r.detect.reduce((n, re) => n + (re.test(text) ? 1 : 0), 0) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  return { bankId: scores[0]?.id ?? null, candidates: scores.map((s) => s.id) };
}
