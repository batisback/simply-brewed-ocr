import { readFileSync } from 'node:fs';

export const config = JSON.parse(readFileSync(new URL('../config/poc-config.json', import.meta.url)));

/**
 * Build a fake Vision response from rows of words with x positions, so tests
 * exercise the geometry path. rows: [[ [text, x], ... ], ...]
 * `angleDeg` rotates the whole page to test skew correction.
 */
export function fakeVision(rows, { angleDeg = 0, rowHeight = 30, conf = 0.95, columnFirst = false } = {}) {
  const a = (angleDeg * Math.PI) / 180;
  const rot = (x, y) => ({ x: Math.round(x * Math.cos(a) - y * Math.sin(a)), y: Math.round(x * Math.sin(a) + y * Math.cos(a)) });
  const words = [];
  rows.forEach((row, ri) => {
    const y = 100 + ri * rowHeight * 1.6;
    row.forEach(([text, x], wi) => {
      const w = text.length * 14;
      words.push({
        ri,
        wi,
        confidence: conf,
        boundingBox: { vertices: [rot(x, y), rot(x + w, y), rot(x + w, y + rowHeight), rot(x, y + rowHeight)] },
        symbols: [...text].map((ch, i) => ({ text: ch, property: i === text.length - 1 ? { detectedBreak: { type: 'SPACE' } } : undefined })),
      });
    });
  });
  // Optionally emit all left-column words first (as Vision often does for forms).
  const ordered = columnFirst ? [...words].sort((p, q) => p.wi - q.wi || p.ri - q.ri) : words;
  const text = ordered.map((w) => w.symbols.map((s) => s.text).join('')).join('\n');
  return { responses: [{ fullTextAnnotation: { text, pages: [{ blocks: [{ paragraphs: [{ words: ordered }] }] }] } }] };
}

export const T3_EOS_ROWS = [
  [['T3', 50], ['FriPM', 150], ['Nov', 350], ['27,', 410], ['2026', 470]],
  [['Cash', 50], ['5,100', 400]],
  [['GCash', 50], ['3,903', 400]],
  [['Expenses', 50], ['85', 400]],
  [['Total', 50], ['9,088', 400]],
];

export const BDO_SLIP_ROWS = [
  [['BDO', 50], ['Unibank', 110]],
  [['DEPOSIT', 50], ['SLIP', 170]],
  [['Machine', 50], ['Validation', 160]],
  [['11/28/2026', 50], ['11:55:21', 220]],
  [['Savings', 50], ['Acct.', 160], ['Cash', 240], ['Deposit', 310]],
  [['PHP', 50], ['5.100.00', 110]],
  [['Cash', 50], ['In:', 120], ['5,100.00', 180]],
  [['Host', 50], ['accepted', 120]],
  [['5100', 500], ['T3', 580]], // staff's handwritten note
];

export const ctxT3 = { branchCode: 'T3', shiftDate: '2026-11-27', shift: 'PM', now: new Date('2026-11-28T06:00:00Z') };
