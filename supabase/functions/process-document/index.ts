// Processes one photo: end-of-shift report, deposit slip, or admin test sample.
// The Google Vision key lives only here (Supabase secret GOOGLE_VISION_API_KEY).
import { processSubmission, HttpError } from '../_shared/backend/processSubmission.js';
import { buildConfig } from '../_shared/lib/configBuilder.js';
import { hamming } from '../_shared/lib/duplicates.js';
import { cors, json, serviceClientAndUser, check } from '../_shared/http.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

const ACTIVE = ['accepted', 'review'];

function makeDeps(db: SupabaseClient) {
  const keyOf = (r: { shift_date: string; shift_code: string; branches?: { code: string } }) => `${r.branches?.code}|${r.shift_date}|${r.shift_code}`;
  return {
    async loadConfig() {
      const [settings, branches, shifts, holidays, bankFormats, bankAccounts, assignments] = await Promise.all([
        db.from('settings').select('key, value'),
        db.from('branches').select('id, code, name, active'),
        db.from('shifts').select('code, name, active, sort_order').order('sort_order'),
        db.from('holidays').select('holiday_date'),
        db.from('bank_formats').select('id, name, rules, calibrated, updated_at'),
        db.from('bank_accounts').select('id, bank_id, account_number, holder, active'),
        db.from('account_assignments').select('bank_account_id, branch_id, shift_weekdays, active'),
      ].map((p) => p.then(check)));
      return buildConfig({ settings, branches, shifts, holidays, bankFormats, bankAccounts, assignments });
    },
    async getProfile(userId: string) {
      return check(await db.from('profiles').select('role, active').eq('user_id', userId).maybeSingle());
    },
    async userHasBranch(userId: string, branchId: string) {
      const rows = check(await db.from('user_branches').select('branch_id').eq('user_id', userId).eq('branch_id', branchId));
      return rows.length > 0;
    },
    async callVision(base64: string) {
      const key = Deno.env.get('GOOGLE_VISION_API_KEY');
      if (!key) throw new HttpError(503, 'OCR is not configured yet (GOOGLE_VISION_API_KEY secret missing).');
      const res = await fetch(`https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requests: [{ image: { content: base64 }, features: [{ type: 'DOCUMENT_TEXT_DETECTION' }], imageContext: { languageHints: ['en'] } }] }),
        signal: AbortSignal.timeout(30000),
      });
      const body = await res.json().catch(() => ({}));
      const err = body.error ?? body.responses?.[0]?.error;
      if (!res.ok || err) throw new HttpError(502, `OCR service error: ${err?.message ?? res.status}`);
      return body;
    },
    async putImage(path: string, base64: string) {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      check(await db.storage.from('documents').upload(path, bytes, { contentType: 'image/jpeg', upsert: false }));
    },
    async sha256(base64: string) {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
    },
    async findDuplicateSlips({ sha256, fingerprints, dhash, recordKey }: { sha256: string | null; fingerprints: { type: string; key: string }[]; dhash: string | null; recordKey: string }) {
      const cols = 'id, image_sha256, image_dhash, fingerprints, shift_date, shift_code, branches(code)';
      const base = () => db.from('submissions').select(cols).eq('doc_type', 'deposit').in('state', ACTIVE);
      const hits: { type: string; severity: string; otherRecordKey: string; distance?: number }[] = [];
      const seen = new Set<string>();
      const add = (h: (typeof hits)[number]) => {
        if (h.otherRecordKey === recordKey || seen.has(h.otherRecordKey)) return;
        seen.add(h.otherRecordKey);
        hits.push(h);
      };
      if (sha256) for (const r of check(await base().eq('image_sha256', sha256))) add({ type: 'exact_image', severity: 'block', otherRecordKey: keyOf(r) });
      if (fingerprints.length) {
        for (const r of check(await base().overlaps('fingerprints', fingerprints.map((f) => f.key)))) {
          const fp = fingerprints.find((f) => r.fingerprints.includes(f.key));
          add({ type: fp?.type ?? 'same_validation', severity: 'block', otherRecordKey: keyOf(r) });
        }
      }
      if (dhash) {
        const since = new Date(Date.now() - 60 * 86400000).toISOString();
        for (const r of check(await base().not('image_dhash', 'is', null).gte('submitted_at', since).limit(5000))) {
          const d = hamming(dhash, r.image_dhash);
          if (d <= 4) add({ type: 'similar_image', severity: 'review', distance: d, otherRecordKey: keyOf(r) });
        }
      }
      return hits;
    },
    async getOrCreateRecord(branchId: string, shiftDate: string, shift: string) {
      check(await db.from('shift_records').upsert({ branch_id: branchId, shift_date: shiftDate, shift_code: shift }, { onConflict: 'branch_id,shift_date,shift_code', ignoreDuplicates: true }));
      return check(await db.from('shift_records').select('*').eq('branch_id', branchId).eq('shift_date', shiftDate).eq('shift_code', shift).single());
    },
    async activeSubmission(recordId: string, docType: string) {
      return check(await db.from('submissions').select('id, result').eq('record_id', recordId).eq('doc_type', docType).in('state', ACTIVE).maybeSingle());
    },
    async insertSubmission(row: Record<string, unknown>) {
      return check(await db.from('submissions').insert(row).select('id').single());
    },
    async supersede(id: string, by: string) {
      check(await db.from('submissions').update({ state: 'superseded', superseded_by: by, superseded_at: new Date().toISOString() }).eq('id', id));
    },
    async updateRecord(id: string, patch: Record<string, unknown>) {
      check(await db.from('shift_records').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id));
    },
    async insertSample(row: Record<string, unknown>) {
      return check(await db.from('samples').insert(row).select('id, kind, bank_id, result, created_at').single());
    },
    newId: () => crypto.randomUUID(),
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const { db, user } = await serviceClientAndUser(req);
    if (!user) return json(401, { error: 'Please sign in again.' });
    const input = await req.json();
    return json(200, await processSubmission({ input, user, deps: makeDeps(db) }));
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    return json(status, { error: (e as Error).message });
  }
});
