// In-memory stand-in for @supabase/supabase-js, used ONLY for automated UI
// tests of the admin website and staff app (npm run build:mock). It runs the
// real server-side processing (src/backend/processSubmission.js) and mimics
// the database's unique rules. OCR text is supplied by the test through
// window.__ocrQueue. State is kept in localStorage so page reloads persist.
import { processSubmission } from '../../src/backend/processSubmission.js';
import { buildConfig } from '../../src/lib/configBuilder.js';
import { hamming } from '../../src/lib/duplicates.js';
import poc from '../../config/poc-config.json';
import banks from '../../config/banks.json';

const KEY = 'mock-supabase-db';
const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

function seed() {
  const { holidays, ...schedule } = poc.depositSchedule;
  const admin = uuid();
  const cart = uuid();
  const cp = uuid();
  const t3 = uuid();
  return {
    users: [
      { id: admin, email: 'admin@example.com', password: 'admin1234' },
      { id: cart, email: 'cp360@carts.simplybrewed.app', password: 'cart1234' },
    ],
    profiles: [{ user_id: admin, display_name: 'Test Admin', role: 'admin', active: true }, { user_id: cart, display_name: 'Cart CP360', role: 'cart', active: true }],
    branches: [{ id: cp, code: 'CP360', name: 'Cart CP360', active: true }, { id: t3, code: 'T3', name: 'Cart T3', active: true }],
    user_branches: [{ user_id: cart, branch_id: cp }],
    shifts: [{ code: 'AM', name: 'AM shift', sort_order: 0, active: true }, { code: 'PM', name: 'PM shift', sort_order: 1, active: true }],
    settings: [['dateOrder', poc.dateOrder], ['eos', poc.eos], ['deposit', poc.deposit], ['reconciliation', poc.reconciliation], ['depositSchedule', schedule], ['imageQuality', poc.imageQuality], ['duplicates', poc.duplicates], ['bankFormats', poc.bankFormats]]
      .map(([key, value]) => ({ key, value, updated_at: now() })),
    holidays: holidays.map((d) => ({ holiday_date: d, name: 'Holiday' })),
    bank_formats: banks.banks.map(({ id, name, calibrated, ...rules }) => ({ id, name, rules, calibrated, updated_at: now() })),
    bank_format_versions: [],
    bank_accounts: [],
    account_assignments: [],
    shift_records: [],
    submissions: [],
    samples: [],
    images: {},
  };
}
const load = () => {
  const stored = localStorage.getItem(KEY);
  if (stored) return JSON.parse(stored);
  const fresh = seed();
  localStorage.setItem(KEY, JSON.stringify(fresh));
  return fresh;
};
let db = load();
const save = () => localStorage.setItem(KEY, JSON.stringify(db));
let session = JSON.parse(sessionStorage.getItem(`${KEY}-session`) ?? 'null');

const ACTIVE = (s) => ['accepted', 'review'].includes(s.state);
function uniqueCheck(table, row) {
  if (table !== 'submissions' || !ACTIVE(row)) return;
  const clash = db.submissions.some((s) => s.id !== row.id && ACTIVE(s) && ((s.record_id === row.record_id && s.doc_type === row.doc_type) ||
    (row.doc_type === 'deposit' && s.doc_type === 'deposit' && row.image_sha256 && s.image_sha256 === row.image_sha256)));
  if (clash) throw { code: '23505', message: 'duplicate key value violates unique constraint' };
}
function decorate(table, row) {
  if (table === 'shift_records') return { ...row, difference: row.actual_deposit != null && row.expected_deposit != null ? row.actual_deposit - row.expected_deposit : null };
  if (table === 'submissions' || table === 'shift_records') return { ...row, branches: { code: db.branches.find((b) => b.id === row.branch_id)?.code } };
  return row;
}

