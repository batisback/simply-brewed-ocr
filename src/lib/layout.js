// Turns a Google Cloud Vision DOCUMENT_TEXT_DETECTION response into visual
// rows of text. Vision's plain `text` output often lists a form's labels in
// one block and the handwritten values in another; rebuilding rows from word
// bounding boxes keeps "Cash ..... 5,100" together on one line.

const SPACE_BREAKS = new Set(['SPACE', 'SURE_SPACE', 'EOL_SURE_SPACE', 'LINE_BREAK', 'HYPHEN']);

function median(values) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Accepts the full API reply ({responses:[...]}) or a single response object. */
export function unwrapResponse(vision) {
  if (!vision) return {};
  if (Array.isArray(vision.responses)) return vision.responses[0] ?? {};
  return vision;
}

export function buildLayout(vision) {
  const resp = unwrapResponse(vision);
  const fta = resp.fullTextAnnotation;
  const text = fta?.text ?? resp.textAnnotations?.[0]?.description ?? '';

  const words = [];
  for (const page of fta?.pages ?? []) {
    for (const block of page.blocks ?? []) {
      for (const para of block.paragraphs ?? []) {
        for (const w of para.words ?? []) {
          const symbols = w.symbols ?? [];
          const t = symbols.map((s) => s.text).join('');
          const v = (w.boundingBox?.vertices ?? []).map((p) => ({ x: p.x ?? 0, y: p.y ?? 0 }));
          if (!t || v.length < 4) continue;
          const brk = symbols[symbols.length - 1]?.property?.detectedBreak?.type ?? null;
          words.push({ text: t, conf: w.confidence ?? null, v, brk });
        }
      }
    }
  }

  if (!words.length) {
    // Pasted text or a response without geometry: fall back to text lines.
    return {
      text,
      source: 'text',
      skewDegrees: 0,
      rows: text.split('\n').map((t) => ({ text: t.trim(), minConf: null, words: [] })).filter((r) => r.text),
    };
  }

  // Undo page rotation/skew using the median direction of word baselines.
  const angle = median(
    words.filter((w) => w.text.length >= 3).map((w) => Math.atan2(w.v[1].y - w.v[0].y, w.v[1].x - w.v[0].x)),
  );
  const cos = Math.cos(-angle);
  const sin = Math.sin(-angle);
  for (const w of words) {
    const pts = w.v.map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }));
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    w.x0 = Math.min(...xs);
    w.x1 = Math.max(...xs);
    w.y0 = Math.min(...ys);
    w.y1 = Math.max(...ys);
    w.h = Math.max(1, w.y1 - w.y0);
    w.cy = (w.y0 + w.y1) / 2;
  }

  return { text, source: 'geometry', skewDegrees: Math.round((angle * 180) / Math.PI), rows: groupRows(words), words };
}

/** Group positioned words into visual rows by vertical overlap. */
export function groupRows(words) {
  const rows = [];
  for (const w of [...words].sort((a, b) => a.cy - b.cy)) {
    let best = null;
    let bestOverlap = 0;
    for (let i = rows.length - 1; i >= 0 && i >= rows.length - 4; i--) {
      const r = rows[i];
      const overlap = Math.min(r.y1, w.y1) - Math.max(r.y0, w.y0);
      const ratio = overlap / Math.min(r.h, w.h);
      if (ratio > bestOverlap) {
        bestOverlap = ratio;
        best = r;
      }
    }
    if (best && bestOverlap >= 0.5) {
      best.words.push(w);
      // Keep the row band tight so tall handwriting does not swallow neighbours.
      best.y0 = (best.y0 * (best.words.length - 1) + w.y0) / best.words.length;
      best.y1 = (best.y1 * (best.words.length - 1) + w.y1) / best.words.length;
      best.h = Math.max(1, best.y1 - best.y0);
    } else {
      rows.push({ words: [w], y0: w.y0, y1: w.y1, h: w.h });
    }
  }

  const medianH = median(words.map((w) => w.h));
  return rows
    .sort((a, b) => a.y0 - b.y0)
    .map((r) => {
      const ws = r.words.sort((a, b) => a.x0 - b.x0);
      let line = '';
      ws.forEach((w, i) => {
        if (i > 0) {
          const prev = ws[i - 1];
          const gap = w.x0 - prev.x1;
          if (SPACE_BREAKS.has(prev.brk) || gap > 0.35 * Math.min(medianH, prev.h)) line += ' ';
        }
        line += w.text;
      });
      const confs = ws.map((w) => w.conf).filter((c) => c != null);
      return {
        text: line,
        minConf: confs.length ? Math.min(...confs) : null,
        words: ws.map((w) => ({ text: w.text, conf: w.conf, x0: Math.round(w.x0), y0: Math.round(w.y0), x1: Math.round(w.x1), y1: Math.round(w.y1) })),
      };
    });
}

