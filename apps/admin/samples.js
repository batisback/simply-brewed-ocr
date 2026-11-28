// Samples: upload many real photos at once (reports or deposit slips) for
// testing and calibration, enter the correct values, and measure accuracy.
// Re-evaluating uses the stored OCR, so changing rules costs nothing.
import { supabase, check, callFunction } from '../shared/supabase.js';
import { preparePhoto } from '../shared/photo.js';
import { $, esc, chip, toast, openDrawer, signedUrl, downloadCsv } from './ui.js';
import { formatPeso } from '../../src/lib/amounts.js';
import { buildLayout } from '../../src/lib/layout.js';
import { parseEos } from '../../src/lib/eos.js';
import { parseDeposit } from '../../src/lib/deposit.js';
import { manilaToday } from '../../src/lib/dates.js';

const EOS_FIELDS = ['cash', 'gcash', 'mealStubs', 'expenses', 'totalSales'];
const AMOUNT_STATUS = { ok: 'ok', unverified: 'warn', ambiguous: 'bad', missing: '' };

/** Re-parse a stored sample with the current configuration. */
export function evaluateSample(s, config) {
  const branch = config.branches.find((b) => b.id === s.branch_id) ?? config.branches[0];
  const ctx = { branchCode: branch?.code, shiftDate: s.shift_date ?? s.expected?.depositDate ?? manilaToday(), shift: s.shift_code ?? 'PM', now: new Date() };
  const layout = buildLayout(s.ocr);
  return s.kind === 'eos' ? parseEos(layout, ctx, config) : parseDeposit(layout, ctx, config);
}

/** Compare parse results with ground truth. Returns { checked, correct, wrongFields, autoAccepted, incorrectApproval }. */
export function scoreSample(s, parsed) {
  const exp = s.expected;
  if (!exp) return null;
  const got = s.kind === 'eos' ? Object.fromEntries(EOS_FIELDS.map((k) => [k, parsed.fields?.[k]?.centavos ?? null])) : { amount: parsed.amount?.centavos ?? null };
  // A blank correct value means "not on the document" and is not scored.
  const keys = Object.keys(got).filter((k) => exp[k] != null && exp[k] !== '');
  if (!keys.length) return null;
  const wrong = keys.filter((k) => exp[k] !== got[k]);
  const checked = keys.length;
  const autoAccepted = s.kind === 'eos' ? parsed.outcome === 'accepted' : parsed.amount?.status === 'ok';
  return { checked, correct: checked - wrong.length, wrong, autoAccepted, incorrectApproval: autoAccepted && wrong.length > 0 };
}

export async function renderSamples(mount, ctx) {
  const { config } = ctx;
  mount.innerHTML = `<div class="card"><h2>Add samples</h2>
      <p class="hint">Upload real photos in bulk, for example from your Messenger history. Each photo is OCR'd once (about US$0.0015 each after the free 1,000/month); re-testing later costs nothing.</p>
      <div class="filters">
        <label>Type<select id="upKind"><option value="deposit">Deposit slips</option><option value="eos">End-of-shift reports</option></select></label>
        <label>Cart (optional)<select id="upBranch"><option value="">—</option>${config.branches.map((b) => `<option value="${b.id}">${esc(b.code)}</option>`).join('')}</select></label>
        <label>Original shift date (optional)<input type="date" id="upDate"></label>
        <label>Label (optional)<input id="upLabel" placeholder="e.g. faint BDO print"></label>
      </div>
      <div class="photoButtons"><label class="btn primary">Choose photos…<input type="file" id="upFiles" accept="image/*" multiple hidden></label>
        <label class="btn">Saved Vision .json files…<input type="file" id="upJson" accept=".json,application/json" multiple hidden></label></div>
      <div class="progress" style="margin-top:10px"><div id="upBar"></div></div><p class="hint" id="upStatus"></p>
    </div>
    <div class="card"><div class="row-between"><h2>Samples</h2><div>
        <select id="smKind"><option value="">All types</option><option value="deposit">Deposit slips</option><option value="eos">Reports</option></select>
        <button type="button" class="btn small" id="smCsv">Export CSV</button></div></div>
      <div id="smStats" class="kpis"></div>
      <div class="tableWrap"><table class="records" id="smTable"></table></div></div>`;
  $('upFiles').onchange = (e) => upload([...e.target.files], 'image', ctx);
  $('upJson').onchange = (e) => upload([...e.target.files], 'json', ctx);
  $('smKind').onchange = () => list(ctx);
  list(ctx);
}

