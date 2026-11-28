// Duplicate deposit slip detection.
//
// Signals, strongest first:
//   exact_image      - identical file bytes (SHA-256)                      -> block
//   same_reference   - same bank + transaction reference number           -> block
//   same_validation  - same bank + deposit date + time + amount           -> block
//   similar_image    - perceptual hash (dHash) within a small distance    -> review only
//
// Perceptual similarity alone is never treated as proof: all slips from one
// bank share the same printed form, so different slips can look alike.
// Identical amounts alone are never used.

/** 64-bit difference hash from a grayscale buffer, returned as 16 hex chars. */
export function dHash(gray, width, height) {
  const W = 9;
  const H = 8;
  const cells = new Float64Array(W * H);
  for (let cy = 0; cy < H; cy++) {
    for (let cx = 0; cx < W; cx++) {
      const x0 = Math.floor((cx * width) / W), x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * width) / W));
      const y0 = Math.floor((cy * height) / H), y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * height) / H));
      let sum = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += gray[y * width + x];
      cells[cy * W + cx] = sum / ((x1 - x0) * (y1 - y0));
    }
  }
  let hex = '';
  for (let y = 0; y < H; y++) {
    let byte = 0;
    for (let x = 0; x < 8; x++) byte = (byte << 1) | (cells[y * W + x] < cells[y * W + x + 1] ? 1 : 0);
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

export function hamming(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 0; i < a.length; i += 2) {
    let x = parseInt(a.slice(i, i + 2), 16) ^ parseInt(b.slice(i, i + 2), 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
}

export function depositFingerprints(dep) {
  const fp = [];
  const bank = dep.bank?.id;
  if (!bank) return fp;
  if (dep.reference) fp.push({ type: 'same_reference', key: `${bank}|ref|${dep.reference.toUpperCase()}` });
  if (dep.depositDate && dep.depositTime && dep.amount?.centavos != null) {
    fp.push({ type: 'same_validation', key: `${bank}|val|${dep.depositDate}|${dep.depositTime}|${dep.amount.centavos}` });
  }
  return fp;
}

/**
 * entry: { recordKey, sha256, dhash, fingerprints }
 * index: previously accepted slips [{ recordKey, sha256, dhash, fingerprints, runId }]
 */
export function findDuplicates(entry, index, { dhashThreshold = 4 } = {}) {
  const hits = [];
  for (const other of index) {
    if (other.recordKey === entry.recordKey) continue; // re-submission for the same shift is handled separately
    if (entry.sha256 && entry.sha256 === other.sha256) {
      hits.push({ type: 'exact_image', severity: 'block', otherRecordKey: other.recordKey, otherRunId: other.runId });
      continue;
    }
    const keys = new Set(other.fingerprints.map((f) => f.key));
    const fp = entry.fingerprints.find((f) => keys.has(f.key));
    if (fp) {
      hits.push({ type: fp.type, severity: 'block', otherRecordKey: other.recordKey, otherRunId: other.runId });
      continue;
    }
    const dist = hamming(entry.dhash, other.dhash);
    if (dist <= dhashThreshold) hits.push({ type: 'similar_image', severity: 'review', distance: dist, otherRecordKey: other.recordKey, otherRunId: other.runId });
  }
  return hits;
}
