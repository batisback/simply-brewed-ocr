// End-to-end UI test of the admin website and staff app against the in-memory
// Supabase stand-in (test/ui/mock-supabase.js). Needs Playwright + Chromium.
//   npm run build:mock && node test/ui/e2e.mjs
// (set PLAYWRIGHT_PATH to playwright's index.js if it is not resolvable)
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import assert from 'node:assert/strict';

const pw = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright');
const { chromium } = pw.default ?? pw;
const ROOT = 'dist-mock';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer((req, res) => {
  let p = join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (existsSync(p) && statSync(p).isDirectory()) p = join(p, 'index.html');
  if (!existsSync(p)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': types[extname(p)] ?? 'application/octet-stream' }).end(readFileSync(p));
}).listen(0);
const BASE = `http://127.0.0.1:${server.address().port}`;

const EOS = 'Cart: CP360\nDay: FriPM\nDate: 27 Nov 26\nSummary\nCash: 10,727\nGcash: 4,210\nStubs: —\nExpense: —\nTotal: 14,937';
const SLIP = 'BDO Unibank\nMachine Validation\n11/28/2026 10:55:21\nSavings Acct. 2222-2222-2222 Cash Deposit\nPHP 10,727.00\nCash In: 10,727.00\nHost accepted';
const METRO = 'Metrobank\nCASH DEPOSIT\nTRN DATE 11/27/2026 10:12:44\nAMOUNT DEPOSITED PHP 6,250.00\nTOTAL 6,250.00';

const browser = await chromium.launch();
const ctx = await browser.newContext();
const errors = [];
const log = (...a) => console.log('•', ...a);
const shot = (p, name, fullPage = false) => (process.env.SHOTS ? p.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage }) : null);
async function newPage(viewport) {
  const p = await ctx.newPage();
  await p.setViewportSize(viewport);
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  p.on('dialog', (d) => d.accept());
  return p;
}

// Synthetic document photos (sharp and blurred).
const helper = await newPage({ width: 400, height: 400 });
await helper.goto(`${BASE}/staff/`);
const photo = async (blur) => Buffer.from(await helper.evaluate((blur) => {
  const c = document.createElement('canvas'); c.width = 1600; c.height = 1200; const x = c.getContext('2d');
  x.fillStyle = '#6b5b4b'; x.fillRect(0, 0, 1600, 1200); x.fillStyle = '#f4f1ea'; x.fillRect(200, 100, 1200, 1000);
  x.fillStyle = '#222'; x.font = '44px monospace';
  ['Cart: CP360', 'Summary', 'Cash: 10,727', 'Total: 14,937', String(Math.random())].forEach((t, i) => x.fillText(t, 260, 220 + i * 120));
  if (!blur) return c.toDataURL('image/jpeg', 0.9).split(',')[1];
  const d = document.createElement('canvas'); d.width = 1600; d.height = 1200; const y = d.getContext('2d'); y.filter = 'blur(6px)'; y.drawImage(c, 0, 0);
  return d.toDataURL('image/jpeg', 0.9).split(',')[1];
}, blur), 'base64');
const file = async (blur) => ({ name: blur ? 'blurry.jpg' : 'photo.jpg', mimeType: 'image/jpeg', buffer: await photo(blur) });

// ── 1. Admin: settings ──
const admin = await newPage({ width: 1280, height: 900 });
await admin.goto(`${BASE}/admin/`);
await admin.fill('#email', 'admin@example.com');
await admin.fill('#password', 'admin1234');
await admin.click('#loginForm button');
await admin.waitForSelector('#tabs button');
log('admin tabs:', (await admin.$$eval('#tabs button', (b) => b.map((x) => x.textContent))).join(' | '));

await admin.click('#tabs >> text=Settings');
await admin.waitForSelector('#bulkCarts');
await admin.fill('#bulkCarts', 'MOA1, Mall of Asia 1');
await admin.click('#bulkAdd');
await admin.waitForFunction(() => document.body.textContent.includes('MOA1'));
log('bulk-added cart MOA1');

