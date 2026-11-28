// Phase 1 OCR proof-of-concept server. Zero dependencies (Node 20+).
//
//   GOOGLE_VISION_API_KEY=... node src/server.js
//
// The API key stays on the server; the browser never sees it.
// Every run is saved under data/runs/<id>/ (image, raw Vision JSON, result)
// so parsing rules can be re-tested later without paying for OCR again.

import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { processDocument, recordKey, refreshReconciliation } from './pipeline.js';
import { loadConfig, loadBanks, ROOT } from './config.js';
import { listDepositRuns, testFormat, saveFormat } from './bankFormats.js';

const DATA = join(ROOT, 'data');
const RUNS = join(DATA, 'runs');
const STORE = join(DATA, 'store.json');

// Minimal .env support.
if (existsSync(join(ROOT, '.env'))) {
  for (const line of readFileSync(join(ROOT, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const API_KEY = process.env.GOOGLE_VISION_API_KEY ?? '';
const PASSWORD = process.env.POC_PASSWORD ?? '';
const PORT = +(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '127.0.0.1';
const config = () => loadConfig();

mkdirSync(RUNS, { recursive: true });
const loadStore = () => (existsSync(STORE) ? JSON.parse(readFileSync(STORE, 'utf8')) : { records: {}, slipIndex: [], attempts: [] });
const saveStore = (s) => writeFileSync(STORE, JSON.stringify(s, null, 2));

async function callVision(base64) {
  if (!API_KEY) throw Object.assign(new Error('GOOGLE_VISION_API_KEY is not set. Use "saved Vision JSON" or "paste OCR text" mode, or set the key.'), { status: 400 });
  const res = await fetch(`https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(API_KEY)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      requests: [{ image: { content: base64 }, features: [{ type: 'DOCUMENT_TEXT_DETECTION' }], imageContext: { languageHints: ['en'] } }],
    }),
    signal: AbortSignal.timeout(30000),
  });
  const json = await res.json().catch(() => ({}));
  const err = json.error ?? json.responses?.[0]?.error;
  if (!res.ok || err) throw Object.assign(new Error(`Vision API error: ${err?.message ?? res.status}`), { status: 502 });
  return json;
}

/** Add a deposit slip to the test set (bank format editor). Not linked to any shift record. */
async function handleSample(body) {
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}_${randomBytes(3).toString('hex')}`;
  const dir = join(RUNS, runId);
  mkdirSync(dir, { recursive: true });
  const meta = { runId, docType: 'deposit', sample: true, branchCode: body.branchCode ?? null, shiftDate: body.shiftDate || null, shift: body.shift ?? null, receivedAt: new Date().toISOString() };
  let vision;
  if (body.visionJson) vision = body.visionJson;
  else if (body.imageBase64) {
    writeFileSync(join(dir, 'image.jpg'), Buffer.from(body.imageBase64, 'base64'));
    vision = await callVision(body.imageBase64);
  } else if (body.ocrText) vision = { responses: [{ fullTextAnnotation: { text: body.ocrText } }] };
  else throw Object.assign(new Error('Provide a photo, a saved Vision JSON, or OCR text'), { status: 400 });
  if (body.imageBase64 && !existsSync(join(dir, 'image.jpg'))) writeFileSync(join(dir, 'image.jpg'), Buffer.from(body.imageBase64, 'base64'));
  writeFileSync(join(dir, 'vision.json'), JSON.stringify(vision));
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
  return { runId };
}

let queue = Promise.resolve(); // serialise writes to the JSON store (the database does this in Phase 2)

async function handleProcess(body) {
  const cfg = config();
  const { docType, branchCode, shiftDate, shift } = body;
  if (!['eos', 'deposit'].includes(docType)) throw Object.assign(new Error('docType must be eos or deposit'), { status: 400 });
  if (!cfg.branches.some((b) => b.code === branchCode)) throw Object.assign(new Error('Unknown branch'), { status: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(shiftDate ?? '')) throw Object.assign(new Error('Invalid shift date'), { status: 400 });
  if (!cfg.shifts.some((s) => s.code === shift)) throw Object.assign(new Error('Unknown shift'), { status: 400 });

  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}_${randomBytes(3).toString('hex')}`;
  const dir = join(RUNS, runId);
  mkdirSync(dir, { recursive: true });
  const meta = { runId, docType, branchCode, shiftDate, shift, receivedAt: new Date().toISOString(), clientQuality: body.clientQuality ?? null };
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2));

  let sha256 = null;
  if (body.imageBase64) {
    const buf = Buffer.from(body.imageBase64, 'base64');
    sha256 = createHash('sha256').update(buf).digest('hex');
    writeFileSync(join(dir, 'image.jpg'), buf);
  }

  // Pre-OCR gate: do not pay for OCR on a photo the phone already judged unusable.
  if (body.imageBase64 && body.clientQuality?.verdict === 'reject' && !body.force) {
    const result = { ...meta, ocrSkipped: true, outcome: 'retake', issues: body.clientQuality.issues };
    writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 2));
    return result;
  }

  let vision;
  let ocrSource;
  if (body.visionJson) [vision, ocrSource] = [body.visionJson, 'saved-json'];
  else if (body.imageBase64) [vision, ocrSource] = [await callVision(body.imageBase64), 'google-vision'];
  else if (body.ocrText) [vision, ocrSource] = [{ responses: [{ fullTextAnnotation: { text: body.ocrText } }] }, 'pasted-text'];
  else throw Object.assign(new Error('Provide a photo, a saved Vision JSON, or OCR text'), { status: 400 });
  writeFileSync(join(dir, 'vision.json'), JSON.stringify(vision));

  const run = () => {
    const store = loadStore();
    const result = processDocument({
      vision,
      meta: { ...meta, sha256, dhash: body.clientQuality?.dhash ?? null, ocrSource },
      clientIssues: body.clientQuality?.issues ?? [],
      replace: Boolean(body.replace),
      store,
      config: cfg,
    });
    saveStore(store);
    writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 2));
    return result;
  };
  const p = queue.then(run);
  queue = p.catch(() => {});
  return p;
}

function recordsView() {
  const cfg = config();
  const store = loadStore();
  return Object.values(store.records)
    .map((r) => ({ ...refreshReconciliation(r, cfg), key: recordKey(r) }))
    .sort((a, b) => (a.shiftDate === b.shiftDate ? a.key.localeCompare(b.key) : b.shiftDate.localeCompare(a.shiftDate)));
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };

function sendJson(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function serveFile(res, base, rel) {
  const path = normalize(join(base, rel));
  if (!path.startsWith(base) || !existsSync(path)) return sendJson(res, 404, { error: 'not found' });
  res.writeHead(200, { 'content-type': MIME[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(path));
}

async function readBody(req, limit = 20 * 1024 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Upload too large'), { status: 413 });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function authorised(req) {
  if (!PASSWORD) return true;
  const m = (req.headers.authorization ?? '').match(/^Basic (.+)$/);
  if (!m) return false;
  const pass = Buffer.from(m[1], 'base64').toString().split(':').slice(1).join(':');
  const a = Buffer.from(pass);
  const b = Buffer.from(PASSWORD);
  return a.length === b.length && timingSafeEqual(a, b);
}

const server = createServer(async (req, res) => {
  try {
    if (!authorised(req)) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="Simply Brewed OCR PoC"' });
      return res.end();
    }
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (req.method === 'GET' && p === '/api/config') {
      const cfg = config();
      return sendJson(res, 200, {
        branches: cfg.branches, shifts: cfg.shifts, imageQuality: cfg.imageQuality, duplicates: cfg.duplicates,
        eosLabels: cfg.eos.labels, visionConfigured: Boolean(API_KEY), minCalibrationSamples: cfg.bankFormats.minCalibrationSamples,
      });
    }
    // ── Bank format editor ──
    if (req.method === 'GET' && p === '/api/banks') return sendJson(res, 200, loadBanks());
    if (req.method === 'GET' && p === '/api/deposit-runs') return sendJson(res, 200, listDepositRuns());
    if (req.method === 'POST' && p === '/api/samples') return sendJson(res, 200, await handleSample(await readBody(req)));
    if (req.method === 'POST' && p === '/api/banks/test') {
      const body = await readBody(req);
      return sendJson(res, 200, testFormat(body.format ?? {}, { runId: body.runId }));
    }
    if (req.method === 'POST' && p === '/api/banks/save') {
      const r = saveFormat((await readBody(req)).format ?? {});
      return sendJson(res, r.ok ? 200 : 400, r);
    }
    if (req.method === 'POST' && p === '/api/process') return sendJson(res, 200, await handleProcess(await readBody(req)));
    if (req.method === 'GET' && p === '/api/records') return sendJson(res, 200, recordsView());
    if (req.method === 'POST' && p === '/api/reset') {
      saveStore({ records: {}, slipIndex: [], attempts: [] });
      return sendJson(res, 200, { ok: true });
    }
    const runMatch = p.match(/^\/api\/runs\/([\w-]+)\/(image|expected)$/);
    if (runMatch) {
      const dir = join(RUNS, runMatch[1]);
      if (!existsSync(dir)) return sendJson(res, 404, { error: 'run not found' });
      if (runMatch[2] === 'image' && req.method === 'GET') return serveFile(res, dir, 'image.jpg');
      if (runMatch[2] === 'expected' && req.method === 'POST') {
        writeFileSync(join(dir, 'expected.json'), JSON.stringify(await readBody(req), null, 2));
        return sendJson(res, 200, { ok: true });
      }
    }
    if (req.method === 'GET' && p === '/api/runs') {
      return sendJson(res, 200, readdirSync(RUNS).sort().reverse().slice(0, 200));
    }
    if (req.method === 'GET' && p.startsWith('/lib/')) return serveFile(res, join(ROOT, 'src/lib'), p.slice(5));
    if (req.method === 'GET') return serveFile(res, join(ROOT, 'public'), p === '/' ? 'index.html' : p.slice(1));
    sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    if (!e.status) console.error(e);
    sendJson(res, e.status ?? 500, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Simply Brewed OCR PoC on http://${HOST}:${PORT}`);
  console.log(API_KEY ? 'Google Vision: key configured' : 'Google Vision: NO KEY - only saved-JSON and pasted-text modes will work');
  if (HOST !== '127.0.0.1' && !PASSWORD) console.warn('WARNING: listening on the network without POC_PASSWORD set.');
});