async function upload(files, mode, ctx) {
  if (!files.length) return;
  const sample = { kind: $('upKind').value, branchId: $('upBranch').value || null, shiftDate: $('upDate').value || null, label: $('upLabel').value || null };
  let ok = 0;
  const failed = [];
  for (const [i, f] of files.entries()) {
    $('upStatus').textContent = `Processing ${i + 1} of ${files.length}: ${f.name}`;
    $('upBar').style.width = `${(100 * i) / files.length}%`;
    try {
      const body = { kind: 'sample', sample: { ...sample, label: sample.label ?? f.name } };
      if (mode === 'json') body.visionJson = JSON.parse(await f.text());
      else body.imageBase64 = (await preparePhoto(f, null)).base64;
      await callFunction('process-document', body);
      ok++;
    } catch (e) {
      failed.push(`${f.name}: ${e.message}`);
    }
  }
  $('upBar').style.width = '100%';
  $('upStatus').textContent = `${ok} added${failed.length ? `, ${failed.length} failed — ${failed.slice(0, 3).join('; ')}` : ''}.`;
  list(ctx);
}

async function list(ctx) {
  const { config } = ctx;
  let q = supabase.from('samples').select('id, kind, label, bank_id, branch_id, shift_date, shift_code, image_path, ocr, expected, created_at').order('created_at', { ascending: false }).limit(1000);
  if ($('smKind').value) q = q.eq('kind', $('smKind').value);
  const samples = check(await q);
  const evaluated = samples.map((s) => {
    const parsed = evaluateSample(s, config);
    return { s, parsed, score: scoreSample(s, parsed) };
  });
  const withTruth = evaluated.filter((e) => e.score);
  const sum = (f) => withTruth.reduce((n, e) => n + f(e.score), 0);
  const fieldsChecked = sum((x) => x.checked);
  const stat = (n, l) => `<div class="kpi"><b>${n}</b><span>${l}</span></div>`;
  $('smStats').innerHTML = stat(samples.length, 'samples') + stat(withTruth.length, 'with correct values') +
    stat(fieldsChecked ? `${((100 * sum((x) => x.correct)) / fieldsChecked).toFixed(1)}%` : '—', 'values read correctly') +
    stat(withTruth.length ? `${((100 * withTruth.filter((e) => e.score.autoAccepted).length) / withTruth.length).toFixed(0)}%` : '—', 'auto-accepted') +
    stat(withTruth.filter((e) => e.score.incorrectApproval).length, 'wrong values auto-accepted (target 0)');

  $('smTable').innerHTML = `<thead><tr><th>Added</th><th>Type</th><th>Label</th><th>Bank</th><th class="num">Read</th><th>Status</th><th>Correct values</th><th></th></tr></thead><tbody>${
    evaluated.map(({ s, parsed, score }, i) => {
      const read = s.kind === 'eos' ? `Cash ${formatPeso(parsed.fields?.cash?.centavos)}<br>Total ${formatPeso(parsed.fields?.totalSales?.centavos)}` : formatPeso(parsed.amount?.centavos);
      const status = s.kind === 'eos' ? chip(parsed.outcome === 'accepted' ? 'ok' : 'warn', parsed.outcome) : chip(AMOUNT_STATUS[parsed.amount?.status], parsed.amount?.status ?? 'missing');
      const truth = !score ? chip('', 'not entered') : score.incorrectApproval ? chip('bad', 'WRONG & ACCEPTED') : score.wrong.length ? chip('warn', `✗ ${score.wrong.join(', ')}`) : chip('ok', '✓ correct');
      return `<tr><td>${new Date(s.created_at).toLocaleDateString()}</td><td>${s.kind === 'eos' ? 'Report' : 'Slip'}</td><td>${esc(s.label ?? '')}</td><td>${esc(parsed.bank?.id ?? s.bank_id ?? '')}</td>
        <td class="num">${read}</td><td>${status}</td><td>${truth}</td><td><button type="button" class="btn small" data-i="${i}">Open</button></td></tr>`;
    }).join('') || '<tr><td colspan="8" class="hint">No samples yet.</td></tr>'
  }</tbody>`;
  $('smTable').querySelectorAll('[data-i]').forEach((b) => (b.onclick = () => openSample(evaluated[+b.dataset.i], ctx)));
  $('smCsv').onclick = () => downloadCsv('simply-brewed-samples.csv', [
    ['Sample id', 'Type', 'Label', 'Bank', 'Read amount', 'Status', 'Correct amount', 'Result'],
    ...evaluated.map(({ s, parsed, score }) => [s.id, s.kind, s.label, parsed.bank?.id ?? '', ((s.kind === 'eos' ? parsed.fields?.cash?.centavos : parsed.amount?.centavos) ?? '') / 100 || '',
      s.kind === 'eos' ? parsed.outcome : parsed.amount?.status, ((s.kind === 'eos' ? s.expected?.cash : s.expected?.amount) ?? '') / 100 || '', score ? (score.wrong.length ? `wrong: ${score.wrong.join(' ')}` : 'correct') : '']),
  ]);
}