await admin.click('[data-sub=accounts]');
await admin.waitForSelector('#acctBox [data-add]');
for (const [bank, num, holder] of [['BDO', '222222222222', 'BDO Friday'], ['SECURITY_BANK', '1111111111111', 'SB Co Cafe Corp']]) {
  await admin.click('#acctBox [data-add]');
  await admin.selectOption('#acctBox select[name=bank_id]', bank);
  await admin.fill('#acctBox input[name=account_number]', num);
  await admin.fill('#acctBox input[name=holder]', holder);
  await admin.click('#acctBox button[type=submit]');
  await admin.waitForFunction((n) => document.querySelector('#acctBox').textContent.includes(n), num);
}
for (const [label, days] of [['BDO', [5]], ['SECURITY_BANK', [6, 0, 1, 2, 3, 4]]]) {
  await admin.click('#assignBox [data-add]');
  const opt = await admin.$eval('#assignBox select[name=bank_account_id]', (s, l) => [...s.options].find((o) => o.text.startsWith(l)).value, label);
  await admin.selectOption('#assignBox select[name=bank_account_id]', opt);
  for (const d of days) await admin.check(`#assignBox input[name=shift_weekdays][value="${d}"]`);
  await admin.click('#assignBox button[type=submit]');
  await admin.waitForTimeout(300);
}
log('assignments:', (await admin.textContent('#assignBox tbody')).replace(/\s+/g, ' ').trim());

await admin.click('[data-sub=users]');
await admin.waitForSelector('#uAdd');
await admin.click('#uAdd');
await admin.fill('#uForm input[name=login]', 'moa1');
await admin.fill('#uForm input[name=display_name]', 'Cart MOA1');
await admin.fill('#uForm input[name=password]', 'cart12345');
await admin.check('#uForm input[name=branch_ids] >> nth=1').catch(() => {});
await admin.click('#uForm button[type=submit]');
await admin.waitForFunction(() => document.querySelector('#uTable').textContent.includes('moa1'));
log('created cart login moa1');

// ── 2. Staff app on a phone ──
const staff = await newPage({ width: 393, height: 851 });
await staff.goto(`${BASE}/staff/`);
await staff.fill('#loginName', 'cp360');
await staff.fill('#loginPass', 'cart1234');
await staff.click('#loginForm button');
await staff.waitForSelector('#home:not(.hidden)');
log('staff signed in as', await staff.textContent('#who'), '| carts:', await staff.$$eval('#branch option', (o) => o.map((x) => x.textContent).join(', ')));
await shot(staff, 'staff-home');

async function submit(kind, date, shift, ocr, blur = false) {
  await staff.click(`[data-start=${kind}]`);
  await staff.fill('#shiftDate', date);
  await staff.selectOption('#shift', shift);
  await staff.setInputFiles('#camera', await file(blur));
  await staff.waitForFunction(() => !document.getElementById('photoCheck').textContent.startsWith('Checking'));
  if (blur) return staff.textContent('#photoCheck');
  await staff.evaluate((t) => (window.__ocrQueue = [t]), ocr);
  await staff.click('#send');
  await staff.waitForSelector('#result:not(.hidden)');
  return (await staff.textContent('#resultBanner')) + ' | ' + (await staff.textContent('#resultTable')).replace(/\s+/g, ' ');
}
const back = () => staff.click('#result [data-back]');

log('blurry photo:', await submit('eos', '2026-11-27', 'PM', EOS, true), '| send button hidden:', await staff.isHidden('#send'));
await staff.click('#submit [data-back]');
const r1 = await submit('eos', '2026-11-27', 'PM', EOS);
log('report:', r1);
assert.match(r1, /Received/);
await shot(staff, 'staff-result');
await back();
log('pending list:', (await staff.textContent('#pending')).replace(/\s+/g, ' ').trim());
const r2 = await submit('deposit', '2026-11-27', 'PM', SLIP);
log('deposit:', r2);
assert.match(r2, /Matched/);
await back();
const r3 = await submit('eos', '2026-11-27', 'PM', EOS);
log('second report same shift:', r3);
assert.match(r3, /already has one/);
await back();
const r4 = await submit('eos', '2026-11-26', 'PM', EOS);
log('report with wrong date selected:', r4.slice(0, 120));
await back();
const r5 = await submit('deposit', '2026-11-28', 'AM', SLIP);
log('same slip for another shift:', r5.slice(0, 160));
await back();

