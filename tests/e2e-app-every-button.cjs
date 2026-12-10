// Robot check for the move of the app's code into app.js (strict security rule, CSP).
// Runs the OLD app (code inside the page, no CSP) and the NEW app (app.js, with the CSP) side by side, FAKE data only.
// On every screen it presses every button / fills every field, and inside every opened sheet every button again,
// and compares what the two versions then show and store. They must be identical, with no blocked code.
//   OLD=http://localhost:8801 NEW=http://localhost:8802 node tests/e2e-app-every-button.cjs   (needs playwright)
const { chromium, devices } = require('playwright');
const OLD = process.env.OLD, NEW = process.env.NEW, PAR = +(process.env.PAR || 6);
const T0 = new Date('2026-12-10T10:00:00+04:00');
const day = (n) => new Date(T0.getTime() + n * 864e5).toISOString().slice(0, 10);
const SCREENS = ['today', 'book', 'cli', 'ward', 'money', 'settings'];

const SEED = { d: { t: day(0), p2: day(2), p5: day(5), p7: day(7), m1: day(-1), m3: day(-3), m10: day(-10), m68: day(-68), m70: day(-70) } };
async function seed(page) {
  await page.evaluate(async ({ d }) => {
    const img = (c) => { const cv = document.createElement('canvas'); cv.width = 60; cv.height = 80; const g = cv.getContext('2d'); g.fillStyle = c; g.fillRect(0, 0, 60, 80); return cv.toDataURL('image/jpeg', 0.6); };
    S = { dresses: [
        { id: 'd1', name: 'ТЕСТ Роза', code: 'R-1', size: 'S', color: 'red', rentPrice: 120, ownership: 'own', ownerFee: 0, status: 'available', photo: 1, deposit: 20, keepPct: 50, active: true },
        { id: 'd2', name: 'ТЕСТ Луна', code: 'L-2', size: 'M', color: 'blue', rentPrice: 150, ownership: 'partner', ownerName: 'Тест Партнёр', ownerFee: 50, status: 'available', photo: 0, deposit: 20, keepPct: 50, active: true },
        { id: 'd3', name: 'ТЕСТ Звезда', code: 'Z-3', size: 'L', color: 'gold', rentPrice: 200, ownership: 'own', ownerFee: 0, status: 'available', photo: 0, deposit: 30, keepPct: 50, active: true } ],
      bookings: [
        { id: 'b_old', dressId: 'd1', dateOut: d.m70, dateBack: d.m68, clientName: 'Тест Старая', clientPhone: '+994501112233', clientInsta: 'test_old', idPhoto: 1, price: 120, deposit: 20, depositPaid: true, paidTotal: 120, migPaid: true, status: 'returned' },
        { id: 'b_out', dressId: 'd2', dateOut: d.m1, dateBack: d.p2, clientName: 'Тест Выдана', clientPhone: '+994502223344', idPhoto: 0, price: 150, deposit: 20, depositPaid: true, paidTotal: 60, migPaid: true, status: 'out' },
        { id: 'b_res', dressId: 'd3', dateOut: d.p5, dateBack: d.p7, clientName: 'Тест Бронь', clientPhone: '+994503334455', clientInsta: 'test_res', idPhoto: 0, price: 200, deposit: 30, depositPaid: true, paidTotal: 30, migPaid: true, status: 'reserved', notes: 'тест заметка' } ],
      expenses: [{ id: 'e_ads', cat: 'ads', amount: 200, date: '2026-08-14', dateTo: null, note: 'ручная реклама' }, { id: 'e_mat', cat: 'mat', amount: 30, date: d.t, dateTo: null, note: 'ткань' }],
      payments: [{ id: 'p_old', bookingId: 'b_old', date: d.m70, amount: 120, kind: 'full', clientName: 'Тест Старая', dressId: 'd1' },
                 { id: 'p_out', bookingId: 'b_out', date: d.m1, amount: 60, kind: 'deposit', clientName: 'Тест Выдана', dressId: 'd2' },
                 { id: 'p_res', bookingId: 'b_res', date: d.t, amount: 30, kind: 'deposit', clientName: 'Тест Бронь', dressId: 'd3' }],
      fittings: [{ id: 'f_next', date: d.p2, time: '15:00', clientName: 'Тест Примерка', clientPhone: '+994504445566', dressIds: ['d1', 'd3'], status: 'planned', bookingId: null }],
      clients: [], settings: { address: 'тест', cashback: 15 } };
    buildClients(S);
    await setPhoto('dress:d1', img('#a33')); await setPhoto('id:b_old', img('#3a3'));
    save();
  }, SEED);
}

