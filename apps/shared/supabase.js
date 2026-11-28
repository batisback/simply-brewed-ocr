// One Supabase client for the admin website and the staff app.
// __SB_URL__ / __SB_KEY__ are filled in at build time from config/public.json.
import { createClient } from '@supabase/supabase-js';

export const SB_URL = __SB_URL__;
export const configured = Boolean(__SB_URL__ && __SB_KEY__);
export const supabase = configured ? createClient(__SB_URL__, __SB_KEY__, { auth: { persistSession: true, autoRefreshToken: true } }) : null;

export const CART_DOMAIN = 'carts.simplybrewed.app';
export const loginToEmail = (login) => (login.includes('@') ? login.trim().toLowerCase() : `${login.trim().toLowerCase()}@${CART_DOMAIN}`);

/** Throw on Supabase errors so callers can use try/catch. */
export function check(res) {
  if (res.error) throw new Error(res.error.message);
  return res.data;
}

/** Call an Edge Function and surface its { error } message. */
export async function callFunction(name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    try {
      msg = (await error.context.json()).error ?? msg;
    } catch {}
    throw new Error(msg);
  }
  return data;
}

/** Loads every table the shared configuration needs (admins also get bank accounts). */
export async function loadConfigRows({ withAccounts = false } = {}) {
  const q = (t, cols, order) => supabase.from(t).select(cols).order(order ?? cols.split(',')[0].trim()).then(check);
  const [settings, branches, shifts, holidays, bankFormats] = await Promise.all([
    q('settings', 'key, value'),
    q('branches', 'id, code, name, active', 'code'),
    q('shifts', 'code, name, active, sort_order', 'sort_order'),
    q('holidays', 'holiday_date, name'),
    q('bank_formats', 'id, name, rules, calibrated, updated_at'),
  ]);
  let bankAccounts = [];
  let assignments = [];
  if (withAccounts) {
    [bankAccounts, assignments] = await Promise.all([
      q('bank_accounts', 'id, bank_id, account_number, holder, active', 'bank_id'),
      q('account_assignments', 'id, bank_account_id, branch_id, shift_weekdays, active', 'bank_account_id'),
    ]);
  }
  return { settings, branches, shifts, holidays, bankFormats, bankAccounts, assignments };
}
