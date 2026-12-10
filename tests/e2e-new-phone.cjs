// A NEW phone (empty app, only the app's own automatic ad-spend expenses) connects the cloud key:
// it must offer to restore, and it must never overwrite the cloud copy. FAKE data only.
//   BASE=<server> APP=<server>/app WKEY=<test write key> node tests/e2e-new-phone.cjs   (needs playwright)
const { chromium, devices } = require('playwright');
const B = process.env.BASE || 'http://localhost:8888', APP = process.env.APP || B, W = process.env.WKEY;
const out = []; let failed = 0;
const check = (name, ok, info) => { out.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${info != null ? '  — ' + info : ''}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ping = async () => (await (await fetch(B + '/api/ping', { headers: { 'x-sakine-key': W } })).json()).latest;
const MONTHS = { ok: true, months: [{ month: '2026-08', usd: 118.7 }, { month: '2026-09', usd: 202.09 }, { month: '2026-12', usd: 40 }] };

async function phone(browser, answerRestore) {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  page.dialogs = [];
  page.on('dialog', async (d) => { page.dialogs.push(d.message().split('\n')[0]); if (d.type() === 'confirm' && !answerRestore) await d.dismiss(); else await d.accept(); });
  await page.route('**/api/ads/monthly', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MONTHS) }));
  await page.goto(APP + '/'); await page.waitForFunction(() => typeof Cloud !== 'undefined');
  return { ctx, page };
}
async function connect(page) {
  await page.evaluate(() => openSettings());
  await page.fill('#cloudKey', W);
  await page.click('text=Подключить облако');
  await sleep(4000);
}

(async () => {
  const browser = await chromium.launch();
  // phone 1: the wife's data
  const a = await phone(browser, true);
  await a.page.evaluate(() => {
    S.dresses = [{ id: 'd1', name: 'ТЕСТ Роза', rentPrice: 120, ownership: 'own', ownerFee: 0, status: 'available', photo: 0, deposit: 20, keepPct: 50, active: true }];
    S.bookings = [{ id: 'b1', dressId: 'd1', dateOut: '2026-12-20', dateBack: '2026-12-22', clientName: 'Тест', clientPhone: '+994501112233', idPhoto: 0, price: 120, deposit: 20, depositPaid: true, paidTotal: 20, migPaid: true, status: 'reserved' }];
    buildClients(S); save();
  });
  await connect(a.page);
  for (let i = 0; i < 20 && !(await ping()); i++) await sleep(500);
  const before = await ping();
  check('The first phone saved its data to the cloud', before && before.counts.dresses === 1 && before.counts.bookings === 1, JSON.stringify(before && before.counts));
  await a.ctx.close();

  // phone 2: new, says "no" to the restore question (the rehearsal case)
  const b = await phone(browser, false);
  await sleep(1500);
  const autos = await b.page.evaluate(() => S.expenses.filter((e) => e.auto).length);
  await connect(b.page);
  check('A new phone asks to restore even with automatic ad expenses', b.page.dialogs.some((d) => d.startsWith('В облаке есть копия')), b.page.dialogs.join(' | ') + ` (auto expenses: ${autos})`);
  await sleep(3000);
  const after = await ping();
  check('Saying "no" does not overwrite the cloud copy', after.savedAt === before.savedAt && after.counts.dresses === 1, JSON.stringify(after.counts));
  await b.ctx.close();

  // phone 3: new, says "yes"
  const c = await phone(browser, true);
  await sleep(1500);
  await connect(c.page);
  await sleep(3000);
  const got = await c.page.evaluate(() => ({ dresses: S.dresses.length, bookings: S.bookings.length }));
  check('Saying "yes" restores the data on the new phone', got.dresses === 1 && got.bookings === 1, JSON.stringify(got));
  await c.ctx.close();

  // the server refuses a state holding only automatic expenses
  const r = await fetch(B + '/api/state', { method: 'PUT', headers: { 'x-sakine-key': W, 'content-type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ records: { dresses: [], bookings: [], expenses: [{ id: 'x', cat: 'ads', amount: 1, date: '2026-12-01', auto: true }], payments: [], fittings: [], clients: [] }, photos: {}, savedAt: new Date().toISOString() }) });
  check('The server refuses to replace data with automatic expenses only', r.status === 409, String(r.status));

  await browser.close();
  console.log(out.join('\n')); console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
  process.exit(failed ? 1 : 0);
})();
