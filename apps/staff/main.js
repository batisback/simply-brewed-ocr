// Staff app (Android APK via Capacitor, and also usable in a phone browser).
import { supabase, configured, loginToEmail, check, callFunction, loadConfigRows } from '../shared/supabase.js';
import { preparePhoto } from '../shared/photo.js';
import { buildConfig } from '../../src/lib/configBuilder.js';
import { formatPeso } from '../../src/lib/amounts.js';
import { manilaToday, addDays } from '../../src/lib/dates.js';
import { STATUS_LABELS } from '../../src/lib/reconcile.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const SCREENS = ['notConfigured', 'login', 'home', 'submit', 'result'];
const show = (id) => SCREENS.forEach((s) => $(s).classList.toggle('hidden', s !== id));
const STATUS_CHIP = { matched: 'ok', manually_reviewed: 'ok', amount_discrepancy: 'bad', incorrect_bank_account: 'bad', duplicate_submission_detected: 'bad', overdue_deposit: 'bad', ocr_verification_required: 'warn', correction_required: 'warn' };

let cfg;
let myBranches = [];
let kind = 'eos';
let photo = null;
const remember = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const recall = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

async function start() {
  if (!configured) return show('notConfigured');
  const { data } = await supabase.auth.getSession();
  if (!data.session) return show('login');
  try {
    await loadMe(data.session.user);
    show('home');
    loadLists();
  } catch (e) {
    $('loginMsg').textContent = e.message;
    await supabase.auth.signOut();
    show('login');
  }
}

async function loadMe(user) {
  const profile = check(await supabase.from('profiles').select('display_name, role, active').eq('user_id', user.id).maybeSingle());
  if (!profile?.active) throw new Error('This login is not active. Ask your administrator.');
  cfg = buildConfig(await loadConfigRows());
  if (profile.role === 'cart') {
    const links = check(await supabase.from('user_branches').select('branch_id').eq('user_id', user.id));
    myBranches = cfg.branches.filter((b) => links.some((l) => l.branch_id === b.id));
  } else {
    myBranches = cfg.branches; // admins/reviewers may submit for any cart
  }
  if (!myBranches.length) throw new Error('No cart is assigned to this login. Ask your administrator.');
  $('who').textContent = profile.display_name;
  $('signOut').classList.remove('hidden');
  $('branch').innerHTML = myBranches.map((b) => `<option value="${b.id}">${esc(b.code)} — ${esc(b.name)}</option>`).join('');
  const last = recall('sb.branch');
  if (last && myBranches.some((b) => b.id === last)) $('branch').value = last;
  $('shift').innerHTML = cfg.shifts.map((s) => `<option value="${esc(s.code)}">${esc(s.code)}</option>`).join('');
}

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginMsg').textContent = 'Signing in…';
  const { data, error } = await supabase.auth.signInWithPassword({ email: loginToEmail($('loginName').value), password: $('loginPass').value });
  if (error) return ($('loginMsg').textContent = 'Wrong login or password.');
  $('loginMsg').textContent = '';
  try {
    await loadMe(data.user);
    show('home');
    loadLists();
  } catch (err) {
    $('loginMsg').textContent = err.message;
    await supabase.auth.signOut();
  }
});
$('signOut').addEventListener('click', async () => {
  await supabase.auth.signOut();
  $('signOut').classList.add('hidden');
  $('who').textContent = 'Shift reports & deposits';
  show('login');
});
$('branch').addEventListener('change', () => {
  remember('sb.branch', $('branch').value);
  loadLists();
});
$('refresh').addEventListener('click', loadLists);

async function loadLists() {
  const branchId = $('branch').value;
  const since = addDays(manilaToday(), -14);
  const [records, subs] = await Promise.all([
    supabase.from('shift_records').select('id, shift_date, shift_code, status, expected_deposit, actual_deposit').eq('branch_id', branchId).gte('shift_date', since).order('shift_date', { ascending: false }).then(check),
    supabase.from('submissions').select('doc_type, shift_date, shift_code, state, submitted_at, result').eq('branch_id', branchId).gte('shift_date', since).order('submitted_at', { ascending: false }).limit(30).then(check),
  ]);
  const pending = records.filter((r) => ['awaiting_deposit_slip', 'overdue_deposit'].includes(r.status));
  $('pending').innerHTML = pending.map((r) => `<div class="list-item"><div>${esc(r.shift_date)} · ${esc(r.shift_code)}<small>Expected deposit ${formatPeso(r.expected_deposit)}</small></div>
      <div><span class="chip ${STATUS_CHIP[r.status] ?? ''}">${esc(STATUS_LABELS[r.status])}</span></div></div>`).join('') || '<p class="hint">Nothing pending. 👍</p>';
  const stateLabel = { accepted: ['ok', 'Accepted'], review: ['warn', 'Being checked'], rejected: ['bad', 'Photo rejected'], duplicate: ['bad', 'Duplicate'], duplicate_attempt: ['bad', 'Already submitted'], superseded: ['', 'Replaced'] };
  $('recent').innerHTML = subs.map((s) => {
    const [c, l] = stateLabel[s.state] ?? ['', s.state];
    return `<div class="list-item"><div>${s.doc_type === 'eos' ? '📋 Report' : '🏦 Deposit'} · ${esc(s.shift_date)} ${esc(s.shift_code)}<small>${new Date(s.submitted_at).toLocaleString()}</small></div><div><span class="chip ${c}">${l}</span></div></div>`;
  }).join('') || '<p class="hint">No submissions in the last 14 days.</p>';
}

