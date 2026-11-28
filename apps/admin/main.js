// Admin website: settings, samples, bank formats, records and review.
import { supabase, configured, check, loadConfigRows } from '../shared/supabase.js';
import { buildConfig } from '../../src/lib/configBuilder.js';
import { $, esc, toast } from './ui.js';
import { renderRecords } from './records.js';
import { renderSubmissions } from './submissions.js';
import { renderSamples } from './samples.js';
import { renderBanks } from './banks.js';
import { renderSettings } from './settings.js';

const VIEWS = [
  ['records', 'Shift records', renderRecords, ['admin', 'reviewer']],
  ['submissions', 'Submissions log', renderSubmissions, ['admin', 'reviewer']],
  ['samples', 'Samples & accuracy', renderSamples, ['admin', 'reviewer']],
  ['banks', 'Bank formats', renderBanks, ['admin']],
  ['settings', 'Settings', renderSettings, ['admin']],
];
const show = (id) => ['notConfigured', 'login', 'app'].forEach((s) => $(s).classList.toggle('hidden', s !== id));
const ctx = { config: null, role: null, async reloadConfig() { ctx.config = buildConfig(await loadConfigRows({ withAccounts: ctx.role === 'admin' })); } };

async function start() {
  if (!configured) return show('notConfigured');
  const { data } = await supabase.auth.getSession();
  if (!data.session) return show('login');
  await enter(data.session.user);
}

async function enter(user) {
  const profile = check(await supabase.from('profiles').select('display_name, role, active').eq('user_id', user.id).maybeSingle());
  if (!profile?.active || !['admin', 'reviewer'].includes(profile.role)) {
    await supabase.auth.signOut();
    $('loginMsg').textContent = 'This login does not have administrator access.';
    return show('login');
  }
  ctx.role = profile.role;
  await ctx.reloadConfig();
  $('who').textContent = `${profile.display_name} (${profile.role})`;
  $('signOut').classList.remove('hidden');
  const views = VIEWS.filter((v) => v[3].includes(ctx.role));
  $('tabs').innerHTML = views.map(([k, l]) => `<button type="button" data-v="${k}">${esc(l)}</button>`).join('');
  $('tabs').querySelectorAll('button').forEach((b) => (b.onclick = () => go(b.dataset.v)));
  show('app');
  go(location.hash.slice(1) || 'records');
}

async function go(key) {
  const view = VIEWS.find((v) => v[0] === key && v[3].includes(ctx.role)) ?? VIEWS[0];
  history.replaceState(null, '', `#${view[0]}`);
  $('tabs').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.v === view[0]));
  $('view').innerHTML = '<p class="hint">Loading…</p>';
  try {
    await view[2]($('view'), ctx);
  } catch (e) {
    console.error(e);
    $('view').innerHTML = `<div class="banner bad">${esc(e.message)}</div>`;
  }
}

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginMsg').textContent = 'Signing in…';
  const { data, error } = await supabase.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
  if (error) return ($('loginMsg').textContent = 'Wrong email or password.');
  $('loginMsg').textContent = '';
  try {
    await enter(data.user);
  } catch (err) {
    toast(err.message, 'bad');
  }
});
$('signOut').addEventListener('click', async () => {
  await supabase.auth.signOut();
  location.hash = '';
  location.reload();
});

start();
