// Settings: carts, shifts, bank accounts and assignments, holidays, logins, rules.
import { supabase, check, callFunction } from '../shared/supabase.js';
import { $, esc, chip, toast, crudTable } from './ui.js';

const SUBTABS = [
  ['branches', 'Carts'],
  ['shifts', 'Shifts'],
  ['accounts', 'Bank accounts'],
  ['holidays', 'Holidays'],
  ['users', 'Logins'],
  ['rules', 'Rules (advanced)'],
];

export async function renderSettings(mount, ctx, sub = 'branches') {
  mount.innerHTML = `<div class="tabs subtabs">${SUBTABS.map(([k, l]) => `<button type="button" data-sub="${k}" class="${k === sub ? 'active' : ''}">${l}</button>`).join('')}</div><div id="settingsBody"></div>`;
  mount.querySelectorAll('[data-sub]').forEach((b) => (b.onclick = () => renderSettings(mount, ctx, b.dataset.sub)));
  const body = $('settingsBody');
  const after = async () => ctx.reloadConfig();
  if (sub === 'branches') return branches(body, ctx);
  if (sub === 'shifts') {
    await crudTable(body, {
      table: 'shifts', key: 'code', order: 'sort_order', title: 'Shifts',
      help: 'Shift codes staff choose from (e.g. AM, PM). Deposit deadlines per shift are under Rules → depositSchedule.',
      columns: [{ key: 'code', label: 'Code', required: true, readOnlyOnEdit: true }, { key: 'name', label: 'Name', required: true }, { key: 'sort_order', label: 'Order', type: 'number' }, { key: 'active', label: 'Active', type: 'bool' }],
      transform: (r) => ({ ...r, code: r.code?.toUpperCase() }),
      onSaved: async () => { await after(); return renderSettings(mount, ctx, 'shifts'); },
    });
    return after();
  }
  if (sub === 'accounts') return accounts(body, ctx);
  if (sub === 'holidays') {
    await crudTable(body, {
      table: 'holidays', key: 'holiday_date', title: 'Bank holidays',
      help: 'Deposit deadlines skip these dates (and the closed weekdays in Rules → depositSchedule). Add each year’s official holidays.',
      columns: [{ key: 'holiday_date', label: 'Date', type: 'date', required: true, readOnlyOnEdit: true }, { key: 'name', label: 'Name', required: true }],
      onSaved: async () => { await after(); return renderSettings(mount, ctx, 'holidays'); },
    });
    return after();
  }
  if (sub === 'users') return users(body, ctx);
  if (sub === 'rules') return rules(body, ctx);
}

async function branches(body, ctx) {
  await crudTable(body, {
    table: 'branches', key: 'id', order: 'code', title: 'Carts',
    help: 'Cart codes as written on the end-of-shift report (e.g. CP360). Deactivate instead of deleting; history is kept.',
    columns: [{ key: 'code', label: 'Code', required: true, placeholder: 'CP360' }, { key: 'name', label: 'Name', required: true }, { key: 'active', label: 'Active', type: 'bool' }],
    transform: (r) => ({ ...r, code: r.code?.toUpperCase() }),
    onSaved: () => branches(body, ctx),
  });
  body.insertAdjacentHTML('beforeend', `<div class="card"><h2>Add many carts at once</h2><p class="hint">One per line: <code>CODE, Name</code></p>
    <textarea id="bulkCarts" rows="5" placeholder="CP361, Cart CP361&#10;MOA2, Mall of Asia 2"></textarea><button type="button" class="btn" id="bulkAdd">Add carts</button></div>`);
  $('bulkAdd').onclick = async () => {
    const rows = $('bulkCarts').value.split('\n').map((l) => l.split(',').map((x) => x.trim())).filter(([c]) => c).map(([code, ...name]) => ({ code: code.toUpperCase(), name: name.join(', ') || code.toUpperCase() }));
    try {
      check(await supabase.from('branches').upsert(rows, { onConflict: 'code', ignoreDuplicates: true }));
      toast(`${rows.length} cart(s) added`);
      await ctx.reloadConfig();
      branches(body, ctx);
    } catch (e) {
      toast(e.message, 'bad');
    }
  };
  await ctx.reloadConfig();
}

