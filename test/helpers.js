import { loadConfig } from '../src/config.js';

export const config = loadConfig(null, { includeLocal: false });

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

/** Fake Vision response from absolutely positioned words: [text, x, y, height]. */
export function fakeVisionWords(items, { conf = 0.95 } = {}) {
  const words = items.map(([text, x, y, h = 18]) => {
    const w = Math.max(6, text.length * h * 0.55);
    return {
      confidence: conf,
      boundingBox: { vertices: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] },
      symbols: [...text].map((ch, i) => ({ text: ch, property: i === text.length - 1 ? { detectedBreak: { type: 'SPACE' } } : undefined })),
    };
  });
  const text = items.map((i) => i[0]).join('\n');
  return { responses: [{ fullTextAnnotation: { text, pages: [{ blocks: [{ paragraphs: [{ words }] }] }] } }] };
}

// Approximate word positions from the real CP360 Fri PM end-of-shift photo (27 Nov 2026),
// including the other papers in the frame and the timestamp-camera watermark.
export const CP360_EOS_WORDS = [
  ['Cart:', 310, 580], ['CP360', 425, 582, 22], ['Day:', 303, 625], ['FriPM', 405, 627, 24],
  ['Date:', 283, 665], ['27', 384, 672, 22], ['Nov', 418, 672, 22], ['26', 482, 672, 22],
  ['Staff', 563, 647], ['Working:', 600, 647], ['Signature', 757, 655], ['Staff', 558, 688], ['One', 625, 688],
  ['6:00', 853, 690, 24], ['6:00', 922, 690, 24], ['Staff', 549, 740], ['Two', 600, 740], ['6:00', 855, 750, 24], ['6:00', 920, 750, 24],
  ['Cash', 238, 727, 16], ['Count', 280, 727, 16], ['Pcs', 380, 733, 16], ['Subtotal', 452, 737, 16],
  ['P1000', 232, 755, 16], ['9', 368, 752, 28], ['9,000', 440, 758, 28],
  ['P500', 226, 785, 16], ['1', 368, 780, 28], ['500', 465, 790, 26],
  ['P200', 220, 813, 16], ['P100', 216, 843, 16], ['12', 368, 840, 28], ['1,200', 440, 850, 28], ['P50', 205, 873, 16],
  ['All', 198, 905, 16], ['coins', 222, 905, 16], ['27', 450, 905, 24],
  ['Total:', 254, 935, 18], ['P10,727', 330, 930, 30],
  ['1st', 185, 966, 18], ['Gcash', 210, 966, 18], ['Time:', 268, 966, 18], ['6:17', 330, 962, 28],
  ['Gcash', 186, 998, 18], ['Total:', 245, 998, 18], ['4,210', 395, 995, 30],
  ['Meal', 170, 1030, 16], ['stubs', 205, 1030, 16], ['pc', 262, 1030, 16], ['Value/Stub', 295, 1037, 16], ['Total', 392, 1040, 16],
  ['Expense', 532, 856, 16], ['name:', 593, 856, 16], ['Amount', 737, 860, 16],
  ['P14,937', 200, 1100, 50], ['Total:', 313, 1160, 16], ['Cashbox', 150, 1190, 16], ['Left', 217, 1190, 16], ['2000', 285, 1185, 28],
  ['Summary', 835, 987, 17],
  ['Cash:', 832, 1020, 16], ['10,727', 876, 1012, 28],
  ['Gcash:', 830, 1052, 16], ['4,210', 885, 1045, 28],
  ['Stubs:', 828, 1083, 16], ['—', 900, 1085, 8],
  ['Expense:', 826, 1113, 16], ['—', 905, 1115, 8],
  ['Audited:', 825, 1145, 14],
  ['Total:', 822, 1178, 16], ['14,937', 860, 1168, 30], ['Total:', 652, 1172, 16],
  ['Sat-Thu', 485, 1200], ['Shift', 560, 1200], ['Deposit', 600, 1200], ['to:', 668, 1200], ['Security,', 705, 1205], ['SB', 790, 1205], ['Co', 815, 1205], ['Cafe', 840, 1205], ['Corp,', 885, 1205], ['1111111111111', 935, 1210],
  ['Fri', 480, 1232], ['Shift', 510, 1232], ['Deposit', 552, 1232], ['to:', 620, 1232], ['BDO,', 702, 1243], ['Account', 760, 1243], ['Holder,', 840, 1243], ['222222222222', 935, 1243],
  ['2026/11/28', 60, 1330, 36], ['07:26', 300, 1330, 36], ['CP360', 60, 1400, 36],
  ['DATE', 1515, 708, 16], ['11/27/26', 1575, 700, 28],
];

export const ctxCP360 = { branchCode: 'CP360', shiftDate: '2026-11-27', shift: 'PM', now: new Date('2026-11-28T06:00:00Z') };