// ── Submit flow ──
document.querySelectorAll('[data-start]').forEach((b) => b.addEventListener('click', () => openSubmit(b.dataset.start)));
document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => { show('home'); loadLists(); }));

function openSubmit(k) {
  kind = k;
  photo = null;
  $('preview').classList.add('hidden');
  $('submitTitle').textContent = k === 'eos' ? 'End-of-Shift Report' : 'Bank Deposit Slip';
  $('dateLabel').textContent = k === 'eos' ? 'Shift date' : 'Original shift date (not the bank date)';
  $('submitHint').textContent = k === 'eos'
    ? 'Photograph only the end-of-shift report, flat, filling the screen, in good light.'
    : 'Photograph only the deposit slip, with the bank’s printed validation clearly visible. Do not include the report.';
  $('shiftDate').value = manilaToday();
  $('shiftDate').max = manilaToday();
  const hour = new Date(Date.now() + 8 * 3600e3).getUTCHours();
  $('shift').value = cfg.shifts.some((s) => s.code === 'PM') && (k === 'deposit' || hour >= 14) ? 'PM' : cfg.shifts[0].code;
  if (k === 'deposit') $('shiftDate').value = addDays(manilaToday(), -1);
  show('submit');
}

$('camera').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  $('photoCheck').className = 'banner';
  $('photoCheck').textContent = 'Checking photo…';
  $('preview').classList.remove('hidden');
  photo = await preparePhoto(file, cfg.imageQuality);
  $('previewImg').src = photo.url;
  const v = photo.quality.verdict;
  $('photoCheck').className = `banner ${v === 'ok' ? 'ok' : v === 'warn' ? 'warn' : 'bad'}`;
  $('photoCheck').textContent = v === 'reject' ? 'Please retake this photo.' : v === 'warn' ? 'Photo is usable, but check the warnings.' : 'Photo looks good.';
  $('photoIssues').innerHTML = photo.quality.issues.map((i) => `<li>${esc(i.message)}</li>`).join('');
  $('send').classList.toggle('hidden', v === 'reject');
  $('cameraBtn').firstChild.textContent = '📷 Retake photo';
});

$('send').addEventListener('click', async () => {
  if (!photo) return;
  $('send').disabled = true;
  $('send').textContent = 'Sending…';
  try {
    const q = photo.quality;
    const r = await callFunction('process-document', {
      kind,
      branchId: $('branch').value,
      shiftDate: $('shiftDate').value,
      shift: $('shift').value,
      imageBase64: photo.base64,
      clientQuality: { verdict: q.verdict, issues: q.issues, metrics: q.metrics, dhash: q.dhash },
    });
    showResult(r);
  } catch (e) {
    showResult({ outcome: 'error', issues: [{ severity: 'retake', message: e.message }] });
  } finally {
    $('send').disabled = false;
    $('send').textContent = 'Send';
  }
});

function showResult(r) {
  const map = {
    accepted: ['✅', 'ok', 'Received. Thank you!'],
    review: ['🕵️', 'warn', 'Received. An administrator will check it.'],
    retake: ['📷', 'bad', 'Please retake the photo. Nothing was saved.'],
    duplicate_submission: ['⛔', 'bad', 'This shift already has one. Ask your administrator if it needs correcting.'],
    error: ['⚠️', 'bad', 'Could not send. Check your connection and try again.'],
  };
  const [icon, cls, text] = map[r.outcome] ?? map.review;
  $('resultIcon').textContent = icon;
  $('resultBanner').className = `banner ${cls}`;
  $('resultBanner').textContent = text;
  const shown = (r.issues ?? []).filter((i) => i.severity !== 'info');
  $('resultIssues').innerHTML = shown.map((i) => `<li>${esc(i.message)}</li>`).join('');
  const p = r.parsed;
  const rec = r.reconciliation;
  const rows = [];
  if (p?.expectedDepositCentavos != null) rows.push(['Cash to deposit', formatPeso(p.expectedDepositCentavos)]);
  if (p?.amount?.centavos != null) rows.push(['Deposit amount read', formatPeso(p.amount.centavos)]);
  if (p?.depositDate) rows.push(['Bank deposit date', p.depositDate]);
  if (rec) rows.push(['Status', `<span class="chip ${STATUS_CHIP[rec.status] ?? ''}">${esc(rec.label)}</span>`]);
  if (rec?.status === 'awaiting_deposit_slip' && rec.deadlineDate) rows.push(['Deposit by', rec.deadlineDate]);
  $('resultTable').innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
  $('retake').classList.toggle('hidden', !['retake', 'error'].includes(r.outcome));
  show('result');
}
$('retake').addEventListener('click', () => {
  show('submit');
  $('camera').click();
});

start();