class Query {
  constructor(table) {
    Object.assign(this, { table, filters: [], op: 'select', card: null, orderBy: null, lim: null, payload: null, opts: {} });
  }
  select() { if (this.op === 'select') this.op = 'select'; this.returning = true; return this; }
  eq(c, v) { this.filters.push((r) => String(r[c]) === String(v)); return this; }
  in(c, vs) { this.filters.push((r) => vs.map(String).includes(String(r[c]))); return this; }
  gte(c, v) { this.filters.push((r) => r[c] >= v); return this; }
  lte(c, v) { this.filters.push((r) => r[c] <= v); return this; }
  not(c, op, v) { this.filters.push((r) => (op === 'is' && v === null ? r[c] != null : r[c] !== v)); return this; }
  overlaps(c, vs) { this.filters.push((r) => (r[c] ?? []).some((x) => vs.includes(x))); return this; }
  order(c, o = {}) { this.orderBy = [c, o.ascending !== false]; return this; }
  limit(n) { this.lim = n; return this; }
  maybeSingle() { this.card = 'maybe'; return this; }
  insert(rows) { this.op = 'insert'; this.payload = [].concat(rows); return this; }
  update(p) { this.op = 'update'; this.payload = p; return this; }
  upsert(rows, opts = {}) { this.op = 'upsert'; this.payload = [].concat(rows); this.opts = opts; return this; }
  delete() { this.op = 'delete'; return this; }
  then(res, rej) { return Promise.resolve().then(() => this.run()).then(res, rej); }
  run() {
    db = load(); // other tabs (staff app / admin site) may have written
    try {
      const t = (db[this.table] ??= []);
      const match = (r) => this.filters.every((f) => f(r));
      let data = null;
      if (this.op === 'select') data = t.filter(match).map((r) => decorate(this.table, r));
      if (this.op === 'insert') {
        data = this.payload.map((r) => {
          const row = { id: uuid(), created_at: now(), submitted_at: now(), ...r };
          if (this.table === 'shift_records') Object.assign(row, { status: row.status ?? 'awaiting_deposit_slip', notes: row.notes ?? [] });
          uniqueCheck(this.table, row);
          if (this.table === 'branches' && t.some((b) => b.code === row.code)) throw { code: '23505', message: 'duplicate key value violates unique constraint "branches_code_key"' };
          t.push(row);
          if (this.table === 'bank_formats') db.bank_format_versions.push({ bank_id: row.id, rules: row.rules, calibrated: row.calibrated, saved_at: now() });
          return row;
        });
      }
      if (this.op === 'update') {
        data = t.filter(match).map((r) => {
          const next = { ...r, ...this.payload };
          uniqueCheck(this.table, next);
          Object.assign(r, this.payload);
          if (this.table === 'bank_formats') db.bank_format_versions.push({ bank_id: r.id, rules: r.rules, calibrated: r.calibrated, saved_at: now() });
          return r;
        });
      }
      if (this.op === 'upsert') {
        const keys = (this.opts.onConflict ?? (this.table === 'profiles' ? 'user_id' : this.table === 'settings' ? 'key' : 'id')).split(',');
        data = this.payload.map((r) => {
          const existing = t.find((x) => keys.every((k) => x[k] === r[k]));
          if (existing) {
            if (!this.opts.ignoreDuplicates) Object.assign(existing, r, this.table === 'bank_formats' ? { updated_at: now() } : {});
            if (this.table === 'bank_formats') db.bank_format_versions.push({ bank_id: existing.id, rules: existing.rules, calibrated: existing.calibrated, saved_at: now() });
            return existing;
          }
          const row = { id: uuid(), ...r };
          if (this.table === 'shift_records') Object.assign(row, { status: 'awaiting_deposit_slip', notes: [] });
          if (this.table === 'bank_formats') db.bank_format_versions.push({ bank_id: row.id, rules: row.rules, calibrated: row.calibrated, saved_at: now() });
          t.push(row);
          return row;
        });
      }
      if (this.op === 'delete') {
        if (['submissions', 'shift_records'].includes(this.table)) throw { message: `Deleting ${this.table} rows is not allowed` };
        db[this.table] = t.filter((r) => !match(r));
      }
      if (this.op !== 'select') save();
      if (Array.isArray(data) && this.orderBy) {
        const [c, asc] = this.orderBy;
        data.sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (asc ? 1 : -1));
      }
      if (Array.isArray(data) && this.lim) data = data.slice(0, this.lim);
      if (this.card) {
        if (data.length > 1) throw { message: 'more than one row' };
        data = data[0] ?? null;
        if (this.card === 'one' && !data) throw { message: 'no rows' };
      }
      return { data, error: null };
    } catch (e) {
      return { data: null, error: { code: e.code, message: e.message } };
    }
  }
}
Query.prototype.single = function single() { this.card = 'one'; return this; };

