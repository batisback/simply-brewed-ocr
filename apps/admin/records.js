// Records dashboard: every shift's report + deposit, exceptions first, with review.
import { supabase, check } from '../shared/supabase.js';
import { $, esc, chip, STATUS_CHIP, openDrawer, downloadCsv, signedUrl, toast } from './ui.js';
import { formatPeso } from '../../src/lib/amounts.js';
import { STATUS_LABELS } from '../../src/lib/reconcile.js';
import { manilaToday, addDays } from '../../src/lib/dates.js';

const LABELS = { ...STATUS_LABELS, missing_report: 'Missing report' };
const EXCEPTIONS = ['missing_report', 'overdue_deposit', 'amount_discrepancy', 'incorrect_bank_account', 'ocr_verification_required', 'duplicate_submission_detected', 'correction_required'];
let state = { status: 'exceptions' };

export async function renderRecords(mount, ctx) {
  const { config } = ctx;
  mount.innerHTML = `<div class="card">
    <div class="filters">
      <label>Cart<select id="fBranch"><option value="">All carts</option>${config.branches.map((b) => `<option value="${b.id}">${esc(b.code)}</option>`).join('')}</select></label>
      <label>From<input type="date" id="fFrom"></label>
      <label>To<input type="date" id="fTo"></label>
      <label>Shift<select id="fShift"><option value="">All</option>${config.shifts.map((s) => `<option>${esc(s.code)}</option>`).join('')}</select></label>
      <label>Bank<select id="fBank"><option value="">All</option>${config.banks.banks.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select></label>
    </div>
    <div class="kpis" id="kpis"></div>
    <div class="row-between"><span class="hint" id="count"></span><button type="button" class="btn small" id="csv">Export CSV</button></div>
    <div class="tableWrap"><table class="records" id="recTable"></table></div></div>`;
  $('fFrom').value = state.from ?? addDays(manilaToday(), -14);
  $('fTo').value = state.to ?? manilaToday();
  for (const id of ['fBranch', 'fShift', 'fBank']) $(id).value = state[id] ?? '';
  for (const id of ['fBranch', 'fFrom', 'fTo', 'fShift', 'fBank']) $(id).onchange = () => load(ctx);
  await load(ctx);
}