async function accounts(body, ctx) {
  const banks = check(await supabase.from('bank_formats').select('id, name').order('name'));
  const branchesRows = check(await supabase.from('branches').select('id, code').order('code'));
  body.innerHTML = '<div id="acctBox"></div><div id="assignBox"></div>';
  const accts = await crudTable($('acctBox'), {
    table: 'bank_accounts', key: 'id', order: 'bank_id', title: 'Company deposit accounts',
    help: 'Only administrators can see these numbers. Slips are checked against them.',
    columns: [{ key: 'bank_id', label: 'Bank', type: 'select', options: banks.map((b) => [b.id, b.name]) }, { key: 'account_number', label: 'Account number', required: true }, { key: 'holder', label: 'Account holder', required: true }, { key: 'active', label: 'Active', type: 'bool' }],
    transform: (r) => ({ ...r, account_number: r.account_number?.replace(/\D/g, '') }),
    onSaved: async () => { await ctx.reloadConfig(); return accounts(body, ctx); },
  });
  await crudTable($('assignBox'), {
    table: 'account_assignments', key: 'id', order: 'bank_account_id', title: 'Which account each shift deposits to',
    help: 'Based on the weekday of the <b>shift</b> (not the deposit day). Example: Fri → BDO account; Sat–Thu → Security Bank account; cart blank = all carts.',
    columns: [
      { key: 'bank_account_id', label: 'Account', type: 'select', options: accts.map((a) => [a.id, `${a.bank_id} …${a.account_number.slice(-4)} (${a.holder})`]) },
      { key: 'branch_id', label: 'Cart', type: 'select', options: [['', 'All carts'], ...branchesRows.map((b) => [b.id, b.code])] },
      { key: 'shift_weekdays', label: 'Shift weekdays', type: 'weekdays' },
      { key: 'active', label: 'Active', type: 'bool' },
    ],
    onSaved: async () => { await ctx.reloadConfig(); return accounts(body, ctx); },
  });
}