async function openSample({ s, parsed }, ctx) {
  const url = await signedUrl(s.image_path);
  const pesos = (c) => (c == null ? '' : (c / 100).toFixed(2));
  const fields = s.kind === 'eos'
    ? EOS_FIELDS.map((k) => [k, ctx.config.eos.labels?.[k] ?? k, pesos(s.expected?.[k] ?? parsed.fields?.[k]?.centavos)])
    : [['amount', 'Bank-validated amount (₱)', pesos(s.expected?.amount ?? parsed.amount?.centavos)]];
  const box = openDrawer(`<h2>${s.kind === 'eos' ? 'Report' : 'Deposit slip'} sample ${esc(s.label ?? '')}</h2>
    <div class="photos">${url ? `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="sample"></a>` : '<p class="hint">No photo (added from OCR text/JSON).</p>'}
      <div><form id="truthForm" class="inline-form card"><p class="hint" style="grid-column:1/-1">Enter what the document actually says (blank = not on the document).</p>
        ${fields.map(([k, label, v]) => `<label>${esc(label)}<input name="${k}" value="${esc(v)}" inputmode="decimal"></label>`).join('')}
        ${s.kind === 'deposit' ? `<label>Bank deposit date<input type="date" name="depositDate" value="${esc(s.expected?.depositDate ?? parsed.depositDate ?? '')}"></label>
          <label>Bank (format ID)<input name="bank" value="${esc(s.expected?.bank ?? parsed.bank?.id ?? '')}"></label>` : ''}
        <button class="btn primary" type="submit">Save correct values</button></form>
        <ul class="issues">${parsed.issues.map((i) => `<li>${chip(i.severity === 'retake' ? 'bad' : i.severity === 'review' ? 'warn' : '', i.severity)} ${esc(i.message)}</li>`).join('')}</ul>
        <details><summary>OCR rows</summary><pre>${esc(buildLayout(s.ocr).rows.map((r) => r.text).join('\n'))}</pre></details></div></div>`);
  box.querySelector('#truthForm').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const expected = {};
    for (const [k, v] of fd) {
      const t = String(v).trim();
      expected[k] = ['depositDate', 'bank'].includes(k) ? t || null : t ? Math.round(parseFloat(t.replace(/,/g, '')) * 100) : null;
    }
    try {
      check(await supabase.from('samples').update({ expected, bank_id: expected.bank ?? s.bank_id }).eq('id', s.id));
      toast('Saved');
      box.parentElement.remove();
      list(ctx);
    } catch (err) {
      toast(err.message, 'bad');
    }
  };
}