async function load(ctx) {
  const { config } = ctx;
  Object.assign(state, { from: $('fFrom').value, to: $('fTo').value, fBranch: $('fBranch').value, fShift: $('fShift').value, fBank: $('fBank').value });
  let q = supabase.from('shift_records').select('*').gte('shift_date', state.from).lte('shift_date', state.to).order('shift_date', { ascending: false });
  if (state.fBranch) q = q.eq('branch_id', state.fBranch);
  if (state.fShift) q = q.eq('shift_code', state.fShift);
  const records = check(await q);
  let sq = supabase.from('submissions').select('record_id, doc_type, bank_id, deposit_date, state').gte('shift_date', state.from).lte('shift_date', state.to).in('state', ['accepted', 'review', 'duplicate']);
  if (state.fBranch) sq = sq.eq('branch_id', state.fBranch);
  const subs = check(await sq);
  const now = new Date();
  const branchCode = Object.fromEntries(config.branches.map((b) => [b.id, b.code]));

  let rows = records.map((r) => {
    const dep = subs.find((s) => s.record_id === r.id && s.doc_type === 'deposit');
    const hasEos = subs.some((s) => s.record_id === r.id && s.doc_type === 'eos');
    let status = r.status;
    if (status === 'awaiting_deposit_slip' && r.deadline && new Date(r.deadline) < now) status = 'overdue_deposit';
    if (!hasEos && !['manually_reviewed', 'correction_required', 'duplicate_submission_detected'].includes(status)) status = 'awaiting_eos_report';
    return { ...r, code: branchCode[r.branch_id] ?? '?', status, bank: dep?.bank_id ?? '', depositDate: dep?.deposit_date ?? '' };
  });
  // Shifts with no record at all = report never submitted.
  const have = new Set(records.map((r) => `${r.branch_id}|${r.shift_date}|${r.shift_code}`));
  // Only days before today: today's shifts may still be running.
  for (let d = state.from; d <= state.to && d < manilaToday(); d = addDays(d, 1)) {
    for (const b of config.branches) {
      if (state.fBranch && b.id !== state.fBranch) continue;
      for (const s of config.shifts) {
        if (state.fShift && s.code !== state.fShift) continue;
        if (!have.has(`${b.id}|${d}|${s.code}`)) rows.push({ id: null, branch_id: b.id, code: b.code, shift_date: d, shift_code: s.code, status: 'missing_report' });
      }
    }
  }
  if (state.fBank) rows = rows.filter((r) => r.bank === state.fBank);
  rows.sort((a, b) => b.shift_date.localeCompare(a.shift_date) || a.code.localeCompare(b.code) || a.shift_code.localeCompare(b.shift_code));

  const counts = {};
  for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
  const exceptions = rows.filter((r) => EXCEPTIONS.includes(r.status)).length;
  const kpi = (key, label, n) => `<div class="kpi ${state.status === key ? 'active' : ''}" data-k="${key}"><b>${n}</b><span>${esc(label)}</span></div>`;
  $('kpis').innerHTML = kpi('exceptions', 'Need attention', exceptions) + kpi('', 'All shifts', rows.length) +
    Object.keys(LABELS).filter((k) => counts[k]).map((k) => kpi(k, LABELS[k], counts[k])).join('');
  $('kpis').querySelectorAll('.kpi').forEach((el) => (el.onclick = () => { state.status = el.dataset.k; load(ctx); }));

  const shown = state.status === 'exceptions' ? rows.filter((r) => EXCEPTIONS.includes(r.status)) : state.status ? rows.filter((r) => r.status === state.status) : rows;
  $('count').textContent = `${shown.length} shift(s) shown`;
  $('recTable').innerHTML = `<thead><tr><th>Date</th><th>Shift</th><th>Cart</th><th class="num">Expected</th><th class="num">Deposited</th><th class="num">Diff</th><th>Bank</th><th>Deposit date</th><th>Status</th></tr></thead><tbody>${
    shown.map((r, i) => `<tr class="${r.id ? 'click' : ''}" data-i="${i}"><td>${esc(r.shift_date)}</td><td>${esc(r.shift_code)}</td><td>${esc(r.code)}</td>
      <td class="num">${formatPeso(r.expected_deposit)}</td><td class="num">${formatPeso(r.actual_deposit)}</td><td class="num">${formatPeso(r.difference)}</td>
      <td>${esc(r.bank)}</td><td>${esc(r.depositDate)}</td><td>${chip(STATUS_CHIP[r.status], LABELS[r.status] ?? r.status)}</td></tr>`).join('') ||
    '<tr><td colspan="9" class="hint">Nothing here. 🎉</td></tr>'
  }</tbody>`;
  $('recTable').querySelectorAll('tr.click').forEach((tr) => (tr.onclick = () => openRecord(shown[+tr.dataset.i], ctx)));
  $('csv').onclick = () => downloadCsv(`simply-brewed-shifts-${state.from}-to-${state.to}.csv`, [
    ['Shift date', 'Shift', 'Cart', 'Expected deposit', 'Actual deposit', 'Difference', 'Bank', 'Bank deposit date', 'Status', 'Review note'],
    ...shown.map((r) => [r.shift_date, r.shift_code, r.code, cents(r.expected_deposit), cents(r.actual_deposit), cents(r.difference), r.bank, r.depositDate, LABELS[r.status] ?? r.status, r.review_note ?? '']),
  ]);
}
const cents = (c) => (c == null ? '' : (c / 100).toFixed(2));

