// Date and time extraction from OCR text. All business dates are Philippine
// local dates (Asia/Manila, UTC+8, no daylight saving).

const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
  nov: 11, november: 11, dec: 12, december: 12,
};
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function iso(y, m, d) {
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function weekdayOf(isoDate) {
  return WEEKDAYS[new Date(`${isoDate}T00:00:00Z`).getUTCDay()];
}

export function addDays(isoDate, n) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Today's date in Manila as YYYY-MM-DD. */
export function manilaToday(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * Find all dates in a text. `order` is 'MDY' (Philippine default) or 'DMY'
 * for numeric dates. `defaultYear` fills in dates written without a year.
 * Returns [{ iso, raw, ambiguousOrder, altIso, inferredYear }].
 */
export function findDates(text, { order = 'MDY', defaultYear = null } = {}) {
  const found = [];
  const push = (d) => {
    if (d.iso && !found.some((f) => f.iso === d.iso && f.raw === d.raw)) found.push(d);
  };

  for (const m of text.matchAll(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/g)) {
    push({ iso: iso(+m[1], +m[2], +m[3]), raw: m[0], ambiguousOrder: false });
  }
  for (const m of text.matchAll(/(?<![\d/.-])(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?![\d/.-])/g)) {
    const a = +m[1], b = +m[2], y = +m[3];
    const [mm, dd] = order === 'MDY' ? [a, b] : [b, a];
    const primary = iso(y, mm, dd);
    const alt = a !== b && a <= 12 && b <= 12 ? iso(y, dd, mm) : null;
    push({ iso: primary ?? alt, raw: m[0], ambiguousOrder: Boolean(primary && alt), altIso: primary ? alt : null });
  }
  const yearFrom = (s) => (s ? +s : defaultYear);
  for (const m of text.matchAll(new RegExp(`(?<![a-z])${MONTH_RE}\\.?\\s*[-/]?\\s*(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,?\\s*[-/]?\\s*(20\\d{2}|\\d{2})(?!\\d))?`, 'gi'))) {
    const y = yearFrom(m[3]);
    if (y == null) continue;
    push({ iso: iso(y, MONTHS[m[1].toLowerCase()], +m[2]), raw: m[0].trim(), ambiguousOrder: false, inferredYear: !m[3] });
  }
  for (const m of text.matchAll(new RegExp(`(?<!\\d)(\\d{1,2})\\s*[-/]?\\s*${MONTH_RE}\\.?,?(?:\\s*[-/]?\\s*(20\\d{2}|\\d{2})(?!\\d))?`, 'gi'))) {
    const y = yearFrom(m[3]);
    if (y == null) continue;
    push({ iso: iso(y, MONTHS[m[2].toLowerCase()], +m[1]), raw: m[0].trim(), ambiguousOrder: false, inferredYear: !m[3] });
  }
  return found;
}

/** Find clock times such as "11:55:21" or "3:05 PM". Returns [{ time: 'HH:MM:SS', raw }]. */
export function findTimes(text) {
  const out = [];
  for (const m of text.matchAll(/(?<![\d:])([01]?\d|2[0-3])[:.]([0-5]\d)(?:[:.]([0-5]\d))?(?:\s*([AaPp])\.?[Mm]\.?)?(?![\d:])/g)) {
    // Require either seconds, an AM/PM marker or a colon: "5.10" alone is likely money.
    if (!m[3] && !m[4] && !m[0].includes(':')) continue;
    let h = +m[1];
    const ampm = m[4]?.toLowerCase();
    if (ampm === 'p' && h < 12) h += 12;
    if (ampm === 'a' && h === 12) h = 0;
    out.push({ time: `${String(h).padStart(2, '0')}:${m[2]}:${m[3] ?? '00'}`, raw: m[0] });
  }
  return out;
}

/** Find shift markers such as "PM", "FriPM", "Fri - AM". */
export function findShiftMarkers(text, shiftCodes = ['AM', 'PM']) {
  const codes = shiftCodes.map((c) => c.toLowerCase()).join('|');
  const re = new RegExp(`(?<![a-z])(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)?\\s*[-/]?\\s*(${codes})(?![a-z])`, 'gi');
  const out = [];
  for (const m of text.matchAll(re)) {
    out.push({ shift: m[2].toUpperCase(), weekday: m[1] ? m[1].slice(0, 3).toLowerCase() : null, raw: m[0].trim() });
  }
  return out;
}
