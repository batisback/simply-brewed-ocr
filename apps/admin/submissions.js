// Submission log: every photo, including rejected photos, duplicates and OCR failures.
import { supabase, check } from '../shared/supabase.js';
import { $, esc, chip, openDrawer, signedUrl } from './ui.js';
import { formatPeso } from '../../src/lib/amounts.js';
import { manilaToday, addDays } from '../../src/lib/dates.js';

const STATES = { accepted: 'ok', review: 'warn', rejected: 'bad', duplicate: 'bad', duplicate_attempt: 'bad', superseded: '' };

export async function renderSubmissions(mount, { config }) {
  mount.innerHTML = `<div class="card"><div class="filters">
      <label>Cart<select id="sBranch"><option value="">All carts</option>${config.branches.map((b) => `<option value="${b.id}">${esc(b.code)}</option>`).join('')}</select></label>
      <label>Type<select id="sType"><option value="">All</option><option value="eos">Reports</option><option value="deposit">Deposit slips</option></select></label>
      <label>Result<select id="sState"><option value="">All</option>${Object.keys(STATES).map((s) => `<option>${s}</option>`).join('')}</select></label>
      <label>From<input type="date" id="sFrom"></label>
    </div><div class="tableWrap"><table class="records" id="subTable"></table></div></div>`;
  $('sFrom').value = addDays(manilaToday(), -7);
  for (const id of ['sBranch', 'sType', 'sState', 'sFrom']) $(id).onchange = () => load(config);
  load(config);
}

async function load(config) {
  let q = supabase.from('submissions').select('id, doc_type, branch_id, shift_date, shift_code, state, submitted_at, submitted_by, amount, bank_id, image_path, result').gte('shift_date', $('sFrom').value).order('submitted_at', { ascending: false }).limit(300);
  if ($('sBranch').value) q = q.eq('branch_id', $('sBranch').value);
  if ($('sType').value) q = q.eq('doc_type', $('sType').value);
  if ($('sState').value) q = q.eq('state', $('sState').value);
  const rows = check(await q);
  const people = check(await supabase.from('profiles').select('user_id, display_name'));
  const who = (id) => people.find((p) => p.user_id === id)?.display_name ?? '?';
  const code = (id) => config.branches.find((b) => b.id === id)?.code ?? '?';
  $('subTable').innerHTML = `<thead><tr><th>Received</th><th>Cart</th><th>Shift</th><th>Type</th><th>Result</th><th class="num">Amount</th><th>By</th><th>Main issue</th></tr></thead><tbody>${
    rows.map((s, i) => {
      const top = (s.result?.issues ?? []).find((x) => ['retake', 'review'].includes(x.severity));
      return `<tr class="click" data-i="${i}"><td>${new Date(s.submitted_at).toLocaleString()}</td><td>${esc(code(s.branch_id))}</td><td>${esc(s.shift_date)} ${esc(s.shift_code)}</td>
        <td>${s.doc_type === 'eos' ? 'Report' : 'Slip'}</td><td>${chip(STATES[s.state], s.state)}</td><td class="num">${formatPeso(s.amount)}</td><td>${esc(who(s.submitted_by))}</td><td class="src">${esc(top?.message ?? '')}</td></tr>`;
    }).join('') || '<tr><td colspan="8" class="hint">No submissions.</td></tr>'
  }</tbody>`;
  $('subTable').querySelectorAll('tr.click').forEach((tr) => (tr.onclick = () => openSubmission(rows[+tr.dataset.i])));
}

async function openSubmission(s) {
  const url = await signedUrl(s.image_path);
  const full = check(await supabase.from('submissions').select('ocr').eq('id', s.id).single());
  const text = full.ocr?.responses?.[0]?.fullTextAnnotation?.text ?? '(OCR not run)';
  openDrawer(`<h2>${s.doc_type === 'eos' ? 'Report' : 'Deposit slip'} · ${esc(s.shift_date)} ${esc(s.shift_code)} ${chip(STATES[s.state], s.state)}</h2>
    <div class="photos">${url ? `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="photo"></a>` : '<p class="hint">No photo</p>'}
      <div><ul class="issues">${(s.result?.issues ?? []).map((i) => `<li>${chip(i.severity === 'retake' ? 'bad' : 'warn', i.severity)} ${esc(i.message)}</li>`).join('') || '<li>No issues</li>'}</ul>
      <details><summary>Raw OCR text</summary><pre>${esc(text)}</pre></details></div></div>`);
}