function deps() {
  const q = (t) => new Query(t);
  const ok = async (p) => {
    const r = await p;
    if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
    return r.data;
  };
  return {
    loadConfig: async () => buildConfig({ settings: db.settings, branches: db.branches, shifts: db.shifts, holidays: db.holidays, bankFormats: db.bank_formats, bankAccounts: db.bank_accounts, assignments: db.account_assignments }),
    getProfile: async (id) => db.profiles.find((p) => p.user_id === id) ?? null,
    userHasBranch: async (u, b) => db.user_branches.some((x) => x.user_id === u && x.branch_id === b),
    callVision: async () => {
      const text = (window.__ocrQueue ?? []).shift();
      if (text == null) throw Object.assign(new Error('mock OCR: no text queued'), { status: 502 });
      return { responses: [{ fullTextAnnotation: { text } }] };
    },
    putImage: async (path, b64) => {
      db.images[path] = b64.length > 400000 ? b64.slice(0, 0) : b64; // keep localStorage small
      save();
    },
    sha256: async (b64) => {
      const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(b64));
      return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, '0')).join('');
    },
    findDuplicateSlips: async ({ sha256, fingerprints, dhash, recordKey }) => {
      const hits = [];
      for (const s of db.submissions.filter((x) => x.doc_type === 'deposit' && ACTIVE(x))) {
        const key = `${db.branches.find((b) => b.id === s.branch_id).code}|${s.shift_date}|${s.shift_code}`;
        if (key === recordKey) continue;
        if (sha256 && s.image_sha256 === sha256) hits.push({ type: 'exact_image', severity: 'block', otherRecordKey: key });
        else if (fingerprints.some((f) => s.fingerprints.includes(f.key))) hits.push({ type: 'same_validation', severity: 'block', otherRecordKey: key });
        else if (dhash && s.image_dhash && hamming(dhash, s.image_dhash) <= 4) hits.push({ type: 'similar_image', severity: 'review', otherRecordKey: key });
      }
      return hits;
    },
    getOrCreateRecord: async (b, d, s) => {
      await ok(q('shift_records').upsert({ branch_id: b, shift_date: d, shift_code: s }, { onConflict: 'branch_id,shift_date,shift_code', ignoreDuplicates: true }));
      return db.shift_records.find((r) => r.branch_id === b && r.shift_date === d && r.shift_code === s);
    },
    activeSubmission: async (rid, t) => db.submissions.find((s) => s.record_id === rid && s.doc_type === t && ACTIVE(s)) ?? null,
    insertSubmission: async (row) => (await ok(q('submissions').insert(row)))[0],
    supersede: async (id, by) => ok(q('submissions').update({ state: 'superseded', superseded_by: by, superseded_at: now() }).eq('id', id)),
    updateRecord: async (id, patch) => ok(q('shift_records').update({ ...patch, updated_at: now() }).eq('id', id)),
    insertSample: async (row) => (await ok(q('samples').insert({ ...row, created_at: now() })))[0],
    newId: uuid,
  };
}

