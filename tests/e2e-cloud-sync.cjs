// End-to-end test for cloud sync, FAKE data only. Run against 'netlify dev' or a deploy preview:
//   BASE=<url> WKEY=<sync key> AKEY=<analytics key> SHOTS=<folder> node tests/e2e-cloud-sync.cjs   (needs playwright)
const { chromium, devices } = require('playwright');
const B = process.env.BASE || 'http://localhost:8888';
const APP = process.env.APP || B;   // where the app page is (e.g. <server>/app on the ZeStudio server); /api/* always on BASE
const W = process.env.WKEY, A = process.env.AKEY;
const out = []; let failed = 0;
const check = (name, cond, info) => { out.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`); if(!cond) failed++; };
const api = async (path, key, opt = {}) => { const r = await fetch(B + path, Object.assign({ headers: Object.assign({ 'x-sakine-key': key || '' }, opt.headers || {}) }, opt)); let j=null; const t = await r.text(); try{ j = JSON.parse(t) }catch(e){} return { status: r.status, json: j, text: t }; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const FUT = (n) => { const d = new Date(Date.now() + n*864e5); return d.toISOString().slice(0,10); };
const PHONES = ['+994 50 111 22 33', '+994552223344', '0703334455'];

async function newPhone(browser){
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  page.dialogs = []; page.answer = null;
  page.on('dialog', async d => { page.dialogs.push(d.type() + ': ' + d.message().split('\n')[0]);
    if(d.type() === 'prompt') await d.accept(page.answer || d.defaultValue()); else await d.accept(); });
  page.on('pageerror', e => out.push('PAGE ERROR: ' + e.message));
  // the app runs under a strict security rule (CSP): a blocked piece of code or a button without its action fails the test
  page.on('console', (m) => { if (/Content Security Policy|No action for/.test(m.text())) { out.push('FAIL  CSP / action: ' + m.text().slice(0, 200)); failed++; } });
  await page.goto(APP + '/'); await page.waitForFunction(() => typeof Cloud !== 'undefined');
  return { ctx, page };
}
const cloudState = page => page.evaluate(() => JSON.parse(localStorage.getItem('atelier.cloud.status') || '{}'));
async function waitState(page, want, ms = 20000){
  const t0 = Date.now(); let s;
  while(Date.now() - t0 < ms){ s = await cloudState(page); if(want.includes(s.state)) return s; await sleep(300); }
  return s;
}
async function enterKey(page, key){
  await page.evaluate(() => openSettings());
  await page.fill('#cloudKey', key);
  await page.click('text=Подключить облако');
  await sleep(1200);
}

(async () => {
  const browser = await chromium.launch(process.env.PW_PROXY ? { proxy: { server: process.env.PW_PROXY } } : {});
  // ---------- Phone 1 with fake data ----------
  const { ctx, page } = await newPhone(browser);
  const fake = await page.evaluate(async ({ PHONES }) => {
    const FUT = n => new Date(Date.now() + n*864e5).toISOString().slice(0,10);
    const img = (color, text) => { const c = document.createElement('canvas'); c.width = 120; c.height = 160;
      const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0,0,120,160); g.fillStyle='#fff'; g.font='20px sans-serif'; g.fillText(text, 10, 80);
      return c.toDataURL('image/jpeg', 0.62); };
    S = { dresses: [
        { id:'d1', name:'ТЕСТ Платье Роза', code:'T-01', size:'S', color:'red', rentPrice:150, ownership:'own', costMat:0, costSew:0, ownerName:'', ownerFee:0, status:'available', notes:'', photo:1, deposit:20, active:true },
        { id:'d2', name:'ТЕСТ Платье Луна', code:'T-02', size:'M', color:'blue', rentPrice:200, ownership:'partner', costMat:0, costSew:0, ownerName:'Тест Партнёр', ownerFee:80, status:'available', notes:'', photo:1, deposit:20, active:true } ],
      bookings: [ { id:'b1', dressId:'d1', dateOut: FUT(5), dateBack: FUT(7), clientName:'Тест Клиентка', clientPhone: PHONES[0], clientInsta:'test_insta',
        idPhoto:1, price:150, deposit:20, depositPaid:true, paidTotal:20, notes:'перезвонить на ' + PHONES[1] + ' после 18:00', migPaid:true, status:'reserved' } ],
      expenses: [ { id:'e1', cat:'ads', amount:30, date: FUT(0), dateTo:null, note:'тест реклама' } ],
      payments: [ { id:'p1', bookingId:'b1', date: FUT(0), amount:20, kind:'deposit', clientName:'Тест Клиентка', clientPhone: PHONES[0], dressId:'d1', dressName:'ТЕСТ Платье Роза' } ],
      fittings: [ { id:'f1', date: FUT(2), time:'15:00', clientName:'Тест Вторая', clientPhone: PHONES[2], clientInsta:'', dressIds:['d2'], note:'', status:'planned', bookingId:null } ],
      clients: [], settings: { address:'тест адрес', cashback:15 } };
    buildClients(S);
    await setPhoto('dress:d1', img('#a33', 'D1'));
    await setPhoto('dress:d2', img('#33a', 'D2'));
    await setPhoto('id:b1', img('#3a3', 'ID-PASSPORT'));
    save(); renderAll();
    return { idPhoto: PH['id:b1'], d1: PH['dress:d1'], counts: { dresses: S.dresses.length, bookings: S.bookings.length, clients: S.clients.length } };
  }, { PHONES }).catch(e => { throw e; });
  await sleep(3500);
  let p = await api('/api/ping', W);
  check('No key entered yet → nothing is sent', p.json && p.json.latest === null);

  await enterKey(page, 'definitely-the-wrong-key-123');
  check('Wrong key in Settings is rejected', page.dialogs.some(d => d.includes('Ключ не подходит')), page.dialogs.slice(-1)[0]);
  check('Wrong key is not stored', await page.evaluate(() => !localStorage.getItem('atelier.cloud.key')));

  await enterKey(page, W);
  let s = await waitState(page, ['ok', 'error', 'wrongkey', 'paused']);
  check('Correct key → first sync completes', s.state === 'ok', JSON.stringify(s));
  p = await api('/api/ping', W);
  check('Cloud holds records + all 3 photos (incl. ID photo)', p.json.latest && p.json.latest.photoCount === 3 && p.json.latest.counts.bookings === 1, JSON.stringify(p.json.latest));
  await page.evaluate(() => openSettings());
  await page.screenshot({ path: process.env.SHOTS + '/settings-synced.png', fullPage: false });
  const statusText = await page.textContent('#cloudStatus');
  check('Settings shows "last synced" time and status', /Последняя синхронизация/.test(statusText) && /всё в облаке/.test(statusText), statusText.replace(/\s+/g,' ').trim());
  await page.evaluate(() => closeSheet());

  // save() must stay instant (sync runs later, in background)
  const ms = await page.evaluate(() => { const t = performance.now(); for(let i=0;i<20;i++) save(); return (performance.now() - t) / 20; });
  check('save() is not slowed down by sync', ms < 15, ms.toFixed(2) + ' ms per save');

  // ---------- analytics ----------
  const an = await api('/api/analytics', A);
  const txt = an.text;
  check('Analytics key works', an.status === 200);
  check('Analytics contains NO phone fields', !/phone/i.test(txt));
  check('Analytics contains NO phone numbers (also in notes)', !PHONES.some(ph => txt.includes(ph) || txt.includes(ph.replace(/\D/g,''))) && !/111 22 33|2223344|3334455/.test(txt));
  check('Analytics contains NO photos at all (no ID photo)', !txt.includes('data:image') && !txt.includes(fake.idPhoto.slice(30, 90)) && !/"photos"/.test(txt));
  check('Analytics still has business data', an.json.records.bookings[0].price === 150 && an.json.records.bookings[0].has_idPhoto === true && an.json.records.bookings[0].notes.includes('[номер скрыт]'), an.json.records.bookings[0].notes);
  check('Analytics: wrong key rejected', (await api('/api/analytics', 'nope-nope-nope-nope')).status === 401);
  check('Analytics key cannot read full state', (await api('/api/state', A)).status === 401);
  check('Analytics key cannot download ID photo', (await api('/api/photo/' + require('crypto').createHash('sha256').update(fake.idPhoto).digest('hex'), A)).status === 401 && (await api('/api/photo/' + require('crypto').createHash('sha256').update(fake.idPhoto).digest('hex'), W)).text === fake.idPhoto);

  // ---------- offline → online ----------
  await ctx.setOffline(true);
  await page.evaluate(() => { S.expenses.push({ id:'e2', cat:'mat', amount:12, date:'2026-12-01', dateTo:null, note:'offline test' }); save(); });
  s = await waitState(page, ['offline', 'error'], 8000);
  check('Offline: change is kept and waits', ['offline','error'].includes(s.state), s.state + ' / ' + s.msg);
  p = await api('/api/ping', W);
  check('Offline: cloud not changed yet', p.json.latest.counts.expenses === 1);
  await ctx.setOffline(false);
  s = await waitState(page, ['ok'], 25000);
  p = await api('/api/ping', W);
  check('Back online: change is sent automatically', s.state === 'ok' && p.json.latest.counts.expenses === 2, 'expenses in cloud: ' + p.json.latest.counts.expenses);

  // offline change, app closed, reopened online later
  await ctx.setOffline(true);
  await page.evaluate(() => { S.expenses.push({ id:'e3', cat:'other', amount:5, date:'2026-12-02', dateTo:null, note:'closed while offline' }); save(); });
  await sleep(800);
  await page.close(); await ctx.setOffline(false);
  const page2 = await ctx.newPage(); page2.on('dialog', d => d.accept());
  await page2.goto(APP + '/');
  const st0 = await cloudState(page2);
  check('Reopened: status shows changes are waiting (not "all in cloud")', st0.state !== 'ok', st0.state);
  s = await waitState(page2, ['ok'], 25000);
  p = await api('/api/ping', W);
  check('Change made offline, app closed, reopened online → sent', p.json.latest.counts.expenses === 3, 'expenses in cloud: ' + p.json.latest.counts.expenses);

  // new photo + deleted photo
  await page2.evaluate(async () => { await setPhoto('dress:d2', null); S.dresses[1].photo = 0; save(); });
  s = await waitState(page2, ['ok'], 20000); await sleep(3500); s = await waitState(page2, ['ok'], 20000);
  p = await api('/api/ping', W);
  check('Photo removed on phone → cloud list updated', p.json.latest.photoCount === 2, 'photos: ' + p.json.latest.photoCount);

  // ---------- snapshots ----------
  const snaps = await api('/api/snapshots', W);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baku' }).format(new Date());
  check('Daily dated snapshot exists for today (Baku date)', snaps.json.dates.includes(today), JSON.stringify(snaps.json.dates));

  // ---------- empty / failed states never overwrite ----------
  await page2.evaluate(() => { Object.keys(PH).forEach(k => setPhoto(k, null)); S = JSON.parse(JSON.stringify(BLANK)); save(); });
  await sleep(4500);
  p = await api('/api/ping', W);
  check('Phone emptied ("delete all") → cloud keeps the data', p.json.latest.counts.bookings === 1 && p.json.latest.counts.expenses === 3, JSON.stringify(p.json.latest.counts));
  s = await cloudState(page2);
  check('…and the phone shows why it stopped', s.state === 'paused', s.msg);

  await page2.close();
  const page3 = await ctx.newPage(); page3.dialogs = []; page3.on('dialog', async d => { page3.dialogs.push(d.message().split('\n')[0]); await d.accept(); });
  await page3.goto(APP + '/favicon.ico');                       /* same site, app not running */
  await page3.evaluate(() => { localStorage.setItem('atelier.v2', '{broken json'); });
  await page3.goto(APP + '/'); await sleep(5000);
  p = await api('/api/ping', W);
  check('Unreadable phone data (LOAD_FAILED) → nothing sent', p.json.latest.counts.bookings === 1 && await page3.evaluate(() => LOAD_FAILED === true), page3.dialogs[0]);
  check('…broken local data is left untouched', await page3.evaluate(() => localStorage.getItem('atelier.v2') === '{broken json'));

  // restore on this broken phone
  await page3.evaluate(() => Cloud.restore());
  await page3.waitForLoadState('load'); await sleep(3000);
  const r3 = await page3.evaluate(() => ({ lf: LOAD_FAILED, b: S.bookings.length, e: S.expenses.length, ph: Object.keys(PH).length }));
  check('Restore from cloud repairs the broken phone', !r3.lf && r3.b === 1 && r3.e === 3 && r3.ph === 2, JSON.stringify(r3));

  // ---------- new phone: restore ----------
  const { ctx: ctx2, page: np } = await newPhone(browser);
  await enterKey(np, W);   // offers restore because phone is empty → both dialogs accepted
  await np.waitForLoadState('load'); await sleep(3500);
  const got = await np.evaluate(() => ({ b: S.bookings.length, d: S.dresses.length, c: S.clients.length, e: S.expenses.length,
     id: PH['id:b1'] || null, d1: PH['dress:d1'] || null, phone: S.bookings[0] && S.bookings[0].clientPhone }));
  check('New phone: restore offered and completed', got.b === 1 && got.d === 2 && got.e === 3, JSON.stringify({ b: got.b, d: got.d, e: got.e, c: got.c }));
  check('New phone: ID photo restored byte-identical', got.id === fake.idPhoto);
  check('New phone: dress photo restored byte-identical', got.d1 === fake.d1);
  check('New phone: phone numbers restored (full copy)', got.phone === PHONES[0]);
  await np.evaluate(() => openSettings()); await sleep(300);
  await np.screenshot({ path: process.env.SHOTS + '/settings-new-phone.png' });

  // restore older snapshot by date
  np.answer = today;
  await np.evaluate(() => openSettings());
  await np.evaluate(() => Cloud.pickDate()); await np.waitForLoadState('load'); await sleep(2500);
  check('Restore by date works', await np.evaluate(() => S.bookings.length === 1));

  // ---------- server guards ----------
  const put = (path, body, key = W) => api(path, key, { method: 'PUT', body });
  check('Server: empty state refused', (await put('/api/state', JSON.stringify({ records: { dresses: [], bookings: [] }, photos: {} }))).status === 409);
  check('Server: state with missing photo refused', (await put('/api/state', JSON.stringify({ records: { dresses: [{id:1}], bookings: [] }, photos: { 'dress:x': 'b'.repeat(64) } }))).json.error === 'missing_photos');
  check('Server: photo with wrong fingerprint refused', (await put('/api/photo/' + 'c'.repeat(64), 'data:image/jpeg;base64,AAAA')).json.error === 'hash_mismatch');
  check('Server: non-image upload refused', (await put('/api/photo/' + 'c'.repeat(64), 'hello')).json.error === 'not_an_image');
  check('Server: write with analytics key refused', (await put('/api/state', '{}', A)).status === 401);

  await browser.close();
  console.log(out.join('\n')); console.log(failed ? `\n${failed} FAILED` : '\nALL PASSED');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log(out.join('\n')); console.error(e); process.exit(2); });
