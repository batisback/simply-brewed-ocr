// Bank formats editor (database version). Test drafts against the deposit-slip
// samples; a format can only be marked calibrated after enough correct samples.
import { supabase, check } from '../shared/supabase.js';
import { $, esc, chip, toast } from './ui.js';
import { formatPeso } from '../../src/lib/amounts.js';
import { testFormatOnRun, testFormatOnRuns, saveErrors, cleanFormat, LIST_KEYS } from '../../src/lib/bankFormatTools.js';

const ROLE_LABEL = { detect: 'bank', validationBlock: 'validation area', primary: 'validated amount', secondary: 'cross-check', confirmations: 'accepted' };
const STATUS = { ok: 'ok', unverified: 'warn', ambiguous: 'bad', missing: '' };
const FIELDS = [
  ['detect', 'Identifies the bank'],
  ['validationBlock', 'Marks the machine-validation area'],
  ['primary', '<b>Label before the validated amount</b> (e.g. <code>cash in</code>)'],
  ['secondary', 'Label before a second printed amount (cross-check)'],
  ['confirmations', 'Must appear when the bank accepted it (e.g. <code>host accepted</code>)'],
];

async function runsFromSamples() {
  const samples = check(await supabase.from('samples').select('id, branch_id, shift_date, shift_code, image_path, ocr, expected, bank_id').eq('kind', 'deposit').limit(2000));
  return samples.map((s) => ({
    info: { runId: s.id, branchCode: null, shiftDate: s.shift_date, shift: s.shift_code, hasImage: Boolean(s.image_path), expected: s.expected ? { fields: s.expected } : null },
    vision: s.ocr,
  }));
}