async function adminUsers(body, user) {
  const me = db.profiles.find((p) => p.user_id === user.id);
  if (me?.role !== 'admin') return [403, { error: 'Administrators only.' }];
  if (body.action === 'list') {
    return [200, db.users.map((u) => {
      const p = db.profiles.find((x) => x.user_id === u.id);
      return { user_id: u.id, login: u.email.endsWith('@carts.simplybrewed.app') ? u.email.split('@')[0] : u.email, display_name: p?.display_name, role: p?.role, active: p?.active, branch_ids: db.user_branches.filter((l) => l.user_id === u.id).map((l) => l.branch_id), last_sign_in_at: null };
    })];
  }
  let id = body.user_id;
  if (body.action === 'create') {
    const email = body.login.includes('@') ? body.login : `${body.login}@carts.simplybrewed.app`;
    if (db.users.some((u) => u.email === email)) return [400, { error: 'A user with this email address has already been registered' }];
    id = uuid();
    db.users.push({ id, email, password: body.password });
  } else if (body.password) db.users.find((u) => u.id === id).password = body.password;
  db.profiles = db.profiles.filter((p) => p.user_id !== id).concat({ user_id: id, display_name: body.display_name, role: body.role, active: body.active !== false });
  db.user_branches = db.user_branches.filter((l) => l.user_id !== id).concat((body.role === 'cart' ? body.branch_ids : []).map((b) => ({ user_id: id, branch_id: b })));
  save();
  return [200, { ok: true, user_id: id }];
}

export function createClient() {
  return {
    auth: {
      getSession: async () => ({ data: { session } }),
      signInWithPassword: async ({ email, password }) => {
        const u = db.users.find((x) => x.email === email && x.password === password);
        if (!u) return { data: {}, error: { message: 'Invalid login credentials' } };
        session = { user: { id: u.id, email: u.email } };
        sessionStorage.setItem(`${KEY}-session`, JSON.stringify(session));
        return { data: { user: session.user, session }, error: null };
      },
      signOut: async () => {
        session = null;
        sessionStorage.removeItem(`${KEY}-session`);
        return { error: null };
      },
    },
    from: (t) => new Query(t),
    rpc: async (name, p) => {
      db = load();
      if (name !== 'review_record') return { data: null, error: { message: 'unknown rpc' } };
      const me = db.profiles.find((x) => x.user_id === session?.user.id);
      if (!['admin', 'reviewer'].includes(me?.role)) return { data: null, error: { message: 'Only reviewers can review records' } };
      if ((p.p_note ?? '').trim().length < 3) return { data: null, error: { message: 'A reason is required' } };
      const r = db.shift_records.find((x) => x.id === p.p_record);
      Object.assign(r, { status: p.p_status, review_note: p.p_note, reviewed_by: me.user_id, reviewed_at: now(), expected_deposit: p.p_expected ?? r.expected_deposit, actual_deposit: p.p_actual ?? r.actual_deposit });
      save();
      return { data: r, error: null };
    },
    functions: {
      invoke: async (name, { body }) => {
        db = load();
        const fail = (status, error) => ({ data: null, error: { message: `Edge Function returned ${status}`, context: { json: async () => ({ error }) } } });
        if (!session) return fail(401, 'Please sign in again.');
        if (name === 'admin-users') {
          const [st, out] = await adminUsers(body, session.user);
          return st === 200 ? { data: out, error: null } : fail(st, out.error);
        }
        try {
          return { data: JSON.parse(JSON.stringify(await processSubmission({ input: body, user: session.user, deps: deps() }))), error: null };
        } catch (e) {
          return fail(e.status ?? 500, e.message);
        }
      },
    },
    storage: {
      from: () => ({
        createSignedUrl: async (path) => (db = load(), { data: { signedUrl: db.images[path] ? `data:image/jpeg;base64,${db.images[path]}` : '' }, error: null }),
      }),
    },
  };
}