// ── 3. Admin: records, review, submissions log ──
await admin.click('#tabs >> text=Shift records');
await admin.waitForSelector('#kpis .kpi');
await admin.fill('#fFrom', '2026-11-26');
await admin.dispatchEvent('#fFrom', 'change');
await admin.waitForTimeout(400);
log('KPIs:', (await admin.textContent('#kpis')).replace(/\s+/g, ' ').trim());
await admin.click('#kpis .kpi[data-k=""]');
await admin.waitForTimeout(300);
const matchedRow = admin.locator('#recTable tr.click', { hasText: 'Matched' }).first();
log('matched row:', (await matchedRow.textContent()).replace(/\s+/g, ' ').trim());
await shot(admin, 'admin-records', true);
const exceptionRow = admin.locator('#recTable tr.click', { hasText: 'Duplicate' }).first();
await exceptionRow.click();
await admin.waitForSelector('#reviewForm');
await admin.waitForTimeout(400);
await shot(admin, 'admin-review');
await admin.fill('#reviewForm input[name=note]', 'Slip reused from CP360 27 Nov; asked cart to resubmit');
await admin.selectOption('#reviewForm select[name=status]', 'correction_required');
await admin.click('#reviewForm button');
await admin.waitForTimeout(400);
log('after review:', (await admin.locator('#recTable tr.click', { hasText: 'Correction' }).first().textContent()).replace(/\s+/g, ' ').trim());

await admin.click('#tabs >> text=Submissions log');
await admin.fill('#sFrom', '2026-11-20');
await admin.dispatchEvent('#sFrom', 'change');
await admin.waitForTimeout(400);
log('submissions log states:', (await admin.$$eval('#subTable tbody tr td:nth-child(5)', (t) => t.map((x) => x.textContent))).join(', '));

// ── 4. Samples and bank formats ──
await admin.click('#tabs >> text=Samples');
await admin.waitForSelector('#upJson', { state: 'attached' });
const vision = (t) => ({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ responses: [{ fullTextAnnotation: { text: t } }] })) });
await admin.setInputFiles('#upJson', [{ ...vision(SLIP), name: 'bdo-1.json' }, { ...vision(METRO), name: 'metro-1.json' }]);
await admin.waitForFunction(() => document.getElementById('upStatus').textContent.includes('added'));
log('upload:', await admin.textContent('#upStatus'));
await admin.locator('#smTable tr', { hasText: 'bdo-1' }).locator('button').click();
await admin.waitForSelector('#truthForm');
await admin.click('#truthForm button');
await admin.waitForTimeout(400);
log('sample stats:', (await admin.textContent('#smStats')).replace(/\s+/g, ' ').trim());

await admin.click('#tabs >> text=Bank formats');
await admin.waitForSelector('#bfSelect');
await admin.selectOption('#bfSelect', 'METROBANK');
await admin.fill('#bf textarea[name=validationBlock]', 'cash deposit');
await admin.fill('#bf textarea[name=primary]', 'amount deposited');
await admin.fill('#bf textarea[name=secondary]', 'total');
await admin.click('#bfTest');
await admin.waitForSelector('#bfResults:not(.hidden)');
log('metrobank test:', (await admin.textContent('#bfStats')).replace(/\s+/g, ' ').trim());
await admin.check('#bf input[name=calibrated]');
await admin.click('#bf button[type=submit]');
await admin.waitForTimeout(300);
log('calibrate attempt:', (await admin.textContent('#bfMsg')).trim().slice(0, 90));
await admin.uncheck('#bf input[name=calibrated]');
await admin.click('#bf button[type=submit]');
await admin.waitForTimeout(600);
await admin.click('#bfHistory summary');
log('versions:', (await admin.textContent('#bfVersions')).replace(/\s+/g, ' ').trim().slice(0, 80));

// ── 5. The new cart login only sees its own cart ──
await staff.click('#signOut');
await staff.fill('#loginName', 'moa1');
await staff.fill('#loginPass', 'cart12345');
await staff.click('#loginForm button');
await staff.waitForSelector('#home:not(.hidden)');
log('moa1 carts:', await staff.$$eval('#branch option', (o) => o.map((x) => x.textContent).join(', ')));

log('page errors:', errors.length ? errors : 'none');
await browser.close();
server.close();
assert.equal(errors.length, 0);
