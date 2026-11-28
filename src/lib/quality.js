// Image quality checks that run on the phone BEFORE the paid OCR call.
// Pure functions over RGBA pixel data so they work in the browser (canvas)
// and in tests. Thresholds come from config and must be calibrated on real
// photos: the PoC shows the raw metrics so they can be tuned.

import { dHash } from './duplicates.js';

export function toGray(rgba, width, height) {
  const gray = new Float32Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) gray[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  return gray;
}

/**
 * Sharpness = variance of the Laplacian, computed per tile; the score is the
 * 80th-percentile tile, so a sharp table edge or background cannot hide a
 * blurry document and blank paper areas do not drag the score down.
 */
export function sharpness(gray, width, height, grid = 8) {
  const tw = Math.floor(width / grid), th = Math.floor(height / grid);
  if (tw < 3 || th < 3) return 0;
  const scores = [];
  for (let ty = 0; ty < grid; ty++) {
    for (let tx = 0; tx < grid; tx++) {
      let sum = 0, sumSq = 0, n = 0;
      for (let y = Math.max(1, ty * th); y < Math.min(height - 1, (ty + 1) * th); y++) {
        for (let x = Math.max(1, tx * tw); x < Math.min(width - 1, (tx + 1) * tw); x++) {
          const i = y * width + x;
          const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - width] - gray[i + width];
          sum += lap;
          sumSq += lap * lap;
          n++;
        }
      }
      if (n) scores.push(sumSq / n - (sum / n) ** 2);
    }
  }
  scores.sort((a, b) => a - b);
  return scores[Math.floor(scores.length * 0.8)] ?? 0;
}

/**
 * rgba/width/height: the analysis-size image (about 1000px long edge).
 * original: { width, height } of the photo actually uploaded.
 * Returns { verdict: 'ok'|'warn'|'reject', metrics, issues, dhash }.
 */
export function assessImage(rgba, width, height, original, thresholds) {
  const gray = toGray(rgba, width, height);
  let total = 0, clipped = 0;
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    total += gray[i];
    if (rgba[p] >= 250 && rgba[p + 1] >= 250 && rgba[p + 2] >= 250) clipped++;
  }
  const brightness = total / gray.length;
  const clippedFraction = clipped / gray.length;

  // Fraction of bright (paper-coloured) pixels along the outer 2% border:
  // paper touching every edge suggests the document runs off the frame.
  const bw = Math.max(2, Math.round(Math.min(width, height) * 0.02));
  let edgeBright = 0, edgeTotal = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x >= bw && x < width - bw && y >= bw && y < height - bw) continue;
      edgeTotal++;
      if (gray[y * width + x] > brightness + 25) edgeBright++;
    }
  }
  const metrics = {
    sharpness: Math.round(sharpness(gray, width, height)),
    brightness: Math.round(brightness),
    clippedPct: Math.round(clippedFraction * 1000) / 10,
    edgePaperPct: Math.round((edgeBright / edgeTotal) * 1000) / 10,
    width: original.width,
    height: original.height,
  };

  const t = thresholds;
  const issues = [];
  const add = (code, severity, message) => issues.push({ code, severity, message });
  if (Math.min(original.width, original.height) < t.minShortEdgePx) add('low_resolution', 'retake', `Photo resolution too low (${original.width}×${original.height}).`);
  if (metrics.sharpness < t.sharpnessReject) add('blurry', 'retake', 'Photo is blurry. Hold the phone steady and tap to focus.');
  else if (metrics.sharpness < t.sharpnessWarn) add('slightly_blurry', 'warning', 'Photo may be slightly blurry.');
  if (metrics.brightness < t.brightnessMin) add('too_dark', 'retake', 'Photo is too dark. Move to better light.');
  if (metrics.brightness > t.brightnessMax) add('overexposed', 'retake', 'Photo is overexposed.');
  if (metrics.clippedPct > t.glareWarnPct) add('glare', 'warning', 'Strong glare detected. Tilt the slip away from the light.');
  if (metrics.edgePaperPct > t.edgePaperWarnPct) add('possibly_cropped', 'warning', 'The document may be cut off. Keep a little table visible around all edges.');

  const verdict = issues.some((i) => i.severity === 'retake') ? 'reject' : issues.length ? 'warn' : 'ok';
  return { verdict, metrics, issues, dhash: dHash(gray, width, height) };
}