async function listActions(page, isNew, scope) {
  return page.evaluate(({ isNew, scope }) => {
    const sel = isNew ? '[data-on-click],[data-on-change],[data-on-input]' : '[onclick],[onchange],[oninput]';
    const vis = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && e.type !== 'file';
    const box = scope ? document.querySelector(scope) : document;
    window.__acts = box ? [...box.querySelectorAll(sel)].filter(vis) : [];
    return window.__acts.map((e) => (e.tagName + ' ' + (e.textContent || e.placeholder || e.name || '').trim().replace(/\s+/g, ' ')).slice(0, 50));
  }, { isNew, scope });
}
async function doAction(page, i) {
  return page.evaluate((i) => {
    const e = window.__acts[i]; if (!e || !e.isConnected) return 'gone';
    const has = (t) => e.hasAttribute('on' + t) || e.hasAttribute('data-on-' + t);
    if (has('click')) { e.click(); return 'click'; }
    if (e.tagName === 'SELECT') { e.selectedIndex = Math.min(1, e.options.length - 1); }
    else if (e.type === 'checkbox') { e.checked = !e.checked; }
    else if (e.type === 'date') { e.value = '2026-12-20'; }
    else if (e.type === 'number' || e.inputMode === 'numeric' || e.inputMode === 'decimal') { e.value = '77'; }
    else { e.value = 'Тест'; }
    if (has('input')) e.dispatchEvent(new Event('input', { bubbles: true }));
    if (has('change')) e.dispatchEvent(new Event('change', { bubbles: true }));
    return 'fill';
  }, i);
}
async function snapshot(page) {
  await page.waitForTimeout(+(process.env.WAIT || 450));
  return page.evaluate(() => ({
    text: document.body.innerText.replace(/\s+/g, ' ').trim(),
    // what the app holds (its own save runs on a timer, so the stored copy may lag a moment behind in either version)
    data: JSON.stringify(typeof S !== 'undefined' ? S : null),
    sheet: document.getElementById('sheet')?.className || '',
  }));
}

