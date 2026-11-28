import { assessImage } from './lib/quality.js';
import { apiFetch, runImageUrl } from './api-client.js';
import { formatPeso } from './lib/amounts.js';
import { manilaToday } from './lib/dates.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let cfg;
let docType = 'eos';
let photo = null; // { base64, url, quality }
let visionJson = null;
let lastResult = null;

const SEVERITY_CHIP = { info: '', warning: 'warn', review: 'warn', retake: 'bad' };
const STATUS_CHIP = {
  matched: 'ok', awaiting_eos_report: '', awaiting_deposit_slip: '', amount_discrepancy: 'bad', incorrect_bank_account: 'bad',
  ocr_verification_required: 'warn', duplicate_submission_detected: 'bad', overdue_deposit: 'bad', manually_reviewed: 'ok', correction_required: 'warn',
};
const OUTCOME = {
  accepted: ['ok', 'Accepted'],
  review: ['warn', 'Saved — needs administrator review'],
  retake: ['bad', 'Retake the photo — nothing was saved'],
  duplicate_submission: ['bad', 'Already submitted for this shift — not saved'],
};

async function init() {
  cfg = await (await apiFetch('api/config')).json();
  $('keyWarning').hidden = cfg.visionConfigured;
  if (cfg.staticMode) {
    $('keyWarning').innerHTML = '<b>Website version.</b> Photos are quality-checked on your phone, but live OCR runs only in the local server version (a Google key cannot be kept secret in a public page). Use <b>Test options</b> to paste OCR text or load a saved Vision response. Data stays in this browser only.';
  }
  $('branch').innerHTML = cfg.branches.map((b) => `<option value="${esc(b.code)}">${esc(b.code)} — ${esc(b.name)}</option>`).join('');
  $('shift').innerHTML = cfg.shifts.map((s) => `<option value="${esc(s.code)}">${esc(s.code)}</option>`).join('');
  $('shiftDate').value = manilaToday();
  loadRecords();
}

document.querySelectorAll('.seg button').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('active', x === b));
    docType = b.dataset.doc;
    $('dateLabel').textContent = docType === 'deposit' ? 'Original shift date' : 'Shift date';
    $('depositHint').hidden = docType !== 'deposit';
  }),
);

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

async function prepareImage(file) {
  const q = cfg.imageQuality;
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, q.maxUploadEdgePx / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q.jpegQuality));

  // Analysis copy at ~1000px for the quality checks.
  const s2 = Math.min(1, 1000 / Math.max(c.width, c.height));
  const a = document.createElement('canvas');
  a.width = Math.round(c.width * s2);
  a.height = Math.round(c.height * s2);
  const actx = a.getContext('2d', { willReadFrequently: true });
  actx.drawImage(c, 0, 0, a.width, a.height);
  const data = actx.getImageData(0, 0, a.width, a.height).data;
  const quality = assessImage(data, a.width, a.height, { width: bmp.width, height: bmp.height }, q);
  quality.uploadBytes = blob.size;
  quality.uploadSize = `${c.width}×${c.height}`;
  return { base64: await blobToBase64(blob), url: URL.createObjectURL(blob), quality };
}

async function onPhoto(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  photo = null;
  $('preview').hidden = false;
  $('qualityVerdict').textContent = 'Checking photo…';
  try {
    photo = await prepareImage(file);
  } catch (err) {
    $('qualityVerdict').textContent = `Could not read this image: ${err.message}`;
    return;
  }
  const { quality } = photo;
  $('previewImg').src = photo.url;
  const [cls, text] = { ok: ['ok', 'Photo looks good'], warn: ['warn', 'Photo usable, with warnings'], reject: ['bad', 'Please retake this photo'] }[quality.verdict];
  $('qualityVerdict').className = `chip ${cls}`;
  $('qualityVerdict').textContent = text;
  $('qualityIssues').innerHTML = quality.issues.map((i) => `<li><span class="chip ${SEVERITY_CHIP[i.severity]}">${esc(i.severity)}</span>${esc(i.message)}</li>`).join('');
  const m = quality.metrics;
  $('qualityMetrics').innerHTML = [
    ['Sharpness', `${m.sharpness} (reject < ${cfg.imageQuality.sharpnessReject}, warn < ${cfg.imageQuality.sharpnessWarn})`],
    ['Brightness', `${m.brightness} (ok ${cfg.imageQuality.brightnessMin}–${cfg.imageQuality.brightnessMax})`],
    ['Glare (clipped)', `${m.clippedPct}%`],
    ['Paper at edges', `${m.edgePaperPct}%`],
    ['Original', `${m.width}×${m.height}`],
    ['Upload', `${quality.uploadSize}, ${(quality.uploadBytes / 1024).toFixed(0)} KB`],
  ].map(([k, v]) => `<tr><td>${k}</td><td>${esc(v)}</td></tr>`).join('');
}
$('camera').addEventListener('change', onPhoto);
$('upload').addEventListener('change', onPhoto);