async function users(body, ctx) {
  body.innerHTML = `<div class="card"><div class="row-between"><h2>Logins</h2><button type="button" class="btn small primary" id="uAdd">+ Add login</button></div>
    <p class="hint">One login per cart for the staff app (role “cart”), plus named logins for administrators and reviewers. Cart logins use a simple username such as <code>cp360</code>.</p>
    <div id="uForm"></div><div class="tableWrap"><table class="records" id="uTable"></table></div></div>`;
  let list = [];
  try {
    list = await callFunction('admin-users', { action: 'list' });
  } catch (e) {
    $('uTable').innerHTML = `<tr><td class="hint">${esc(e.message)}</td></tr>`;
  }
  const code = (id) => ctx.config.branches.find((b) => b.id === id)?.code ?? '?';
  $('uTable').innerHTML = `<thead><tr><th>Login</th><th>Name</th><th>Role</th><th>Carts</th><th>Active</th><th>Last sign-in</th><th></th></tr></thead><tbody>${
    list.map((u, i) => `<tr><td>${esc(u.login)}</td><td>${esc(u.display_name)}</td><td>${esc(u.role ?? '—')}</td><td>${esc(u.branch_ids.map(code).join(', '))}</td>
      <td>${u.active ? chip('ok', 'yes') : chip('bad', 'no')}</td><td>${u.last_sign_in_at ? new Date(u.last_sign_in_at).toLocaleString() : '—'}</td><td><button type="button" class="btn small" data-i="${i}">Edit</button></td></tr>`).join('')
  }</tbody>`;
  const open = (u) => {
    $('uForm').innerHTML = `<form class="inline-form card" style="background:var(--bg)">
      <label>Login<input name="login" value="${esc(u?.login ?? '')}" ${u ? 'readonly' : 'required'} placeholder="cp360 or name@email.com" autocapitalize="none"></label>
      <label>Display name<input name="display_name" value="${esc(u?.display_name ?? '')}" required placeholder="Cart CP360"></label>
      <label>Role<select name="role">${['cart', 'reviewer', 'admin'].map((r) => `<option ${u?.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
      <label>${u ? 'New password (optional)' : 'Password'}<input name="password" type="text" minlength="8" ${u ? '' : 'required'} autocomplete="new-password"></label>
      <label class="check"><input type="checkbox" name="active" ${u?.active === false ? '' : 'checked'}> Active</label>
      <div style="grid-column:1/-1"><label>Carts (for cart logins)</label><div class="weekdays">${ctx.config.branches.map((b) => `<label><input type="checkbox" name="branch_ids" value="${b.id}" ${u?.branch_ids.includes(b.id) ? 'checked' : ''}>${esc(b.code)}</label>`).join('')}</div></div>
      <div class="row-between" style="grid-column:1/-1"><button type="button" class="btn small" data-cancel>Cancel</button><button class="btn primary small" type="submit">Save</button></div></form>`;
    const f = $('uForm').querySelector('form');
    f.querySelector('[data-cancel]').onclick = () => ($('uForm').innerHTML = '');
    f.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(f);
      try {
        await callFunction('admin-users', {
          action: u ? 'update' : 'create', user_id: u?.user_id, login: fd.get('login'), display_name: fd.get('display_name'), role: fd.get('role'),
          password: fd.get('password') || undefined, active: f.active.checked, branch_ids: fd.getAll('branch_ids'),
        });
        toast('Login saved');
        users(body, ctx);
      } catch (err) {
        toast(err.message, 'bad');
      }
    };
  };
  $('uAdd').onclick = () => open(null);
  $('uTable').querySelectorAll('[data-i]').forEach((b) => (b.onclick = () => open(list[+b.dataset.i])));
}

const RULE_HELP = {
  eos: 'End-of-shift report: label words, required fields, Summary-box position, cross-checks, the total formula and the expected-deposit formula.',
  depositSchedule: 'Deposit deadlines: bank business days after each shift (0 = same day), cut-off time, closed weekdays (0 = Sunday). Holidays are on their own tab.',
  reconciliation: 'toleranceCentavos: allowed difference between expected and deposited cash (0 = must match exactly; 100 = ₱1.00).',
  deposit: 'Deposit slip checks: minimum OCR confidence, maximum plausible amount, how late a deposit may be before review, whether the account number must be readable.',
  imageQuality: 'On-phone photo checks: sharpness, brightness, glare and size thresholds. Tune using the metrics of real good and bad photos.',
  duplicates: 'dhashThreshold: how similar two slip photos must look to be flagged for review (lower = stricter).',
  bankFormats: 'minCalibrationSamples: slips with correct values needed before a bank format can be calibrated.',
  dateOrder: '"MDY" (month/day/year, Philippine default) or "DMY" for numeric dates.',
};

async function rules(body, ctx) {
  const rows = check(await supabase.from('settings').select('key, value, updated_at').order('key'));
  body.innerHTML = `<div class="card"><h2>Rules</h2><p class="hint">Advanced settings used by the OCR checks. Changes apply to new submissions immediately. Re-check accuracy on the Samples page after any change.</p></div>
    ${rows.map((r) => `<div class="card"><details><summary><b>${esc(r.key)}</b> — <span class="hint">${esc(RULE_HELP[r.key] ?? '')}</span></summary>
      <textarea class="mono" rows="${Math.min(30, JSON.stringify(r.value, null, 2).split('\n').length + 1)}" data-key="${esc(r.key)}">${esc(JSON.stringify(r.value, null, 2))}</textarea>
      <div class="row-between"><span class="hint">Last changed ${new Date(r.updated_at).toLocaleString()}</span><button type="button" class="btn small primary" data-save="${esc(r.key)}">Save ${esc(r.key)}</button></div></details></div>`).join('')}`;
  body.querySelectorAll('[data-save]').forEach((b) => (b.onclick = async () => {
    const key = b.dataset.save;
    let value;
    try {
      value = JSON.parse(body.querySelector(`textarea[data-key="${key}"]`).value);
    } catch (e) {
      return toast(`Not valid JSON: ${e.message}`, 'bad');
    }
    try {
      check(await supabase.from('settings').update({ value, updated_at: new Date().toISOString() }).eq('key', key));
      await ctx.reloadConfig();
      toast(`${key} saved`);
    } catch (e) {
      toast(e.message, 'bad');
    }
  }));
}
