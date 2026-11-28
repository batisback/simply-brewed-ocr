// Browser-only back end used by the static website (GitHub Pages).
//
// It answers the same /api/... requests as src/server.js, using the same
// parsing code, but keeps everything in this browser's IndexedDB. There is no
// server, so live Google Vision OCR is not available: a Vision API key must
// never be placed in a public web page. Photos are still quality-checked;
// OCR input comes from pasted text or a saved Vision response (.json).

import { processDocument, recordKey, refreshReconciliation } from './pipeline.js';
import { compileBanks } from './lib/banks.js';
import { testFormatOnRun, testFormatOnRuns, saveErrors, applyFormat } from './lib/bankFormatTools.js';

// ── Tiny IndexedDB key/value store ──
const dbp = new Promise((resolve, reject) => {
  const req = indexedDB.open('simply-brewed-demo', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('kv');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
async function idb(mode, fn) {
  const db = await dbp;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', mode);
    const req = fn(tx.objectStore('kv'));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}
const get = (k) => idb('readonly', (s) => s.get(k));
const set = (k, v) => idb('readwrite', (s) => s.put(v, k));
const del = (k) => idb('readwrite', (s) => s.delete(k));
const keys = () => idb('readonly', (s) => s.getAllKeys());

// ── Config ──
let baseConfig;
async function config() {
  baseConfig ??= await (await fetch('config/poc-config.json')).json();
  const banks = (await get('banks')) ?? (await (await fetch('config/banks.json')).json());
  return { ...structuredClone(baseConfig), banks, bankRules: compileBanks(banks) };
}

const newRunId = () => `${new Date().toISOString().replace(/[:.]/g, '-')}_${Math.random().toString(16).slice(2, 8)}`;
const fail = (status, message) => Object.assign(new Error(message), { status });
const NO_OCR = 'Live photo OCR is not available on the website version (an API key cannot be kept secret in a public page). ' +
  'Use "Test options" to paste OCR text or load a saved Vision response, or run the local server version for live OCR.';

async function sha256(base64) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const visionFrom = (body) => body.visionJson ?? (body.ocrText ? { responses: [{ fullTextAnnotation: { text: body.ocrText } }] } : null);

async function saveRun(runId, run) {
  await set(`run:${runId}`, run);
}
async function allRuns() {
  const ks = (await keys()).filter((k) => String(k).startsWith('run:')).sort().reverse();
  return Promise.all(ks.map((k) => get(k)));
}
const runInfo = (run) => ({ ...run.meta, runId: run.meta.runId, hasImage: Boolean(run.image), hasVision: Boolean(run.vision), expected: run.expected ?? null });

// ── Handlers ──
async function processDoc(body) {
  const cfg = await config();
  if (!cfg.branches.some((b) => b.code === body.branchCode)) throw fail(400, 'Unknown branch');
  const runId = newRunId();
  const meta = { runId, docType: body.docType, branchCode: body.branchCode, shiftDate: body.shiftDate, shift: body.shift, receivedAt: new Date().toISOString(), clientQuality: body.clientQuality ?? null };
  const image = body.imageBase64 ?? null;
  if (image && body.clientQuality?.verdict === 'reject' && !body.force) {
    await saveRun(runId, { meta, image });
    return { ...meta, ocrSkipped: true, outcome: 'retake', issues: body.clientQuality.issues };
  }
  const vision = visionFrom(body);
  if (!vision) throw fail(400, NO_OCR);
  const store = (await get('store')) ?? { records: {}, slipIndex: [], attempts: [] };
  const result = processDocument({
    vision,
    meta: { ...meta, sha256: image ? await sha256(image) : null, dhash: body.clientQuality?.dhash ?? null, ocrSource: body.visionJson ? 'saved-json' : 'pasted-text' },
    clientIssues: body.clientQuality?.issues ?? [],
    replace: Boolean(body.replace),
    store,
    config: cfg,
  });
  await set('store', store);
  await saveRun(runId, { meta, image, vision });
  return result;
}

async function records() {
  const cfg = await config();
  const store = (await get('store')) ?? { records: {} };
  return Object.values(store.records)
    .map((r) => ({ ...refreshReconciliation(r, cfg), key: recordKey(r) }))
    .sort((a, b) => (a.shiftDate === b.shiftDate ? a.key.localeCompare(b.key) : b.shiftDate.localeCompare(a.shiftDate)));
}

async function addSample(body) {
  const vision = visionFrom(body);
  if (!vision) throw fail(400, NO_OCR);
  const runId = newRunId();
  const meta = { runId, docType: 'deposit', sample: true, branchCode: body.branchCode ?? null, shiftDate: body.shiftDate || null, shift: body.shift ?? null, receivedAt: new Date().toISOString() };
  await saveRun(runId, { meta, image: body.imageBase64 ?? null, vision });
  return { runId };
}

async function depositRuns() {
  return (await allRuns()).filter((r) => r.meta.docType === 'deposit' && r.vision).map((r) => ({ info: runInfo(r), vision: r.vision }));
}

async function route(method, path, body) {
  if (method === 'GET' && path === 'api/config') {
    const cfg = await config();
    return {
      branches: cfg.branches, shifts: cfg.shifts, imageQuality: cfg.imageQuality, duplicates: cfg.duplicates, eosLabels: cfg.eos.labels,
      visionConfigured: false, staticMode: true, minCalibrationSamples: cfg.bankFormats.minCalibrationSamples,
    };
  }
  if (method === 'POST' && path === 'api/process') return processDoc(body);
  if (method === 'GET' && path === 'api/records') return records();
  if (method === 'POST' && path === 'api/reset') {
    await del('store');
    return { ok: true };
  }
  const m = path.match(/^api\/runs\/([\w-]+)\/expected$/);
  if (m && method === 'POST') {
    const run = await get(`run:${m[1]}`);
    if (!run) throw fail(404, 'run not found');
    await saveRun(m[1], { ...run, expected: body });
    return { ok: true };
  }
  if (method === 'GET' && path === 'api/banks') return (await config()).banks;
  if (method === 'GET' && path === 'api/deposit-runs') return (await depositRuns()).map((r) => r.info);
  if (method === 'POST' && path === 'api/samples') return addSample(body);
  if (method === 'POST' && path === 'api/banks/test') {
    const cfg = await config();
    if (body.runId) {
      const run = await get(`run:${body.runId}`);
      if (!run?.vision) return { errors: ['Saved slip not found.'] };
      return testFormatOnRun(body.format ?? {}, { info: runInfo(run), vision: run.vision }, cfg);
    }
    return testFormatOnRuns(body.format ?? {}, await depositRuns(), cfg);
  }
  if (method === 'POST' && path === 'api/banks/save') {
    const cfg = await config();
    const errors = saveErrors(body.format ?? {}, await depositRuns(), cfg);
    if (errors.length) return { status: 400, json: { ok: false, errors } };
    const history = (await get('bankHistory')) ?? [];
    history.push(cfg.banks);
    await set('bankHistory', history);
    const updated = applyFormat(cfg.banks, body.format, 'website-user');
    await set('banks', updated);
    return { ok: true, version: updated.version };
  }
  throw fail(404, 'not found');
}

/** fetch()-compatible entry point. */
export async function localFetch(path, opts = {}) {
  const method = (opts.method ?? 'GET').toUpperCase();
  const body = opts.body ? JSON.parse(opts.body) : {};
  try {
    const out = await route(method, path.replace(/^\.?\//, ''), body);
    const [status, json] = out && out.status && out.json ? [out.status, out.json] : [200, out];
    return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
  } catch (e) {
    if (!e.status) console.error(e);
    return new Response(JSON.stringify({ error: e.message }), { status: e.status ?? 500, headers: { 'content-type': 'application/json' } });
  }
}

export async function localImageUrl(runId) {
  const run = await get(`run:${runId}`);
  return run?.image ? `data:image/jpeg;base64,${run.image}` : '';
}