$('visionFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  visionJson = f ? JSON.parse(await f.text()) : null;
});

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
    docType,
    branchCode: $('branch').value,
    shiftDate: $('shiftDate').value,
    shift: $('shift').value,
    force: $('force').checked,
    replace: $('replace').checked,
  };
  if (photo) {
    // The photo is always uploaded (kept for audit and side-by-side review);
    // a saved Vision JSON, if given, replaces the paid OCR call.
    body.imageBase64 = photo.base64;
    body.clientQuality = { verdict: photo.quality.verdict, issues: photo.quality.issues, metrics: photo.quality.metrics, dhash: photo.quality.dhash };
  }
  if (visionJson) body.visionJson = visionJson;
  else if (!photo && $('ocrText').value.trim()) body.ocrText = $('ocrText').value;
  else if (!photo) return alert('Take or upload a photo first (or use a test option).');

  $('submitBtn').disabled = true;
  $('submitBtn').textContent = 'Processing…';
  try {
    const res = await apiFetch('api/process', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? res.statusText);
    lastResult = json;
    renderResult(json);
    loadRecords();
  } catch (err) {
    alert(err.message);
  } finally {
    $('submitBtn').disabled = false;
    $('submitBtn').textContent = 'Submit for OCR';
  }
});

const fieldLabel = (k) => cfg.eosLabels[k] ?? k;
const statusChip = (s) => `<span class="chip ${{ ok: 'ok', unverified: 'warn', ambiguous: 'bad', missing: '' }[s] ?? ''}">${esc(s)}</span>`;

async function renderResult(r) {
  $('resultCard').hidden = false;
  const [cls, text] = OUTCOME[r.outcome] ?? ['warn', r.outcome];
  $('outcome').className = `banner ${cls}`;
  $('outcome').textContent = r.ocrSkipped ? `${text} (photo check failed; OCR not called, no cost)` : text;
  const issues = r.parsed?.issues ?? r.issues ?? [];
  $('issues').innerHTML = issues.map((i) => `<li><span class="chip ${SEVERITY_CHIP[i.severity]}">${esc(i.severity)}</span>${esc(i.message)}</li>`).join('');

  const img = $('resultImg');
  img.hidden = !photo;
  if (photo) img.src = await runImageUrl(r.runId);

  const p = r.parsed;
  let html = '';
  if (p?.docType === 'eos') {
    html += `<table class="kv"><tbody>`;
    for (const [k, f] of Object.entries(p.fields)) {
      html += `<tr><td>${esc(fieldLabel(k))}</td><td class="num">${f.centavos != null ? formatPeso(f.centavos) : '—'}</td><td>${statusChip(f.status)}<div class="src">${esc(f.rowText ?? f.reason ?? '')}</div>${f.crossCheck ? `<div class="src">${f.crossCheck.centavos === f.centavos ? '✓' : '✗'} ${esc(f.crossCheck.label)}: ${formatPeso(f.crossCheck.centavos)}</div>` : ''}</td></tr>`;
    }
    html += `</tbody></table><table class="kv"><tbody>
      <tr><td>Branch on document</td><td colspan="2">${esc(p.header.branch?.found.join(', ') || '—')}</td></tr>
      <tr><td>Shift on document</td><td colspan="2">${esc(p.header.shift?.found.join(', ') || '—')}</td></tr>
      <tr><td>Date on document</td><td colspan="2">${esc(p.header.date?.found.join(', ') || '—')}</td></tr>
      <tr><td>Arithmetic</td><td colspan="2">${p.math ? `${formatPeso(p.math.computedCentavos)} computed vs ${formatPeso(p.math.reportedCentavos)} reported — ${p.math.balanced ? '✓ balanced' : '✗ does not balance'}` : 'not checked'}</td></tr>
      <tr><td><b>Expected deposit</b></td><td colspan="2" class="num"><b>${formatPeso(p.expectedDepositCentavos)}</b></td></tr>
    </tbody></table>`;
  } else if (p?.docType === 'deposit') {
    const cand = (list) => list.map((c) => `<div class="src">${esc(c.anchor)} → ${c.centavos != null ? formatPeso(c.centavos) : '?'} · “${esc(c.rowText)}”</div>`).join('') || '<div class="src">none</div>';
    html += `<table class="kv"><tbody>
      <tr><td>Bank</td><td>${esc(p.bank ? `${p.bank.name}${p.bank.calibrated ? '' : ' (rules not calibrated)'}` : '—')}</td></tr>
      <tr><td><b>Validated amount</b></td><td><b>${p.amount?.centavos != null ? formatPeso(p.amount.centavos) : '—'}</b> ${p.amount ? statusChip(p.amount.status) : ''}${p.amount?.reason ? `<div class="src">${esc(p.amount.reason)}</div>` : ''}</td></tr>
      <tr><td>Machine-validated reading</td><td>${cand(p.amount?.primary ?? [])}</td></tr>
      <tr><td>Cross-check reading</td><td>${cand(p.amount?.secondary ?? [])}</td></tr>
      <tr><td>Actual deposit date</td><td>${esc(p.depositDate ?? '—')}</td></tr>
      <tr><td>Deposit time</td><td>${esc(p.depositTime ?? '—')}</td></tr>
      <tr><td>Destination account</td><td>${esc(p.account ? `${p.account.raw}${p.account.matchedAccountId ? ` (${p.account.matchedAccountId})` : ' (not a company account)'}` : '—')}</td></tr>
      <tr><td>Reference no.</td><td>${esc(p.reference ?? '—')}</td></tr>
      <tr><td>Duplicate checks</td><td>${esc((p.duplicates ?? []).map((d) => `${d.type} → ${d.otherRecordKey}`).join('; ') || 'none found')}</td></tr>
    </tbody></table>`;
  }
  $('extracted').innerHTML = html;

  const rec = r.record?.reconciliation;
  $('recon').innerHTML = rec
    ? `<div class="recon"><div class="row-between"><h2>Shift ${esc(r.branchCode)} · ${esc(r.shiftDate)} · ${esc(r.shift)}</h2><span class="chip ${STATUS_CHIP[rec.status]}">${esc(rec.label)}</span></div>
      <table class="kv"><tbody>
        <tr><td>Expected deposit (report)</td><td class="num">${formatPeso(rec.expectedCentavos)}</td></tr>
        <tr><td>Actual deposit (bank)</td><td class="num">${formatPeso(rec.actualCentavos)}</td></tr>
        <tr><td>Difference</td><td class="num">${formatPeso(rec.differenceCentavos)}</td></tr>
        <tr><td>Deposit deadline</td><td>${esc(rec.deadlineDate)}</td></tr>
      </tbody></table>${rec.notes.map((n) => `<p class="hint">${esc(n)}</p>`).join('')}</div>`
    : '';

  $('rows').textContent = (r.layout?.rows ?? []).map((row) => `${row.minConf != null ? `[${row.minConf.toFixed(2)}] ` : ''}${row.text}`).join('\n') + (r.layout ? `\n\n(source: ${r.layout.source}, skew ${r.layout.skewDegrees}°)` : '');
  $('rawText').textContent = r.layout?.text ?? '';
  renderTruthForm(r);
}

