// End-to-end test of the Dec 2026 audit changes (FAKE data only). Run against `netlify dev`:
//   BASE=http://localhost:8888 WKEY=<test sync key> node tests/e2e-app-waves.cjs   (needs playwright)
const { chromium, devices } = require('playwright');
const B = process.env.BASE || 'http://localhost:8888', W = process.env.WKEY;
const APP = process.env.APP || B;   // where the app page is (e.g. <server>/app on the ZeStudio server); /api/* always on BASE
const out = []; let failed = 0;
const check = (name, ok, info) => { out.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${info != null ? '  — ' + info : ''}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (d) => d.toISOString().slice(0, 10);
const day = (n) => iso(new Date(Date.now() + n * 864e5));

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  const dialogs = []; page.on('dialog', async (d) => { dialogs.push(d.message().split('\n')[0]); await d.accept(); });
  page.on('pageerror', (e) => out.push('PAGE ERROR: ' + e.message));
  // the app runs under a strict security rule (CSP): a blocked piece of code or a button without its action fails the test
  page.on('console', (m) => { if (/Content Security Policy|No action for/.test(m.text())) { out.push('FAIL  CSP / action: ' + m.text().slice(0, 200)); failed++; } });
  // Meta ad spend is mocked (the local test site has no Meta key)
  let months = [{ month: '2026-08', usd: 118.7 }, { month: '2026-09', usd: 202.09 }, { month: day(0).slice(0, 7), usd: 4 }];
  await page.route('**/api/ads/monthly', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, months }) }));

  await page.goto(APP + '/'); await page.waitForFunction(() => typeof Cloud !== 'undefined');
  await page.evaluate((k) => localStorage.setItem('atelier.cloud.key', k), W);   // app connected to the (test) cloud
  // ---- seed fake data through the app itself
  await page.evaluate(async ({ d }) => {
    const img = (c) => { const cv = document.createElement('canvas'); cv.width = 60; cv.height = 80; const g = cv.getContext('2d'); g.fillStyle = c; g.fillRect(0, 0, 60, 80); return cv.toDataURL('image/jpeg', 0.6); };
    S = { dresses: [
        { id: 'd1', name: 'ТЕСТ Роза', code: 'R-1', size: 'S', color: 'red', rentPrice: 120, ownership: 'own', ownerFee: 0, status: 'available', photo: 1, deposit: 20, active: true },
        { id: 'd2', name: 'ТЕСТ Луна', code: 'L-2', size: 'M', color: 'blue', rentPrice: 150, ownership: 'partner', ownerFee: 50, status: 'available', photo: 0, deposit: 20, active: true } ],
      bookings: [
        { id: 'b_old', dressId: 'd1', dateOut: d.m70, dateBack: d.m68, clientName: 'Тест Старая', clientPhone: '+994501112233', idPhoto: 1, price: 120, deposit: 20, depositPaid: true, paidTotal: 120, migPaid: true, status: 'returned' },
        { id: 'b_dead', dressId: 'd2', dateOut: d.m3, dateBack: d.m1, clientName: 'Тест Без задатка', clientPhone: '+994502223344', idPhoto: 0, price: 150, deposit: 20, depositPaid: false, paidTotal: 0, migPaid: true, status: 'reserved' } ],
      expenses: [{ id: 'e_ads', cat: 'ads', amount: 200, date: '2026-08-14', dateTo: null, note: 'ручная реклама' }, { id: 'e_mat', cat: 'mat', amount: 30, date: d.t, dateTo: null, note: 'ткань' }],
      payments: [{ id: 'p_old', bookingId: 'b_old', date: d.m70, amount: 120, kind: 'full', clientName: 'Тест Старая', dressId: 'd1' }],
      fittings: [{ id: 'f_stale', date: d.m10, time: '12:00', clientName: 'Тест Думает', clientPhone: '+994503334455', dressIds: ['d1'], status: 'thinking', bookingId: null }],
      clients: [], settings: { address: 'тест', cashback: 15 } };
    buildClients(S);
    await setPhoto('dress:d1', img('#a33')); await setPhoto('id:b_old', img('#3a3'));
    S.bookings[0].idPhoto = 1; save();
  }, { d: { t: day(0), m1: day(-1), m3: day(-3), m10: day(-10), m68: day(-68), m70: day(-70) } });
  await page.reload(); await page.waitForFunction(() => typeof Cloud !== 'undefined'); await sleep(1500);

  // ---- Wave 1: archive instead of silent delete
  let r = await page.evaluate(() => ({ bookings: S.bookings.map((b) => b.id), arch: (S.archive.bookings || []).map((b) => b.id), fit: S.fittings.length, archF: S.archive.fittings.length }));
  check('Unconfirmed past booking moved to archive (not deleted)', !r.bookings.includes('b_dead') && r.arch.includes('b_dead'), JSON.stringify(r));
  check('Stale "thinking" fitting moved to archive', r.fit === 0 && r.archF === 1);
  await page.evaluate(() => restoreArchived('b', 'b_dead')); await sleep(300);
  r = await page.evaluate(() => ({ back: !!S.bookings.find((b) => b.id === 'b_dead' && b.keep), arch: S.archive.bookings.length }));
  check('Archive → "Вернуть" restores the booking (and it stays)', r.back && r.arch === 0);

  // ---- Wave 3: ID photo removed 60 days after return
  r = await page.evaluate(() => ({ flag: S.bookings.find((b) => b.id === 'b_old').idPhoto, ph: !!PH['id:b_old'] }));
  check('ID photo removed 60+ days after return', r.flag === 0 && !r.ph, JSON.stringify(r));

  // ---- Meta ad costs (fixed 1.70) + manual ad expenses removed
  await page.evaluate(() => Cloud.adCosts(true)); await sleep(400);
  const exp = async () => page.evaluate(() => S.expenses.map((e) => ({ id: e.id, cat: e.cat, amount: e.amount, auto: !!e.auto, to: e.dateTo })));
  let ex = await exp();
  check('Manual "Реклама" expense removed', !ex.some((e) => e.id === 'e_ads'), JSON.stringify(ex.map((e) => e.id)));
  check('Other expenses kept', ex.some((e) => e.id === 'e_mat'));
  const aug = ex.find((e) => e.id === 'meta-2026-08'), sep = ex.find((e) => e.id === 'meta-2026-09');
  check('August ad cost = $118.70 × 1.70 = 201.79 ₼', aug && aug.amount === 201.79 && aug.auto, aug && aug.amount);
  check('September ad cost = $202.09 × 1.70 = 343.55 ₼', sep && sep.amount === 343.55, sep && sep.amount);
  months = months.map((m) => m.month === day(0).slice(0, 7) ? { ...m, usd: 11.5 } : m);
  await page.evaluate(() => Cloud.adCosts(true)); await sleep(400);
  ex = await exp(); const cur = ex.filter((e) => e.id === 'meta-' + new Date().toISOString().slice(0, 7));
  check('Live update: current month line updated, no duplicate', cur.length === 1 && cur[0].amount === 19.55 && cur[0].to === day(0), JSON.stringify(cur));
  await page.evaluate(() => { S.expenses.push({ id: 'e_new_ads', cat: 'ads', amount: 50, date: TODAY, note: 'блогер' }); save(); Cloud.adCosts(true); }); await sleep(400);
  check('Manual ads removed only once (later blogger ads stay)', (await exp()).some((e) => e.id === 'e_new_ads'));
  dialogs.length = 0;
  await page.evaluate(() => expenseForm('meta-2026-08')); await sleep(300);
  check('Automatic Meta line cannot be edited by hand', !(await page.$('#e_amt')));

  // ---- Wave 2: "+" menu → new booking directly
  await page.evaluate(() => { closeSheet(); go('today'); }); await sleep(400);
  check('"+" button says "Добавить"', (await page.textContent('#fabLbl')).trim() === 'Добавить');
  await page.click('#fab'); await sleep(300);
  check('"+" menu offers Новый заказ / Примерка / Расход', await page.isVisible('text=Новый заказ') && await page.isVisible('text=Примерка') && await page.isVisible('text=Расход'));
  await page.click('text=Новый заказ'); await sleep(600);
  check('Новый заказ opens the booking form directly', await page.isVisible('#b_client'));
  check('Save button is in the sticky bar', !!(await page.$('.savebar button')));
  await page.evaluate(({ o, b }) => { bDress = 'd2'; drawDressSlot(); document.getElementById('b_out').value = o; document.getElementById('b_back').value = b;
    document.getElementById('b_client').value = 'Тест Новая'; document.getElementById('b_phone').value = '+994509998877'; document.getElementById('b_price').value = '150'; setDep(0); }, { o: day(5), b: day(7) });
  await page.click('.savebar button'); await sleep(700);
  const nb = await page.evaluate(() => S.bookings.find((b) => b.clientName === 'Тест Новая'));
  check('Booking created without a fitting', !!nb && nb.status === 'reserved');
  check('Partner fee frozen on the booking', nb && nb.ownerFee === 50, nb && nb.ownerFee);

  // payment window: deposit with a past date, then partial, then the rest
  await page.evaluate((id) => paySheet(id, 'deposit'), nb.id); await sleep(700);
  await page.fill('#p_amt', '30'); await page.fill('#p_date', day(-2)); await page.click('.savebar button'); await sleep(500);
  let pays = await page.evaluate((id) => S.payments.filter((p) => p.bookingId === id).map((p) => ({ a: p.amount, d: p.date, k: p.kind })), nb.id);
  check('Deposit recorded with the real (past) date and custom amount', pays.length === 1 && pays[0].a === 30 && pays[0].d === day(-2) && pays[0].k === 'deposit', JSON.stringify(pays));
  await page.evaluate((id) => paySheet(id, 'rest'), nb.id); await sleep(700);
  await page.fill('#p_amt', '50'); await page.click('.savebar button'); await sleep(500);
  await page.evaluate((id) => paySheet(id, 'rest'), nb.id); await sleep(700);
  check('Payment window pre-fills the remaining amount', (await page.inputValue('#p_amt')) === '70');
  await page.fill('#p_amt', '500'); await page.click('.savebar button'); await sleep(500);
  const b2 = await page.evaluate((id) => { const b = S.bookings.find((x) => x.id === id); return { paid: b.paidTotal, n: S.payments.filter((p) => p.bookingId === id).length, sum: S.payments.filter((p) => p.bookingId === id).reduce((s, p) => s + p.amount, 0) }; }, nb.id);
  check('Partial payment + rest: never more than the price', b2.paid === 150 && b2.sum === 150 && b2.n === 3, JSON.stringify(b2));

  // hand out → undo
  await page.evaluate((id) => markOut(id), nb.id); await sleep(300);
  check('After hand-out an "Отменить" bar appears', await page.isVisible('#undoBar'));
  await page.click('#undoBar button'); await sleep(300);
  check('Undo hand-out returns the booking to "Бронь"', (await page.evaluate((id) => S.bookings.find((b) => b.id === id).status, nb.id)) === 'reserved');
  await page.evaluate((id) => markOut(id), nb.id); await sleep(200);
  await page.evaluate((id) => bookingSheet(id), nb.id); await sleep(400);
  check('No "Отменить заказ" once the dress is handed out', !(await page.isVisible('text=Отменить заказ')));
  await page.evaluate(() => closeSheet());

  // edit form lowering "paid" → correction payment; cancelled booking keeps kept deposit and has no "Изменить"
  const dead = 'b_dead';
  await page.evaluate((id) => { const b = S.bookings.find((x) => x.id === id); b.depositPaid = true; b.paidTotal = 20; addPayment(b, 20, 'deposit'); window._cancelId = id; cKeepDep = true; cKeepRest = false; doCancel(id); }, dead); await sleep(300);
  await page.evaluate((id) => bookingSheet(id), dead); await sleep(400);
  check('Cancelled booking: no "Изменить" button', !(await page.isVisible('text=Изменить')));
  check('Cancelled booking shows the kept deposit', await page.isVisible('text=остался вам'));
  await page.evaluate(() => closeSheet());
  await page.evaluate((id) => { closeSheet(); bookingForm(id); }, nb.id); await sleep(700);
  await page.fill('#b_paid', '100'); await page.click('.savebar button'); await sleep(600);
  const corr = await page.evaluate((id) => S.payments.filter((p) => p.bookingId === id && p.kind === 'correction').map((p) => p.amount), nb.id);
  check('Lowering "paid" in the edit form records a correction (-50)', corr.length === 1 && corr[0] === -50, JSON.stringify(corr));
  const kept = await page.evaluate((id) => S.bookings.find((b) => b.id === id).ownerFee, nb.id);
  check('Editing keeps the other fields (partner fee still frozen)', kept === 50);

  // returning client → real ID photo (bug T3)
  await page.evaluate(async () => { await setPhoto('id:' + S.bookings.find((b) => b.clientName === 'Тест Новая').id, (() => { const c = document.createElement('canvas'); c.width = 10; c.height = 10; return c.toDataURL('image/jpeg'); })()); S.bookings.find((b) => b.clientName === 'Тест Новая').idPhoto = 1; save(); });
  const hit = await page.evaluate(() => { const h = findClient('+994509998877', ''); return h && typeof h.idPhoto === 'string' && h.idPhoto.startsWith('data:image'); });
  check('Returning client: the real ID photo is offered (not "1")', hit);

  // wardrobe: free on a date
  await page.evaluate(() => go('ward')); await sleep(300);
  check('Wardrobe shows dresses (only open screen is drawn)', (await page.$$('#wardBody .dcard')).length === 2);
  await page.evaluate(({ o, b }) => { wardDate = { o, bk: b }; renderWardrobe(); }, { o: day(5), b: day(6) }); await sleep(300);
  const free = await page.$$eval('#wardBody .dcard .nm', (els) => els.map((e) => e.textContent));
  check('"На дату": the dress booked on those dates is hidden', free.length === 1 && free[0] === 'ТЕСТ Роза', JSON.stringify(free));
  check('"На дату" header shows the count', /Свободны на .*: 1 из 2/.test(await page.textContent('#wardSub')));
  await page.evaluate(() => dressSheet('d1')); await sleep(400);
  check('Dress card has "Забронировать"', await page.isVisible('text=Забронировать'));
  await page.evaluate(() => closeSheet());

  // expense delete asks first
  dialogs.length = 0;
  await page.evaluate(() => delExpense('e_mat')); await sleep(200);
  check('Deleting an expense asks for confirmation', dialogs.some((d) => d.includes('Удалить этот расход')));

  // settings: archive section + storage note
  await page.evaluate(() => { openSettings(); }); await sleep(500);
  check('Settings warn not to remove the app icon', await page.isVisible('text=Не удаляйте иконку приложения'));

  // T20: every fitting row on Home shows its date
  await page.evaluate(({ d }) => { S.fittings.push({ id: 'f1', date: d, time: '11:00', clientName: 'A', clientPhone: '1', dressIds: [], status: 'planned' }, { id: 'f2', date: d, time: '12:00', clientName: 'B', clientPhone: '2', dressIds: [], status: 'planned' }); save(); closeSheet(); go('today'); homeTab = 'fit'; renderToday(); }, { d: day(3) });
  await sleep(300);

  // LOAD_FAILED banner + file restore clears it
  const p2 = await ctx.newPage(); p2.on('dialog', (d) => d.accept());
  await page.close();                                     // close first: closing saves the old data
  await p2.goto(APP + '/favicon.ico'); await p2.evaluate(() => localStorage.setItem('atelier.v2', '{broken'));
  await p2.goto(APP + '/'); await sleep(1500);
  check('Unreadable data → red banner shown', await p2.isVisible('#loadFailBanner'));
  check('Unreadable data kept in a separate copy for download', await p2.evaluate(() => localStorage.getItem('atelier.v2.corrupt') === '{broken'));
  const okSave = await p2.evaluate(() => save());
  check('While unreadable, saving is refused', okSave === false);
  // offline files
  const sw = await p2.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return !!r; });
  check('Offline helper (service worker) is registered', sw);

  await browser.close();
  console.log(out.join('\n')); console.log(failed ? `\n${failed} FAILED` : '\nALL PASSED');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(out.join('\n')); console.error(e); process.exit(2); });
