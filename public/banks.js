import { formatPeso } from './lib/amounts.js';
import { apiFetch, runImageUrl } from './api-client.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const LISTS = ['detect', 'validationBlock', 'primary', 'secondary', 'confirmations'];
const ROLE_LABEL = { detect: 'bank', validationBlock: 'validation area', primary: 'validated amount', secondary: 'cross-check', confirmations: 'accepted' };
const STATUS_CHIP = { ok: 'ok', unverified: 'warn', ambiguous: 'bad', missing: '' };

let cfg;
let banks;
let currentRun = null;

async function api(path, body) {
  const res = await apiFetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const json = await res.json();
  if (!res.ok && !json.errors) throw new Error(json.error ?? res.statusText);
  return json;
}

async function init() {
  cfg = await api('api/config');
  $('sampleCart').innerHTML = '<option value="">—</option>' + cfg.branches.map((b) => `<option>${esc(b.code)}</option>`).join('');
  $('calibHint').textContent = `"Calibrated" can only be saved after at least ${cfg.minCalibrationSamples} slips of this bank have saved ground truth, at least 90% are read correctly, and no wrong amount would have been auto-accepted.`;
  await loadBanks();
}

async function loadBanks(selectId) {
  banks = await api('api/banks');
  const sel = $('bankSelect');
  sel.innerHTML = banks.banks.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}${b.calibrated ? '' : ' (not calibrated)'}${b.primary.length ? '' : ' — no rules yet'}</option>`).join('');
  if (selectId) sel.value = selectId;
  fillForm(banks.banks.find((b) => b.id === sel.value));
}

function fillForm(b) {
  const f = $('fmt');
  f.id.value = b?.id ?? '';
  f.id.readOnly = Boolean(b);
  f.name.value = b?.name ?? '';
  for (const k of LISTS) f[k].value = (b?.[k] ?? []).join('\n');
  f.requireCrossCheck.checked = b ? b.requireCrossCheck !== false : true;
  f.calibrated.checked = Boolean(b?.calibrated);
  $('saveMsg').innerHTML = '';
}

function readForm() {
  const f = $('fmt');
  const out = { id: f.id.value.trim().toUpperCase(), name: f.name.value.trim(), requireCrossCheck: f.requireCrossCheck.checked, calibrated: f.calibrated.checked };
  for (const k of LISTS) out[k] = f[k].value.split('\n').map((s) => s.trim()).filter(Boolean);
  return out;
}

const showErrors = (errors) => ($('saveMsg').innerHTML = errors.map((e) => `<li><span class="chip bad">error</span>${esc(e)}</li>`).join(''));

$('bankSelect').addEventListener('change', () => fillForm(banks.banks.find((b) => b.id === $('bankSelect').value)));
$('newBank').addEventListener('click', () => {
  fillForm(null);
  $('fmt').id.focus();
});

$('fmt').addEventListener('submit', async (e) => {
  e.preventDefault();
  const format = readForm();
  const r = await api('api/banks/save', { format });
  if (r.errors) return showErrors(r.errors);
  await loadBanks(format.id);
  $('saveMsg').innerHTML = `<li><span class="chip ok">saved</span>Format saved (version ${esc(r.version)}). The previous version was kept in config/bank-format-history.</li>`;
});

$('testAll').addEventListener('click', async () => {
  const r = await api('api/banks/test', { format: readForm() });
  if (r.errors) return showErrors(r.errors);
  $('saveMsg').innerHTML = '';
  const s = r.stats;
  $('allCard').hidden = false;
  $('stats').innerHTML = `${s.slips} slip(s) for this bank · ${s.withTruth} with ground truth · <b>${s.correct}/${s.withTruth}</b> amounts read correctly · ${s.autoAccepted} would be auto-accepted · <b>${s.incorrectApprovals}</b> wrong amounts auto-accepted (must be 0)`;
  $('allTable').innerHTML = '<thead><tr><th>Slip</th><th class="num">Read</th><th>Status</th><th class="num">Correct value</th><th></th><th></th></tr></thead><tbody>' +
    (r.results.map((x) => `<tr><td class="src">${esc(x.runId.slice(0, 19))}</td><td class="num">${formatPeso(x.amount)}</td>
      <td><span class="chip ${STATUS_CHIP[x.amountStatus]}">${esc(x.amountStatus)}</span><div class="src">${esc(x.amountReason ?? '')}</div></td>
      <td class="num">${x.expectedAmount != null ? formatPeso(x.expectedAmount) : '<span class="hint">not set</span>'}</td>
      <td>${x.correct == null ? '' : x.correct ? '✓' : (x.amountStatus === 'ok' ? '<span class="chip bad">WRONG &amp; ACCEPTED</span>' : '✗')}</td>
      <td><button type="button" class="btn small" data-run="${esc(x.runId)}">Open</button></td></tr>`).join('') || '<tr><td colspan="6" class="hint">No saved slips detected as this bank yet. Add samples above.</td></tr>') + '</tbody>';
});
$('allTable').addEventListener('click', (e) => {
  const run = e.target.closest('[data-run]')?.dataset.run;
  if (run) openRun(run);
});

async function openRun(runId) {
  currentRun = runId;
  const r = await api('api/banks/test', { format: readForm(), runId });
  if (r.errors) return showErrors(r.errors);
  const x = r.result;
  $('oneCard').hidden = false;
  $('oneOutcome').className = `chip ${STATUS_CHIP[x.amountStatus]}`;
  $('oneOutcome').textContent = `amount ${x.amountStatus}`;
  $('oneImg').hidden = !x.hasImage;
  if (x.hasImage) $('oneImg').src = await runImageUrl(runId);
  $('oneResult').innerHTML = `
    <tr><td>Detected bank</td><td>${esc(x.bankId ?? 'not recognised')}</td></tr>
    <tr><td><b>Validated amount</b></td><td><b>${formatPeso(x.amount)}</b> <span class="chip ${STATUS_CHIP[x.amountStatus]}">${esc(x.amountStatus)}</span><div class="src">${esc(x.amountReason ?? '')}</div></td></tr>
    <tr><td>Readings</td><td>${x.amountReadings.map((a) => `<div class="src">${esc(a.anchor)} → ${formatPeso(a.centavos)} · “${esc(a.rowText)}”</div>`).join('') || '—'}</td></tr>
    <tr><td>Deposit date / time</td><td>${esc(x.depositDate ?? '—')} ${esc(x.depositTime ?? '')}</td></tr>
    <tr><td>Issues</td><td>${x.issues.map((i) => `<div class="src">${esc(i.severity)}: ${esc(i.message)}</div>`).join('') || 'none'}</td></tr>`;
  $('oneRows').innerHTML = r.rows.map((row) => `<div class="ocrRow">${row.roles.map((k) => `<span class="chip ${k === 'primary' ? 'ok' : k === 'secondary' ? 'warn' : ''}">${ROLE_LABEL[k]}</span>`).join(' ')} <span>${esc(row.text)}</span></div>`).join('');
  const t = $('truth');
  t.amount.value = x.expectedAmount != null ? (x.expectedAmount / 100).toFixed(2) : x.amount != null ? (x.amount / 100).toFixed(2) : '';
  t.depositDate.value = x.depositDate ?? '';
  t.bank.value = x.expectedBank ?? readForm().id;
  t.querySelector('button').textContent = 'Save ground truth';
  $('oneCard').scrollIntoView({ behavior: 'smooth' });
}

$('truth').addEventListener('submit', async (e) => {
  e.preventDefault();
  const t = e.target;
  const amount = t.amount.value.trim();
  await api(`api/runs/${encodeURIComponent(currentRun)}/expected`, {
    docType: 'deposit',
    fields: { amount: amount ? Math.round(parseFloat(amount.replace(/,/g, '')) * 100) : null, depositDate: t.depositDate.value || null, bank: t.bank.value.trim().toUpperCase() || null },
  });
  t.querySelector('button').textContent = 'Saved ✓';
});

// ── Adding samples ──
async function resizeToBase64(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.88).split(',')[1];
}

async function addSample(payload) {
  const r = await api('api/samples', { ...payload, shiftDate: $('sampleDate').value || null, branchCode: $('sampleCart').value || null, shift: 'PM' });
  return r.runId;
}

async function onFiles(e) {
  const files = [...e.target.files];
  e.target.value = '';
  let last;
  for (const [i, f] of files.entries()) {
    $('sampleStatus').textContent = `Reading slip ${i + 1} of ${files.length}…`;
    try {
      last = await addSample({ imageBase64: await resizeToBase64(f) });
    } catch (err) {
      $('sampleStatus').textContent = `Slip ${i + 1}: ${err.message}`;
      return;
    }
  }
  $('sampleStatus').textContent = `${files.length} slip(s) added.`;
  if (last) openRun(last);
}
$('sampleCamera').addEventListener('change', onFiles);
$('sampleUpload').addEventListener('change', onFiles);
$('addTextSample').addEventListener('click', async () => {
  const jf = $('sampleJson').files[0];
  const payload = jf ? { visionJson: JSON.parse(await jf.text()) } : { ocrText: $('sampleText').value };
  if (!jf && !payload.ocrText.trim()) return;
  try {
    const id = await addSample(payload);
    $('sampleStatus').textContent = 'Sample added.';
    openRun(id);
  } catch (err) {
    $('sampleStatus').textContent = err.message;
  }
});

init();