function renderTruthForm(r) {
  const p = r.parsed;
  $('truthBox').hidden = !p || r.ocrSkipped;
  if (!p || r.ocrSkipped) return;
  const pesos = (c) => (c != null ? (c / 100).toFixed(2) : '');
  const fields = p.docType === 'eos'
    ? Object.entries(p.fields).map(([k, f]) => [k, fieldLabel(k), pesos(f.centavos)])
    : [['amount', 'Validated deposit amount', pesos(p.amount?.centavos)], ['depositDate', 'Deposit date (YYYY-MM-DD)', p.depositDate ?? ''], ['bank', 'Bank', p.bank?.id ?? '']];
  $('truthForm').innerHTML = fields.map(([k, label, v]) => `<label>${esc(label)}<input type="text" name="${k}" value="${esc(v)}"></label>`).join('') + '<button type="submit" class="btn">Save ground truth</button>';
}

$('truthForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = { docType: lastResult.docType, branchCode: lastResult.branchCode, shiftDate: lastResult.shiftDate, shift: lastResult.shift, fields: {} };
  for (const [k, v] of new FormData(e.target)) {
    const t = String(v).trim();
    if (['depositDate', 'bank'].includes(k)) out.fields[k] = t || null;
    else out.fields[k] = t ? Math.round(parseFloat(t.replace(/,/g, '')) * 100) : null;
  }
  await apiFetch(`api/runs/${encodeURIComponent(lastResult.runId)}/expected`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(out) });
  e.target.querySelector('button').textContent = 'Saved ✓';
});

async function loadRecords() {
  const recs = await (await apiFetch('api/records')).json();
  const head = '<thead><tr><th>Branch</th><th>Shift date</th><th>Shift</th><th>Report</th><th class="num">Expected</th><th>Deposit slip</th><th class="num">Actual</th><th class="num">Diff</th><th>Deposit date</th><th>Status</th></tr></thead>';
  const rows = recs.map((r) => {
    const rec = r.reconciliation;
    return `<tr><td>${esc(r.branchCode)}</td><td>${esc(r.shiftDate)}</td><td>${esc(r.shift)}</td>
      <td>${r.eos ? esc(r.eos.outcome) : '—'}</td><td class="num">${formatPeso(rec.expectedCentavos)}</td>
      <td>${r.deposit ? esc(`${r.deposit.bank?.name ?? ''} ${r.deposit.outcome}`) : '—'}</td><td class="num">${formatPeso(rec.actualCentavos)}</td>
      <td class="num">${formatPeso(rec.differenceCentavos)}</td><td>${esc(r.deposit?.depositDate ?? '—')}</td>
      <td><span class="chip ${STATUS_CHIP[rec.status]}">${esc(rec.label)}</span></td></tr>`;
  });
  $('records').innerHTML = head + `<tbody>${rows.join('') || '<tr><td colspan="10" class="hint">No records yet.</td></tr>'}</tbody>`;
}
$('refresh').addEventListener('click', loadRecords);
$('reset').addEventListener('click', async () => {
  if (!confirm('Clear all test shift records? (Saved runs and photos in data/runs are kept.)')) return;
  await apiFetch('api/reset', { method: 'POST' });
  loadRecords();
});

init();
