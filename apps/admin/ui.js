// Small UI helpers for the admin website.
import { supabase, check } from '../shared/supabase.js';

export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const h = (html) => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
};
export const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const STATUS_CHIP = {
  matched: 'ok', manually_reviewed: 'ok', awaiting_eos_report: '', awaiting_deposit_slip: '', missing_report: 'bad',
  amount_discrepancy: 'bad', incorrect_bank_account: 'bad', duplicate_submission_detected: 'bad', overdue_deposit: 'bad',
  ocr_verification_required: 'warn', correction_required: 'warn',
};
export const chip = (cls, text) => `<span class="chip ${cls ?? ''}">${esc(text)}</span>`;

export function toast(msg, cls = 'ok') {
  const el = h(`<div class="banner ${cls}" style="position:fixed;bottom:16px;left:16px;right:16px;max-width:560px;margin:auto;z-index:20;box-shadow:0 4px 18px rgba(0,0,0,.2)">${esc(msg)}</div>`);
  document.body.append(el);
  setTimeout(() => el.remove(), cls === 'bad' ? 6000 : 2500);
}

export function openDrawer(html) {
  const d = h(`<div class="drawer"><div><div class="row-between"><span></span><button type="button" class="btn small" data-close>Close ✕</button></div>${html}</div></div>`);
  d.addEventListener('click', (e) => {
    if (e.target === d || e.target.closest('[data-close]')) d.remove();
  });
  document.body.append(d);
  return d.firstElementChild;
}

export function downloadCsv(filename, rows) {
  const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = filename;
  a.click();
}

export async function signedUrl(path) {
  if (!path) return '';
  const { data } = await supabase.storage.from('documents').createSignedUrl(path, 900);
  return data?.signedUrl ?? '';
}

/**
 * Generic add/edit table for a settings table.
 * columns: [{ key, label, type: 'text'|'bool'|'number'|'date'|'select'|'weekdays', options: [[value,label]], required, readOnlyOnEdit, placeholder }]
 */
export async function crudTable(mount, opts) {
  const { table, key, columns, order, title, help, transform, onSaved } = opts;
  mount.innerHTML = `<div class="card"><div class="row-between"><h2>${esc(title)}</h2><button type="button" class="btn small primary" data-add>+ Add</button></div>
    ${help ? `<p class="hint">${help}</p>` : ''}<div data-form></div><div class="tableWrap"><table class="records" data-table></table></div></div>`;
  const formBox = mount.querySelector('[data-form]');
  const tableEl = mount.querySelector('[data-table]');
  const rows = check(await supabase.from(table).select('*').order(order ?? key));
  const fmt = (c, v) => {
    if (c.type === 'bool') return v === false ? chip('bad', 'no') : chip('ok', 'yes');
    if (c.type === 'weekdays') return v?.length ? v.map((d) => WEEKDAY_NAMES[d]).join(', ') : 'every day';
    if (c.type === 'select') return esc(c.options.find((o) => String(o[0]) === String(v ?? ''))?.[1] ?? v ?? '');
    return esc(v ?? '');
  };
  tableEl.innerHTML = `<thead><tr>${columns.map((c) => `<th>${esc(c.label)}</th>`).join('')}<th></th></tr></thead><tbody>${
    rows.map((r, i) => `<tr>${columns.map((c) => `<td>${fmt(c, r[c.key])}</td>`).join('')}<td class="right"><button type="button" class="btn small" data-edit="${i}">Edit</button></td></tr>`).join('') ||
    `<tr><td colspan="${columns.length + 1}" class="hint">None yet.</td></tr>`
  }</tbody>`;

  const openForm = (row) => {
    const editing = Boolean(row);
    row ??= {};
    formBox.innerHTML = `<form class="inline-form card" style="background:var(--bg)">${columns.map((c) => {
      const v = row[c.key];
      const ro = editing && c.readOnlyOnEdit ? 'readonly' : '';
      if (c.type === 'bool') return `<label class="check"><input type="checkbox" name="${c.key}" ${v !== false ? 'checked' : ''}> ${esc(c.label)}</label>`;
      if (c.type === 'select') return `<label>${esc(c.label)}<select name="${c.key}">${c.options.map(([ov, ol]) => `<option value="${esc(ov)}" ${String(ov) === String(v ?? '') ? 'selected' : ''}>${esc(ol)}</option>`).join('')}</select></label>`;
      if (c.type === 'weekdays') return `<div><label>${esc(c.label)}</label><div class="weekdays">${WEEKDAY_NAMES.map((n, d) => `<label><input type="checkbox" name="${c.key}" value="${d}" ${v?.includes(d) ? 'checked' : ''}>${n}</label>`).join('')}</div><span class="hint">None ticked = every day</span></div>`;
      return `<label>${esc(c.label)}<input name="${c.key}" type="${c.type === 'number' ? 'number' : c.type === 'date' ? 'date' : 'text'}" value="${esc(v ?? '')}" ${c.required ? 'required' : ''} ${ro} placeholder="${esc(c.placeholder ?? '')}"></label>`;
    }).join('')}
      <div class="row-between" style="grid-column:1/-1"><button type="button" class="btn small" data-cancel>Cancel</button><button type="submit" class="btn primary small">Save</button></div></form>`;
    const form = formBox.querySelector('form');
    form.querySelector('[data-cancel]').onclick = () => (formBox.innerHTML = '');
    form.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      let out = {};
      for (const c of columns) {
        if (c.type === 'bool') out[c.key] = form.elements[c.key].checked;
        else if (c.type === 'weekdays') {
          const days = fd.getAll(c.key).map(Number);
          out[c.key] = days.length ? days : null;
        } else if (c.type === 'number') out[c.key] = fd.get(c.key) === '' ? null : Number(fd.get(c.key));
        else out[c.key] = String(fd.get(c.key) ?? '').trim() || null;
      }
      if (transform) out = transform(out);
      try {
        const res = editing
          ? await supabase.from(table).update(out).eq(key, row[key])
          : await supabase.from(table).insert(out);
        check(res);
        toast('Saved');
        if (onSaved) await onSaved();
        else crudTable(mount, opts);
      } catch (err) {
        toast(err.message, 'bad');
      }
    };
  };
  mount.querySelector('[data-add]').onclick = () => openForm(null);
  tableEl.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => openForm(rows[+b.dataset.edit])));
  return rows;
}