async function open(browser, base, isNew) {
  const ctx = await browser.newContext({ ...devices['iPhone 13'], serviceWorkers: 'block' });
  const page = await ctx.newPage();
  page.problems = []; page.dialogs = [];
  page.on('dialog', async (dl) => { page.dialogs.push(dl.type() + ':' + dl.message().split('\n')[0]); try { await (dl.type() === 'prompt' ? dl.accept(dl.defaultValue() || '1') : dl.accept()); } catch (e) {} });
  page.on('pageerror', (e) => page.problems.push('PAGE ERROR: ' + e.message));
  page.on('console', (m) => { if (/Content Security Policy|No action for/.test(m.text())) page.problems.push(m.text().slice(0, 160)); });
  page.on('popup', (p) => p.close().catch(() => {}));
  await page.route(/\/api\//, (r) => r.fulfill({ status: 404, contentType: 'application/json', body: '{"ok":false}' }));
  await page.route(/^https?:\/\/(?!localhost)/, (r) => r.abort());
  await page.clock.setFixedTime(T0);
  await page.addInitScript(() => { let s = 12345; Math.random = () => ((s = (s * 16807) % 2147483647) / 2147483647); });
  await page.goto(base + '/'); await page.waitForFunction(() => typeof Cloud !== 'undefined');
  await seed(page); await page.reload(); await page.waitForFunction(() => typeof Cloud !== 'undefined');
  await page.waitForTimeout(300);
  return { ctx, page };
}
async function toScreen(page, s) {
  await page.evaluate((s) => { if (s === 'settings') openSettings(); else go(s); }, s); await page.waitForTimeout(350);
}

// one path = [screen, i] or [screen, i, j] (j = a button inside the sheet opened by i)
async function runPath(browser, base, isNew, path) {
  const { ctx, page } = await open(browser, base, isNew);
  try {
    await toScreen(page, path[0]);
    let labels = await listActions(page, isNew, null);
    const r = { labels: labels.length };
    if (path.length > 1) { r.label = labels[path[1]]; r.how = await doAction(page, path[1]); r.after1 = await snapshot(page); }
    if (path.length > 2) {
      const inner = await listActions(page, isNew, '#sheet.on #sheetBody');
      r.inner = inner.length; r.label2 = inner[path[2]];
      if (path[2] < inner.length) { r.how2 = await doAction(page, path[2]); r.after2 = await snapshot(page); }
    } else if (path.length > 1) {
      r.innerLabels = await listActions(page, isNew, '#sheet.on #sheetBody');
    }
    r.dialogs = page.dialogs; r.problems = page.problems;
    return r;
  } finally { await ctx.close(); }
}

function where(a, b) {
  for (const f of ['sheet', 'data', 'text']) {
    const x = String(a && a[f]), y = String(b && b[f]); if (x === y) continue;
    let i = 0; while (i < x.length && x[i] === y[i]) i++;
    return `[${f}] old «…${x.slice(Math.max(0, i - 40), i + 60)}» new «…${y.slice(Math.max(0, i - 40), i + 60)}»`;
  }
  return '';
}
const ONLY = process.env.ONLY ? JSON.parse(process.env.ONLY) : null;
(async () => {
  const browser = await chromium.launch();
  let paths = [], compared = 0, clicks = 0; const diffs = [], problems = [];
  for (const s of SCREENS) {
    const o = await runPath(browser, OLD, false, [s]), n = await runPath(browser, NEW, true, [s]);
    if (o.labels !== n.labels) diffs.push(`${s}: ${o.labels} actions in old, ${n.labels} in new`);
    for (let i = 0; i < n.labels; i++) paths.push([s, i]);
  }
  const queue = (list, fn) => { let k = 0; return Promise.all(Array.from({ length: PAR }, async () => { while (k < list.length) { const p = list[k++]; await fn(p); } })); };
  const level2 = [];
  const compare = async (p) => {
    const [o, n] = await Promise.all([runPath(browser, OLD, false, p), runPath(browser, NEW, true, p)]);
    compared++; clicks += 2 * (p.length - 1);
    const name = p.join('/') + ' ' + (n.label2 || n.label || '');
    if (n.problems.length) problems.push(name + ': ' + n.problems.join(' | '));
    if (o.problems.some((x) => x.startsWith('PAGE ERROR')) !== n.problems.some((x) => x.startsWith('PAGE ERROR'))) diffs.push(name + ': page error only in one version');
    for (const k of ['label', 'how', 'after1', 'inner', 'label2', 'how2', 'after2', 'dialogs']) {
      if (JSON.stringify(o[k]) !== JSON.stringify(n[k])) { diffs.push(`${name}: «${k}» differs` + (k.startsWith('after') ? ' ' + where(o[k], n[k]) : ` (${JSON.stringify(o[k])} vs ${JSON.stringify(n[k])})`.slice(0, 200))); break; }
    }
    if (p.length === 2 && n.innerLabels) for (let j = 0; j < n.innerLabels.length; j++) level2.push([...p, j]);
  };
  if (ONLY) { paths = ONLY; }
  await queue(paths, compare);
  const l1 = compared;
  if (!ONLY) await queue(level2, compare);
  await browser.close();
  console.log(`Screens: ${SCREENS.length} · buttons/fields pressed on screens: ${l1} · inside opened sheets: ${compared - l1} · total presses (both versions): ${clicks}`);
  console.log(problems.length ? 'FAIL  blocked code / missing action:\n  ' + problems.slice(0, 30).join('\n  ') : 'PASS  no blocked code, no button without its action (new version, strict CSP)');
  console.log(diffs.length ? `FAIL  ${diffs.length} differences old vs new:\n  ` + diffs.slice(0, 40).join('\n  ') : 'PASS  old and new show and store exactly the same after every press');
  process.exit(problems.length || diffs.length ? 1 : 0);
})();
