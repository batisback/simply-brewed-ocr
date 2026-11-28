// Peso amount normalisation for OCR output.
//
// All money is handled as integer centavos to avoid floating point errors.
// The parser is deliberately strict: anything it cannot interpret with
// certainty is returned with `ambiguous: true` so callers send it to review
// instead of guessing.

// Characters OCR commonly confuses with digits.
const DIGIT_LIKE = { O: '0', o: '0', D: '0', Q: '0', I: '1', l: '1', '|': '1', i: '1', S: '5', s: '5', B: '8', Z: '2', z: '2' };

const CURRENCY_PREFIX = /^(?:PHP|Php|PhP|php|P|₱)\s*[:.]?\s*/;
const TRAILING_DASH = /(?:\s*(?:\/-|\.-|-|=|\/=|\/))+$/; // handwritten "5,100.-" or "5100/-"

/**
 * Parse one amount string such as "5.100.00", "PHP 5,100.00", "5100", "P85".
 * Returns null when there are no digits at all, otherwise
 * { raw, centavos, ambiguous, corrected, reason }.
 */
export function parseAmount(input) {
  if (input == null) return null;
  const raw = String(input);
  let s = raw.trim().replace(CURRENCY_PREFIX, '').replace(TRAILING_DASH, '').trim();
  s = s.replace(/[.,;:]+$/, '').trim(); // stray trailing punctuation, e.g. "9088."
  let corrected = false;
  let cleaned = '';
  for (const ch of s) {
    if (/[0-9.,' ]/.test(ch)) cleaned += ch;
    else if (DIGIT_LIKE[ch] !== undefined) {
      cleaned += DIGIT_LIKE[ch];
      corrected = true;
    } else {
      return { raw, centavos: null, ambiguous: true, corrected, reason: `unexpected character "${ch}"` };
    }
  }
  cleaned = cleaned.trim();
  if (!/\d/.test(cleaned)) return null;

  const result = (centavos, ambiguous = false, reason = null) => ({ raw, centavos, ambiguous, corrected, reason });

  const parts = cleaned.split(/([.,' ])/);
  const groups = parts.filter((_, i) => i % 2 === 0);
  const seps = parts.filter((_, i) => i % 2 === 1);
  if (groups.some((g) => g === '')) return result(null, true, 'repeated or misplaced separators');

  let intGroups = groups;
  let intSeps = seps;
  let decimals = '00';
  let ambiguous = false;
  let reason = null;

  if (seps.length > 0) {
    const last = groups[groups.length - 1];
    const lastSep = seps[seps.length - 1];
    if (last.length === 2 && (lastSep === '.' || lastSep === ',')) {
      decimals = last;
      intGroups = groups.slice(0, -1);
      intSeps = seps.slice(0, -1);
    } else if (last.length === 3) {
      // "5,100" is clearly thousands; "5.100" could be 5.10 with a misread digit.
      if (seps.every((x) => x === '.')) {
        ambiguous = true;
        reason = 'dot followed by three digits (thousands separator or decimal?)';
      }
    } else {
      return result(null, true, `cannot interpret separators in "${cleaned}"`);
    }
  }

  // Thousands groups: first 1-3 digits, every following group exactly 3.
  if (intGroups.length > 1) {
    if (intGroups[0].length > 3 || intGroups.slice(1).some((g) => g.length !== 3)) {
      return result(null, true, `irregular digit grouping in "${cleaned}"`);
    }
  }
  if (intSeps.includes(' ')) {
    ambiguous = true;
    reason = reason ?? 'digits separated by spaces (may be two numbers)';
  }
  const intDigits = intGroups.join('');
  if (intDigits.length > 9) return result(null, true, 'implausibly large number');
  const centavos = Number(intDigits) * 100 + Number(decimals);
  return result(centavos, ambiguous, reason);
}

function digitRatio(token) {
  const core = token.replace(CURRENCY_PREFIX, '').replace(/[.,'\-\/=]/g, '');
  if (!core) return 0;
  let n = 0;
  for (const ch of core) if (/\d/.test(ch) || DIGIT_LIKE[ch] !== undefined) n++;
  return n / core.length;
}

function isAmountLike(token) {
  return /\d/.test(token) && digitRatio(token) >= 0.6;
}

/**
 * Find the first amount in a short piece of text that follows a label,
 * e.g. ": 5,100.00 " or " P 85". Skips up to `maxSkipWords` non-numeric
 * words. Returns a parseAmount() result plus `token`, or null.
 */
export function extractAmountAfterLabel(segment, { maxSkipWords = 3, dashAsZero = false } = {}) {
  // "Expense: —" or "Stubs: -" is an explicit zero on the report.
  if (dashAsZero) {
    const first = segment.trim().replace(/^[:;=]+\s*/, '').split(/\s+/)[0] ?? '';
    if (/^(?:[-–—_~]+|nil|none|n\/a)$/i.test(first)) return { raw: first, centavos: 0, ambiguous: false, corrected: false, reason: null, token: first, explicitZero: true };
  }
  const tokens = segment
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/^[:;=\-–—(]+/, '').replace(/[)]+$/, ''))
    .filter(Boolean);
  let skipped = 0;
  for (let i = 0; i < tokens.length; i++) {
    let t = tokens[i];
    if (/^(?:PHP|Php|php|P|₱)$/.test(t)) continue; // currency symbol on its own
    if (!isAmountLike(t)) {
      if (++skipped > maxSkipWords) return null;
      continue;
    }
    let mergedSpace = false;
    // "5 100.00": a short leading group followed by a 3-digit group.
    while (/^\d{1,3}$/.test(t) && i + 1 < tokens.length && /^\d{3}(?:[.,]\d{2})?$/.test(tokens[i + 1])) {
      t = `${t} ${tokens[++i]}`;
      mergedSpace = true;
    }
    const parsed = parseAmount(t);
    if (!parsed) continue;
    if (mergedSpace) {
      parsed.ambiguous = true;
      parsed.reason = parsed.reason ?? 'digits separated by spaces (may be two numbers)';
    }
    return { ...parsed, token: t };
  }
  return null;
}

export function formatPeso(centavos) {
  if (centavos == null) return '—';
  const sign = centavos < 0 ? '-' : '';
  const abs = Math.abs(centavos);
  const pesos = Math.floor(abs / 100).toLocaleString('en-US');
  return `${sign}₱${pesos}.${String(abs % 100).padStart(2, '0')}`;
}