export async function renderBanks(mount, ctx) {
  const formats = check(await supabase.from('bank_formats').select('*').order('name'));
  mount.innerHTML = `<div class="card"><div class="grid2"><label>Bank format<select id="bfSelect">${formats.map((b) => `<option value="${b.id}">${esc(b.name)}${b.calibrated ? '' : ' (not calibrated)'}</option>`).join('')}</select></label>
      <div class="alignEnd"><button type="button" class="btn" id="bfNew">+ New bank format</button></div></div>
      <p class="hint">A format tells the app which <b>printed</b> words come before the bank-validated amount. Add real slips under <b>Samples</b> first; they are used to test the format. Uncalibrated formats always send slips to manual review.</p></div>
    <div class="card"><form id="bf">
      <div class="grid2"><label>Format ID<input name="id" required placeholder="e.g. METROBANK"></label><label>Bank name<input name="name" required></label></div>
      <div class="grid2">${FIELDS.map(([k, l]) => `<label>${l} <span class="hint">(one per line)</span><textarea name="${k}" rows="3"></textarea></label>`).join('')}
        <div><label class="check"><input type="checkbox" name="requireCrossCheck"> Require a second printed amount that agrees</label>
          <label class="check"><input type="checkbox" name="calibrated"> Calibrated — allow automatic acceptance</label>
          <p class="hint">Calibrated needs at least ${ctx.config.bankFormats.minCalibrationSamples} slips of this bank with correct values entered, ≥90% read correctly, and no wrong amount auto-accepted.</p></div></div>
      <div class="row-between"><button type="button" class="btn" id="bfTest">Test on all samples</button><button class="btn primary" type="submit">Save format</button></div>
      <ul class="issues" id="bfMsg"></ul></form></div>
    <div class="card hidden" id="bfResults"><h2>Results on samples</h2><p class="hint" id="bfStats"></p><div class="tableWrap"><table class="records" id="bfTable"></table></div></div>
    <div class="card hidden" id="bfOne"><h2>Sample detail</h2><table class="kv" id="bfOneResult"></table><div class="rows" id="bfRows"></div></div>
    <div class="card"><details id="bfHistory"><summary>Version history</summary><div id="bfVersions"></div></details></div>`;

  const form = $('bf');
  const fill = (b) => {
    form.id.value = b?.id ?? '';
    form.id.readOnly = Boolean(b);
    form.name.value = b?.name ?? '';
    for (const k of LIST_KEYS) form[k].value = (b?.rules?.[k] ?? []).join('\n');
    form.requireCrossCheck.checked = b ? b.rules?.requireCrossCheck !== false : true;
    form.calibrated.checked = Boolean(b?.calibrated);
    $('bfMsg').innerHTML = '';
    loadVersions(b?.id);
  };
  const read = () => {
    const out = { id: form.id.value.trim().toUpperCase(), name: form.name.value.trim(), requireCrossCheck: form.requireCrossCheck.checked, calibrated: form.calibrated.checked };
    for (const k of LIST_KEYS) out[k] = form[k].value.split('\n').map((x) => x.trim()).filter(Boolean);
    return out;
  };
  const errorsOut = (errs) => ($('bfMsg').innerHTML = errs.map((e) => `<li>${chip('bad', 'error')} ${esc(e)}</li>`).join(''));
  $('bfSelect').onchange = () => fill(formats.find((b) => b.id === $('bfSelect').value));
  $('bfNew').onclick = () => fill(null);
  fill(formats[0]);

  $('bfTest').onclick = async () => {
    const runs = await runsFromSamples();
    const r = testFormatOnRuns(read(), runs, ctx.config);
    if (r.errors) return errorsOut(r.errors);
    const s = r.stats;
    $('bfResults').classList.remove('hidden');
    $('bfStats').innerHTML = `${s.slips} sample(s) of this bank · ${s.withTruth} with correct values · <b>${s.correct}/${s.withTruth}</b> read correctly · ${s.autoAccepted} would be auto-accepted · <b>${s.incorrectApprovals}</b> wrong amounts auto-accepted (must be 0)`;
    $('bfTable').innerHTML = `<thead><tr><th>Sample</th><th class="num">Read</th><th>Status</th><th class="num">Correct</th><th></th><th></th></tr></thead><tbody>${
      r.results.map((x, i) => `<tr><td class="src">${esc(x.runId.slice(0, 8))}</td><td class="num">${formatPeso(x.amount)}</td><td>${chip(STATUS[x.amountStatus], x.amountStatus)}<div class="src">${esc(x.amountReason ?? '')}</div></td>
        <td class="num">${x.expectedAmount != null ? formatPeso(x.expectedAmount) : '<span class="hint">not set</span>'}</td>
        <td>${x.correct == null ? '' : x.correct ? '✓' : x.amountStatus === 'ok' ? chip('bad', 'WRONG & ACCEPTED') : '✗'}</td><td><button type="button" class="btn small" data-i="${i}">Open</button></td></tr>`).join('') ||
      '<tr><td colspan="6" class="hint">No samples recognised as this bank. Add slips under Samples.</td></tr>'
    }</tbody>`;
    $('bfTable').querySelectorAll('[data-i]').forEach((b) => (b.onclick = () => {
      const x = r.results[+b.dataset.i];
      const one = testFormatOnRun(read(), runs.find((run) => run.info.runId === x.runId), ctx.config);
      $('bfOne').classList.remove('hidden');
      $('bfOneResult').innerHTML = `<tr><td>Validated amount</td><td>${formatPeso(one.result.amount)} ${chip(STATUS[one.result.amountStatus], one.result.amountStatus)}</td></tr>
        <tr><td>Readings</td><td>${one.result.amountReadings.map((a) => `<div class="src">${esc(a.anchor)} → ${formatPeso(a.centavos)} · “${esc(a.rowText)}”</div>`).join('') || '—'}</td></tr>`;
      $('bfRows').innerHTML = one.rows.map((row) => `<div class="ocrRow">${row.roles.map((k) => chip(k === 'primary' ? 'ok' : k === 'secondary' ? 'warn' : '', ROLE_LABEL[k])).join(' ')} ${esc(row.text)}</div>`).join('');
      $('bfOne').scrollIntoView({ behavior: 'smooth' });
    }));
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = cleanFormat(read());
    const errs = saveErrors(f, f.calibrated ? await runsFromSamples() : [], ctx.config);
    if (errs.length) return errorsOut(errs);
    const { id, name, calibrated, ...rules } = f;
    try {
      check(await supabase.from('bank_formats').upsert({ id, name, rules, calibrated }));
      toast('Bank format saved (previous version kept in history)');
      await ctx.reloadConfig();
      renderBanks(mount, ctx).then(() => {
        $('bfSelect').value = id;
        $('bfSelect').onchange();
      });
    } catch (err) {
      errorsOut([err.message]);
    }
  };
}

async function loadVersions(bankId) {
  if (!bankId) return ($('bfVersions').innerHTML = '');
  const v = check(await supabase.from('bank_format_versions').select('saved_at, calibrated, rules').eq('bank_id', bankId).order('saved_at', { ascending: false }).limit(20));
  $('bfVersions').innerHTML = v.map((x) => `<div class="list-item"><div>${new Date(x.saved_at).toLocaleString()} ${x.calibrated ? chip('ok', 'calibrated') : ''}<small class="mono">${esc((x.rules.primary ?? []).join(' | '))}</small></div></div>`).join('') || '<p class="hint">No versions.</p>';
}