export async function openRecord(r, ctx) {
  const subs = check(await supabase.from('submissions').select('id, doc_type, state, submitted_at, submitted_by, image_path, result, amount, bank_id, deposit_date, deposit_time, reference').eq('record_id', r.id).order('submitted_at'));
  const people = check(await supabase.from('profiles').select('user_id, display_name'));
  const who = (id) => people.find((p) => p.user_id === id)?.display_name ?? '?';
  const box = openDrawer(`<h2>${esc(r.code)} · ${esc(r.shift_date)} · ${esc(r.shift_code)} ${chip(STATUS_CHIP[r.status], LABELS[r.status] ?? r.status)}</h2>
    <table class="kv"><tbody>
      <tr><td>Expected deposit (report)</td><td class="num">${formatPeso(r.expected_deposit)}</td></tr>
      <tr><td>Bank-validated deposit</td><td class="num">${formatPeso(r.actual_deposit)}</td></tr>
      <tr><td>Difference</td><td class="num">${formatPeso(r.difference)}</td></tr>
      <tr><td>Deposit deadline</td><td>${r.deadline ? new Date(r.deadline).toLocaleString() : '—'}</td></tr>
      ${(r.notes ?? []).map((n) => `<tr><td>Note</td><td>${esc(n)}</td></tr>`).join('')}
      ${r.review_note ? `<tr><td>Review note</td><td>${esc(r.review_note)} (${r.reviewed_at ? new Date(r.reviewed_at).toLocaleString() : ''})</td></tr>` : ''}
    </tbody></table>
    <div class="photos" id="docPhotos"></div>
    <div class="card"><h2>Review</h2>
      <p class="hint">Use this after checking the photos. Your reason is saved in the audit log. A matching deposit slip is documentary evidence only, not proof the funds reached the bank.</p>
      <form id="reviewForm" class="inline-form">
        <label>Decision<select name="status"><option value="manually_reviewed">Reviewed – OK</option><option value="correction_required">Correction required</option></select></label>
        <label>Correct expected deposit (₱, optional)<input name="expected" inputmode="decimal"></label>
        <label>Correct deposited amount (₱, optional)<input name="actual" inputmode="decimal"></label>
        <label style="grid-column:1/-1">Reason (required)<input name="note" required minlength="3"></label>
        <button class="btn primary" type="submit">Save review</button>
      </form></div>
    <details><summary>All submissions for this shift (${subs.length})</summary><div class="tableWrap"><table class="records">${subs.map((s) =>
      `<tr><td>${s.doc_type === 'eos' ? 'Report' : 'Slip'}</td><td>${esc(s.state)}</td><td>${new Date(s.submitted_at).toLocaleString()}</td><td>${esc(who(s.submitted_by))}</td><td class="num">${formatPeso(s.amount)}</td></tr>`).join('')}</table></div></details>`);

  const active = ['eos', 'deposit'].map((t) => [...subs].reverse().find((s) => s.doc_type === t && ['accepted', 'review', 'duplicate'].includes(s.state)));
  for (const s of active) {
    if (!s) continue;
    const url = await signedUrl(s.image_path);
    const res = s.result ?? {};
    const lines = s.doc_type === 'eos'
      ? Object.entries(res.fields ?? {}).map(([k, f]) => `<tr><td>${esc(ctx.config.eos.labels?.[k] ?? k)}</td><td class="num">${formatPeso(f.centavos)}</td><td>${esc(f.status)}${f.crossCheck ? ` · ${esc(f.crossCheck.label)} ${formatPeso(f.crossCheck.centavos)}` : ''}</td></tr>`).join('')
      : `<tr><td>Bank</td><td colspan="2">${esc(res.bank?.name ?? '—')}</td></tr><tr><td>Validated amount</td><td class="num">${formatPeso(res.amount?.centavos)}</td><td>${esc(res.amount?.status ?? '')}</td></tr>
         <tr><td>Deposit date/time</td><td colspan="2">${esc(s.deposit_date ?? '—')} ${esc(s.deposit_time ?? '')}</td></tr><tr><td>Account</td><td colspan="2">${esc(res.account?.raw ?? '—')}</td></tr><tr><td>Reference</td><td colspan="2">${esc(s.reference ?? '—')}</td></tr>`;
    box.querySelector('#docPhotos').insertAdjacentHTML('beforeend', `<div class="card"><h2>${s.doc_type === 'eos' ? 'End-of-shift report' : 'Deposit slip'} ${chip(s.state === 'accepted' ? 'ok' : 'warn', s.state)}</h2>
      ${url ? `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="photo"></a>` : '<p class="hint">No photo.</p>'}
      <table class="kv">${lines}</table>
      <ul class="issues">${(res.issues ?? []).map((i) => `<li>${chip(i.severity === 'review' || i.severity === 'warning' ? 'warn' : i.severity === 'retake' ? 'bad' : '', i.severity)} ${esc(i.message)}</li>`).join('')}</ul></div>`);
  }

  box.querySelector('#reviewForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const pesos = (v) => (String(v).trim() ? Math.round(parseFloat(String(v).replace(/,/g, '')) * 100) : null);
    try {
      check(await supabase.rpc('review_record', { p_record: r.id, p_status: f.get('status'), p_note: f.get('note'), p_expected: pesos(f.get('expected')), p_actual: pesos(f.get('actual')) }));
      toast('Review saved');
      box.parentElement.remove();
      load(ctx);
    } catch (err) {
      toast(err.message, 'bad');
    }
  };
}