const norm = (t) => t.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Restrict a layout to one area of the form, located relative to a printed
 * anchor word, e.g. the "Summary" box. Distances are in multiples of the
 * anchor's text height, so they do not depend on photo resolution.
 *   spec: { anchor: 'summary', left: -2, right: 12, top: 0, bottom: 14 }
 * With `invert: true`, returns everything OUTSIDE the area.
 * Text-only layouts (no positions) fall back to whole rows after the anchor line.
 */
export function regionLayout(layout, spec, { invert = false } = {}) {
  const tokens = spec.anchor.split(/\s+/).map(norm).filter(Boolean);
  if (layout.source !== 'geometry') {
    const idx = layout.rows.findIndex((r) => {
      const words = r.text.split(/\s+/).map(norm);
      return words.some((_, i) => tokens.every((t, k) => words[i + k] === t));
    });
    if (idx < 0) return { found: false, rows: invert ? layout.rows : [] };
    const inside = new Set(layout.rows.map((_, i) => i).filter((i) => i > idx && i <= idx + (spec.textRows ?? 8)));
    return { found: true, rows: layout.rows.filter((_, i) => inside.has(i) !== invert) };
  }
  // Find the anchor: consecutive words on one row matching the phrase.
  let anchor = null;
  const sorted = [...layout.words].sort((a, b) => a.cy - b.cy || a.x0 - b.x0);
  for (const w of sorted) {
    if (norm(w.text) !== tokens[0]) continue;
    const seq = [w];
    for (const t of tokens.slice(1)) {
      const prev = seq[seq.length - 1];
      const next = sorted.find((o) => norm(o.text) === t && o.x0 > prev.x0 && o.x0 - prev.x1 < 3 * prev.h && Math.abs(o.cy - prev.cy) < prev.h / 2);
      if (!next) break;
      seq.push(next);
    }
    if (seq.length === tokens.length) {
      anchor = { x0: Math.min(...seq.map((s) => s.x0)), y0: Math.min(...seq.map((s) => s.y0)), y1: Math.max(...seq.map((s) => s.y1)), h: median(seq.map((s) => s.h)) };
      break;
    }
  }
  if (!anchor) return { found: false, rows: invert ? layout.rows : [] };
  const h = anchor.h;
  const box = { x0: anchor.x0 + spec.left * h, x1: anchor.x0 + spec.right * h, y0: anchor.y1 + spec.top * h, y1: anchor.y1 + spec.bottom * h };
  const words = layout.words.filter((w) => {
    const cx = (w.x0 + w.x1) / 2;
    const inside = cx >= box.x0 && cx <= box.x1 && w.cy >= box.y0 && w.cy <= box.y1;
    return inside !== invert;
  });
  return { found: true, rows: groupRows(words), box };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Builds a case-insensitive whole-word regex for a label; spaces match any spacing. */
export function labelRegex(label) {
  const body = label
    .trim()
    .split(/\s+/)
    .map((part) => part.split('').map(escapeRe).join('\\s?'))
    .join('\\s*[-.]?\\s*');
  return new RegExp(`(?<![a-z0-9])${body}(?![a-z])`, 'gi');
}

/**
 * Find labelled amounts in rows. `fields` maps field name -> list of label
 * synonyms. Longer labels are matched first so "GCash" and "Cash box" are not
 * mistaken for "Cash". Returns { field: [candidate, ...] }.
 */
export function findLabelledAmounts(rows, fields, extractAmount, options = {}) {
  const labels = [];
  for (const [field, synonyms] of Object.entries(fields)) {
    for (const label of synonyms) labels.push({ field, label, re: labelRegex(label) });
  }
  labels.sort((a, b) => b.label.length - a.label.length);

  const out = Object.fromEntries(Object.keys(fields).map((f) => [f, []]));
  const rowMatches = rows.map((row) => {
    let masked = row.text;
    const matches = [];
    for (const l of labels) {
      l.re.lastIndex = 0;
      let m;
      while ((m = l.re.exec(masked))) {
        matches.push({ field: l.field, label: l.label, start: m.index, end: m.index + m[0].length });
        masked = masked.slice(0, m.index) + '\u0000'.repeat(m[0].length) + masked.slice(m.index + m[0].length);
      }
    }
    return matches.sort((a, b) => a.start - b.start);
  });

  rows.forEach((row, ri) => {
    const matches = rowMatches[ri];
    matches.forEach((m, mi) => {
      const end = mi + 1 < matches.length ? matches[mi + 1].start : row.text.length;
      let amount = extractAmount(row.text.slice(m.end, end), options);
      let source = 'same-row';
      let sourceText = row.text;
      // Value written on the line below its label (only if that line has no labels of its own).
      if (!amount && mi === matches.length - 1 && ri + 1 < rows.length && rowMatches[ri + 1].length === 0) {
        const next = rows[ri + 1].text;
        const a = extractAmount(next, { ...options, maxSkipWords: 0, dashAsZero: false });
        if (a && next.trim().startsWith(a.token.split(' ')[0])) {
          amount = a;
          source = 'next-row';
          sourceText = `${row.text} / ${next}`;
        }
      }
      if (amount) out[m.field].push({ ...amount, label: m.label, source, rowIndex: ri, rowText: sourceText, rowConf: row.minConf });
    });
  });
  return out;
}
