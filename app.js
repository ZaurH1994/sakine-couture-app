/* ============================================================
   ATELIER — прокат платьев. Один файл, без зависимостей.
   Данные хранятся только на этом телефоне.
   ============================================================ */

/* ---------- 1. ХРАНИЛИЩЕ ----------
   Записи (платья, заказы, расходы) — в localStorage, это ~200 КБ даже за годы.
   Фотографии — в IndexedDB: там не 5 МБ, а сотни мегабайт.
   ВНИМАНИЕ: это память Safari на этом телефоне, а не iCloud.
   Копия в iCloud её не сохранит — нужны резервные копии из настроек. */
const VERSION = '3.0';
const KEY  = 'atelier.v2';        // НЕ МЕНЯТЬ: к этому ключу привязаны все её данные
const DB   = 'atelier-photos';
const ADDR_DEFAULT = 'Yasamal, Rich Yaşayış kompleksi (Waze: Rich YK)';
const ADDR_OLD = 'Yasamal, Rich Yaşayış kompleksi, "B" blok, 88-ci mənzil';
const BLANK = { dresses:[], bookings:[], expenses:[], payments:[], fittings:[], clients:[],
                settings:{ address: ADDR_DEFAULT, cashback: 15 } };

let mem = null, LOAD_FAILED = false;
const HAS_LS = (() => { try{ localStorage.setItem('_t','1'); localStorage.removeItem('_t'); return true; }catch(e){ return false; } })();

/* ---- фотографии ---- */
const PH = Object.create(null);   // кэш в памяти: ключ -> data:image/...
let _db = null, DB_OK = false;
const dressKey = id => 'dress:' + id;
const idKey    = id => 'id:' + id;

function openDB(){
  return new Promise((res, rej) => {
    if(!self.indexedDB) return rej(new Error('no idb'));
    const rq = indexedDB.open(DB, 1);
    rq.onupgradeneeded = () => { if(!rq.result.objectStoreNames.contains('p')) rq.result.createObjectStore('p'); };
    rq.onsuccess = () => res(rq.result);
    rq.onerror   = () => rej(rq.error);
  });
}
function tx(mode){ return _db.transaction('p', mode).objectStore('p'); }
function idbSet(k, v){ return new Promise((res, rej) => {
  if(!DB_OK) return res(false);
  const r = tx('readwrite').put(v, k); r.onsuccess = () => res(true); r.onerror = () => rej(r.error); }); }
function idbDel(k){ return new Promise(res => {
  if(!DB_OK) return res(false);
  const r = tx('readwrite').delete(k); r.onsuccess = () => res(true); r.onerror = () => res(false); }); }
function idbLoadAll(){ return new Promise(res => {
  if(!DB_OK) return res(0);
  let n = 0;
  const r = tx('readonly').openCursor();
  r.onsuccess = e => { const c = e.target.result;
    if(c){ PH[c.key] = c.value; n++; c.continue(); } else res(n); };
  r.onerror = () => res(0); }); }

/* Заказы из прежних версий не хранили даты платежей — заводим по одной записи
   на заказ, датируя её днём выдачи. Дальше всё пишется точно.
   Вызывается после объявления всех помощников, не внутри load(). */
function migratePayments(){
  let added = 0;
  /* чистим дубли: если у заказа есть живые платежи, миграционный лишний */
  const dup = S.payments.filter(p => p.approx &&
    S.payments.some(q => q.bookingId === p.bookingId && !q.approx));
  if(dup.length) S.payments = S.payments.filter(p => !dup.includes(p));
  S.bookings.forEach(b => {
    if(b.migPaid) return;
    /* если по заказу уже есть платежи, восстанавливать нечего — иначе задвоение */
    if(S.payments.some(p => p.bookingId === b.id)){ b.migPaid = true; return; }
    const paid = num(b.paidTotal);
    if(paid > 0){
      const d = dressById(b.dressId);
      S.payments.push({ id: 'm' + b.id, bookingId: b.id, date: b.dateOut, amount: paid,
        kind: paid >= num(b.price) ? 'full' : 'deposit', approx: true,
        clientName: cName(b), clientId: b.clientId, clientPhone: b.clientPhone,
        dressId: b.dressId, dressName: d ? d.name : '' });
      added++;
    }
    b.migPaid = true;
  });
  if(added) save();
  return added;
}

async function initPhotos(){
  try{ _db = await openDB(); DB_OK = true; }
  catch(e){ DB_OK = false; }
  if(DB_OK) await idbLoadAll();
  /* просим iOS не вычищать данные при нехватке места */
  try{ if(navigator.storage && navigator.storage.persist) await navigator.storage.persist(); }catch(e){}
  await migratePhotos();
}
/* старые версии хранили фото прямо в записи — переносим их один раз */
async function migratePhotos(){
  let moved = 0;
  for(const d of S.dresses){
    if(typeof d.photo === 'string' && d.photo.startsWith('data:')){
      PH[dressKey(d.id)] = d.photo; await idbSet(dressKey(d.id), d.photo); d.photo = 1; moved++;
    }
  }
  for(const b of S.bookings){
    if(typeof b.idPhoto === 'string' && b.idPhoto.startsWith('data:')){
      PH[idKey(b.id)] = b.idPhoto; await idbSet(idKey(b.id), b.idPhoto); b.idPhoto = 1; moved++;
    }
  }
  if(moved){ save(); renderAll(); }
}
const photoOf = d => d && d.photo ? (PH[dressKey(d.id)] || null) : null;
const idPhotoOf = b => b && b.idPhoto ? (PH[idKey(b.id)] || null) : null;
async function setPhoto(key, data){
  if(data){
    PH[key] = data;
    const ok = await idbSet(key, data).catch(() => false);
    if(!ok) toast('⚠️ Фото не сохранилось в памяти телефона — сохраните копию в файл', 4500);
  }
  else { delete PH[key]; await idbDel(key); }
}

/* ---- записи ---- */
function load(){
  try{
    const raw = HAS_LS ? localStorage.getItem(KEY) : mem;
    if(!raw) return JSON.parse(JSON.stringify(BLANK));
    const d = JSON.parse(raw);
    const st = Object.assign(JSON.parse(JSON.stringify(BLANK)), d,
      { settings: Object.assign({}, BLANK.settings, d.settings || {}) });
    st.dresses.forEach(x => {
      x.status = 'available';                          /* стирка убрана из приложения */
      if(x.active === undefined) x.active = true;
      if(x.deposit === undefined) x.deposit = 20;      // задаток теперь у каждого платья свой
      if(x.keepPct === undefined) x.keepPct = 50;
      /* Переводим старый процент в фиксированную сумму — её потом можно поправить.
         Здесь нельзя звать num(): load() выполняется раньше, чем она объявлена. */
      if(x.ownerFee === undefined){
        const p = parseFloat(x.rentPrice) || 0, k = parseFloat(x.keepPct);
        x.ownerFee = x.ownership === 'partner'
          ? Math.round(p * (100 - (isNaN(k) ? 50 : k)) / 100) : 0;
      }
    });
    st.expenses.forEach(e => { if(!['ads','mat','other'].includes(e.cat)) e.cat = 'other'; });
    if(!Array.isArray(st.payments)) st.payments = [];
    if(!Array.isArray(st.fittings)) st.fittings = [];
    if(!Array.isArray(st.clients))  st.clients  = [];
    if(!st.settings.address || st.settings.address === ADDR_OLD) st.settings.address = ADDR_DEFAULT;
    if(st.settings.cashback === undefined) st.settings.cashback = 15;
    if(!Array.isArray(st.payments)) st.payments = [];
    if(!Array.isArray(st.fittings)) st.fittings = [];
    return st;
  }catch(e){
    /* Пустая база вместо сохранённой — это потеря всех данных.
       Лучше громко сказать и не дать перезаписать файл. */
    LOAD_FAILED = true;
    /* сохраняем нечитаемые данные отдельно, чтобы их можно было скачать и разобрать */
    try{ const r = localStorage.getItem(KEY); if(r && !localStorage.getItem(KEY + '.corrupt')) localStorage.setItem(KEY + '.corrupt', r); }catch(_){}
    try{ alert('Не удалось прочитать данные.\n\nНЕ добавляйте ничего новое — сначала восстановите копию через Настройки.'); }catch(_){}
    return JSON.parse(JSON.stringify(BLANK));
  }
}
/* Сохранение обязано быть громким: молчаливая потеря заказа хуже любой ошибки. */
function save(){
  if(LOAD_FAILED){                   /* не затираем то, что не смогли прочитать */
    try{ toast('⚠️ Не сохранено: сначала восстановите копию (Настройки)', 3500); }catch(_){}
    return false;
  }
  const raw = JSON.stringify(S);
  try{
    if(HAS_LS) localStorage.setItem(KEY, raw); else mem = raw;
    return true;
  }catch(e){
    mem = raw;
    alert('НЕ СОХРАНЕНО!\n\nПамять телефона заполнена. Эта запись потеряется, если закрыть приложение.\n\nОткройте Настройки → Сохранить в файл прямо сейчас.');
    return false;
  }
}
let S = load();

/* ---------- 2. ТЕКСТЫ ---------- */
const L = {
  available:'Свободно', reserved:'Бронь', rented:'В аренде', inactive:'Снято с проката',
  out:'В аренде', returned:'Возвращено', cancelled:'Отменён', late:'Возврат просрочен', unpaid:'Не оплачено',
  ads:'Реклама', mat:'Пошив и материалы', other:'Другое'
};
/* вкладки на экране «Заказы» */
const TABS = { reserved:'Бронь', fit:'Примерки', thinking:'Думают', out:'Заняты', all:'Все' };
const WD  = ['Вс','Пн','Вт','Ср','Чт','Пт','Сб'];
const WDF = ['Воскресенье','Понедельник','Вторник','Среда','Четверг','Пятница','Суббота'];
const MO  = ['янв','фев','мар','апр','май','июн','июл','авг','сен','окт','ноя','дек'];
const MOP = ['январе','феврале','марте','апреле','мае','июне','июле','августе','сентябре','октябре','ноябре','декабре'];
const MOR = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
const MOF = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];

/* ---------- 3. УТИЛИТЫ ---------- */
const $  = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2,7);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const jsq = s => esc(JSON.stringify(String(s == null ? '' : s)));   /* безопасная строка внутри onclick */
const nv = x => (x === 0 || x == null || x === '') ? '' : x;

/* даты — обычные строки 'ГГГГ-ММ-ДД', сравниваются напрямую, без часовых поясов */
function iso(d){ const x = d || new Date(); const p = n => String(n).padStart(2,'0');
  return x.getFullYear() + '-' + p(x.getMonth()+1) + '-' + p(x.getDate()); }
const TODAY = iso();
function addDays(s, n){ const [y,m,d] = s.split('-').map(Number); return iso(new Date(y, m-1, d+n)); }
function diffDays(a, b){ const p = s => { const [y,m,d] = s.split('-').map(Number); return Date.UTC(y,m-1,d); };
  return Math.round((p(b) - p(a)) / 86400000); }
function dowOf(s){ const [y,m,d] = s.split('-').map(Number); return new Date(y,m-1,d).getDay(); }
const fmtDate  = s => s ? Number(s.slice(8)) + ' ' + MO[Number(s.slice(5,7))-1] : '—';
const fmtLong  = s => s ? Number(s.slice(8)) + ' ' + MO[Number(s.slice(5,7))-1] + ' ' + s.slice(0,4) : '—';
const ym       = s => (s || TODAY).slice(0,7);
const monthLbl = m => MOF[Number(m.slice(5,7))-1] + ' ' + m.slice(0,4);
const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(',','.')); return isNaN(n) ? 0 : n; };
const azn = n => Math.round(num(n)).toLocaleString('en-US').replace(/,/g,' ');
const aznK = n => { const v = Math.round(num(n)); return Math.abs(v) >= 1000 ? (v/1000).toFixed(1).replace('.0','') + 'k' : String(v); };
const plural = (n, a, b, c) => { const n1 = Math.abs(n) % 100, n2 = n1 % 10;
  if(n1 > 10 && n1 < 20) return c; if(n2 > 1 && n2 < 5) return b; if(n2 === 1) return a; return c; };
const nOrders = n => n + ' ' + plural(n,'заказ','заказа','заказов');
const nTimes  = n => n + ' ' + plural(n,'раз','раза','раз');

let toastTimer;
function toast(msg, ms){ const el = $('#toast'); el.textContent = msg; el.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('on'), ms || 1900); }
function haptic(){ if(navigator.vibrate) navigator.vibrate(8); }

/* ---------- 4. ЛОГИКА ---------- */
const dressById = id => S.dresses.find(d => d.id === id);
const liveB = () => S.bookings.filter(b => b.status === 'reserved' || b.status === 'out');
/* Платье занимают только подтверждённые заказы: нет задатка — нет брони.
   Неподтверждённые живут в «Думают» и никого не блокируют. */
const holdB = () => S.bookings.filter(b => b.status === 'out' || (b.status === 'reserved' && b.depositPaid));
const unconfirmed = () => S.bookings.filter(b => b.status === 'reserved' && !b.depositPaid);
const overlaps = (a1,a2,b1,b2) => a1 <= b2 && b1 <= a2;
const findClash = (dressId, o, bk, ignore) =>
  holdB().find(b => b.dressId === dressId && b.id !== ignore && overlaps(o, bk, b.dateOut, b.dateBack));

/* Состояние платья. Приоритет: в аренде → забронировано → свободно.
   Платье может быть свободно сегодня и при этом иметь брони на будущее. */
function liveStatus(d){
  if(d.active === false) return 'inactive';
  const bs = holdB().filter(b => b.dressId === d.id);
  /* «В аренде» — только когда платье физически отдали. Пока не выдали,
     оно висит на вешалке и остаётся бронью, даже если дата уже наступила. */
  if(bs.some(b => b.status === 'out')) return 'rented';
  if(bs.some(b => b.status === 'reserved' && b.dateBack >= TODAY)) return 'reserved';
  return 'available';
}
/* все будущие брони платья — их может быть сколько угодно, лишь бы даты не пересекались */
const dressReservations = id => holdB()
  .filter(b => b.dressId === id && b.dateBack >= TODAY)
  .sort((a,b) => a.dateOut.localeCompare(b.dateOut));

/* деньги по одному заказу */
/* Подруге отдаётся фиксированная сумма с проката, а не процент —
   так она и договаривается. Больше цены платья отдать нельзя. */
function ownerCut(b){
  const d = dressById(b.dressId);
  if(!d || d.ownership !== 'partner') return 0;
  const fee = b.ownerFee != null ? num(b.ownerFee) : num(d.ownerFee);
  return Math.min(num(b.price), Math.max(0, fee));
}
const myCut = b => num(b.price) - ownerCut(b);
const balance  = b => Math.max(0, num(b.price) - num(b.paidTotal));
function payState(b){
  if(num(b.paidTotal) >= num(b.price) && num(b.price) > 0) return 'full';
  if(b.depositPaid) return 'deposit';
  return 'none';
}

/* ---- ЖУРНАЛ ПЛАТЕЖЕЙ ----
   Каждое полученное движение денег — отдельная запись с датой.
   Имя клиентки и платье дублируются внутрь, чтобы запись пережила удаление заказа. */
const PKIND = { deposit:'Задаток', rest:'Доплата', full:'Оплата', refund:'Возврат при отмене заказа', correction:'Исправление суммы' };
function addPayment(b, amount, kind, date){
  if(!amount) return;
  const d = dressById(b.dressId);
  S.payments.push({ id: uid(), bookingId: b.id, date: date || TODAY, amount: num(amount), kind,
    clientName: cName(b), clientId: b.clientId, clientPhone: b.clientPhone,
    dressId: b.dressId, dressName: d ? d.name : '' });
}
const paymentsSorted = () => S.payments.slice().sort((a,b) =>
  b.date.localeCompare(a.date) || b.id.localeCompare(a.id));

/* ---- ПРАВИЛА ВЫДАЧИ И ПРИЁМА ---- */
/* Кто сейчас физически держит платье. Пока оно не вернулось, выдать его второй раз нельзя. */
const heldBy = b => S.bookings.find(x => x.dressId === b.dressId && x.id !== b.id && x.status === 'out');
/* платье не уходит из дома без задатка, без полной оплаты и пока оно у другой клиентки */
const canHandOut = b => !!b.depositPaid && balance(b) <= 0 && !heldBy(b);
function handOutBlock(b){
  if(!b.depositPaid) return 'Сначала получите задаток — без него платье не выдаётся';
  if(balance(b) > 0)  return 'Остаток ' + azn(balance(b)) + ' ₼ не оплачен — платье выдаётся только после полной оплаты';
  const h = heldBy(b);
  if(h) return 'Платье ещё у ' + (h.clientName || 'другой клиентки') +
    (h.dateBack < TODAY ? ' — возврат был ' + fmtDate(h.dateBack) : ' — возврат ' + fmtDate(h.dateBack));
  return '';
}
/* платье не принимается обратно, пока не заплачено всё */
const canTakeBack = b => balance(b) <= 0;

/* ---- ПОИСК ПОСТОЯННОЙ КЛИЕНТКИ ---- */
/* по последним 9 цифрам телефона или по нику в Instagram */
function findClient(phone, insta){
  const p = phoneKey(phone), i = String(insta||'').replace(/^@/,'').toLowerCase();
  if(p.length < 5 && i.length < 3) return null;
  const hits = S.bookings.filter(b =>
    (p.length >= 5 && phoneKey(b.clientPhone) === p) ||
    (i.length >= 3 && String(b.clientInsta||'').toLowerCase() === i));
  if(!hits.length) return null;
  hits.sort((a,b) => b.dateOut.localeCompare(a.dateOut));
  const last = hits[0];
  return { name:last.clientName, phone:last.clientPhone, insta:last.clientInsta,
           idPhoto: (() => { const h = hits.find(x => x.idPhoto); return h ? (PH[idKey(h.id)] || null) : null; })(),
           n:hits.length, sum:hits.reduce((s,b) => s + num(b.price), 0), last:last.dateOut };
}

/* ---- КАЛЕНДАРЬ iPhone ---- */
/* Приложение не умеет само присылать уведомления — для этого нужен сервер.
   Зато событие в Календаре даёт настоящее напоминание со звуком. */

/* ---- ЧТО ТРЕБУЕТ ВНИМАНИЯ (для бейджей) ---- */
function attention(){
  const overdue = holdB().filter(b => b.status === 'out' && b.dateBack < TODAY);
  const stale   = holdB().filter(b => b.status === 'reserved' && b.dateOut < TODAY);
  const today   = holdB().filter(b => b.dateOut === TODAY || b.dateBack === TODAY);
  /* выданное и возвращённое по правилам всегда оплачено, поэтому долг бывает только у броней */
  const unpaid  = holdB().filter(b => b.status === 'reserved' && balance(b) > 0);
  const noDep   = unconfirmed();          /* не дела на сегодня, а список «Думают» */
  return { overdue, stale, today, unpaid, noDep,
           total: overdue.length + stale.length + today.length };
}

/* нормализуем телефон, чтобы один клиент не размножался */
const phoneKey = p => String(p || '').replace(/\D/g,'').slice(-9);
/* ---------- КЛИЕНТКИ ----------
   Раньше имя и телефон лежали копией в каждом заказе: поправить номер
   можно было только вручную во всех заказах. Теперь клиентка — отдельная
   запись, а заказы ссылаются на неё через clientId. */
const ckey = o => phoneKey(o.clientPhone) ||
  (o.clientInsta ? '@' + String(o.clientInsta).replace(/^@/,'').toLowerCase() : '') ||
  String(o.clientName || '').trim().toLowerCase();

/* один раз собираем клиенток из существующих заказов и примерок */
function buildClients(st){
  const byKey = new Map();
  st.clients.forEach(c => { const k = ckey(c.phone ? {clientPhone:c.phone} : {clientInsta:c.insta, clientName:c.name});
    if(k) byKey.set(k, c); });
  const touch = (o, when) => {
    const k = ckey(o); if(!k) return null;
    let c = byKey.get(k);
    if(!c){
      c = { id: uid(), name:o.clientName || '', phone:o.clientPhone || '',
            insta:String(o.clientInsta || '').replace(/^@/,''), note:'', since: when || TODAY };
      st.clients.push(c); byKey.set(k, c);
    }
    /* самое свежее написание имени считаем верным */
    if(when && when >= (c._seen || '')){ c._seen = when; if(o.clientName) c.name = o.clientName; }
    if(!c.phone && o.clientPhone) c.phone = o.clientPhone;
    if(!c.insta && o.clientInsta) c.insta = String(o.clientInsta).replace(/^@/,'');
    if(when && when < c.since) c.since = when;
    return c.id;
  };
  st.bookings.forEach(b => { const id = touch(b, b.dateOut); if(id) b.clientId = id; });
  st.fittings.forEach(f => { const id = touch(f, f.date);   if(id) f.clientId = id; });
  st.payments.forEach(p => { if(!p.clientId){ const b = st.bookings.find(x => x.id === p.bookingId);
    if(b) p.clientId = b.clientId; } });
  st.clients.forEach(c => { delete c._seen; });
}
const clientById = id => S.clients.find(c => c.id === id);
/* имя и контакты всегда берём из записи клиентки — она источник правды */
const cOf   = o => (o && o.clientId && clientById(o.clientId)) || null;
const cName = o => { const c = cOf(o); return (c && c.name) || (o && o.clientName) || '—'; };
const cPhone= o => { const c = cOf(o); return (c && c.phone) || (o && o.clientPhone) || ''; };
const cInsta= o => { const c = cOf(o); return String((c && c.insta) || (o && o.clientInsta) || '').replace(/^@/,''); };

/* правка клиентки переписывает и копии в заказах — чтобы копия в файле не устарела */
function syncClient(c){
  S.bookings.forEach(b => { if(b.clientId === c.id){ b.clientName=c.name; b.clientPhone=c.phone; b.clientInsta=c.insta; } });
  S.fittings.forEach(f => { if(f.clientId === c.id){ f.clientName=c.name; f.clientPhone=c.phone; f.clientInsta=c.insta; } });
  S.payments.forEach(p => { if(p.clientId === c.id) p.clientName = c.name; });
}
/* находим или заводим клиентку по введённым контактам */
function ensureClient(o){
  const k = ckey(o); if(!k) return null;
  let c = S.clients.find(x => ckey({clientPhone:x.phone, clientInsta:x.insta, clientName:x.name}) === k);
  if(!c){ c = { id: uid(), name:o.clientName||'', phone:o.clientPhone||'',
                insta:String(o.clientInsta||'').replace(/^@/,''), note:'', since:TODAY };
    S.clients.push(c); }
  else { if(o.clientName) c.name = o.clientName;
         if(o.clientPhone) c.phone = o.clientPhone;
         if(o.clientInsta) c.insta = String(o.clientInsta).replace(/^@/,''); }
  return c.id;
}
/* сводка по клиентке: заказы, деньги, примерки */
function clientStats(id){
  const bs = S.bookings.filter(b => b.clientId === id);
  const done = bs.filter(b => b.status !== 'cancelled');
  const fs = S.fittings.filter(f => f.clientId === id);
  const dates = done.map(b => b.dateOut).sort();
  return { n: done.length, cx: bs.length - done.length,
           sum: done.reduce((s,b) => s + num(b.price), 0),
           paid: done.reduce((s,b) => s + num(b.paidTotal), 0),
           debt: done.reduce((s,b) => s + balance(b), 0),
           last: dates[dates.length-1] || '', first: dates[0] || '',
           fits: fs.length, fitOnly: done.length === 0 && fs.length > 0,
           /* пришла, померила и ничего не заказала — это лид, за которым стоит вернуться */
           cameNoOrder: done.length === 0 && fs.some(f => f.status === 'came'),
           /* записалась и не пришла — если дважды, слот ей лучше не держать */
           noshow: fs.some(f => f.status === 'noshow') && !fs.some(f => f.status === 'came'),
           waiting: done.length === 0 && fs.some(f => f.status === 'planned'),
           thinking: done.length === 0 && fs.some(f => f.status === 'thinking'),
           bs, fs };
}
/* Номер для WhatsApp. Иностранный код сохраняем как есть — иначе чат
   откроется с чужим человеком. 994 подставляем только к местным 9 цифрам. */
function waNum(p){
  let d = String(p || '').replace(/\D/g,'');
  if(!d) return '';
  if(d.startsWith('00')) d = d.slice(2);
  if(d.startsWith('994')) return d;
  if(d.length === 10 && d.startsWith('0')) return '994' + d.slice(1);   // 0501234567
  if(d.length === 9) return '994' + d;                                   // 501234567
  return d;                                                              // уже с кодом другой страны
}
const clientKey = b => phoneKey(b.clientPhone) || ('@' + String(b.clientInsta || '').toLowerCase()) || String(b.clientName || '').toLowerCase();

/* ---------- 5. ПЕРИОДЫ И СТАТИСТИКА ---------- */
let customR = [addDays(TODAY,-29), TODAY];   // свой период, по умолчанию последние 30 дней
function rangeFor(p){
  if(p === 'custom') return customR.slice();
  if(p === 'all') return ['0000-01-01','9999-12-31'];
  if(p === 'm')   return [ym(TODAY) + '-01', ym(TODAY) + '-31'];
  const n = p === '3m' ? 3 : 12;
  const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - (n-1));
  return [iso(d), '9999-12-31'];
}
const inRange = (d, r) => d >= r[0] && d <= r[1];

/* деньги от проданных платьев — это доход, но не аренда,
   поэтому они не искажают средний чек и статистику заказов */
/* Задаток, оставшийся у неё после отмены. Это заработок, но не аренда:
   в оборот и средний чек он не идёт, иначе портит статистику по заказам. */
function keptIn(r){
  return S.bookings.filter(b => b.status === 'cancelled' && num(b.keptAmount) > 0 &&
    inRange(b.cancelDate || b.dateOut, r));
}
function stats(r){
  const all    = S.bookings.filter(b => b.status !== 'cancelled' && inRange(b.dateOut, r));
  const done   = all.filter(b => b.status === 'out' || b.status === 'returned');
  const future = all.filter(b => b.status === 'reserved');
  const gross    = done.reduce((s,b) => s + num(b.price), 0);
  const payouts  = done.reduce((s,b) => s + ownerCut(b), 0);
  const received = done.reduce((s,b) => s + Math.min(num(b.paidTotal), num(b.price)), 0);
  const exps     = S.expenses.filter(e => expIn(e, r) > 0);
  const exp      = S.expenses.reduce((s,e) => s + expIn(e, r), 0);
  const expAds   = S.expenses.filter(e => e.cat === 'ads').reduce((s,e) => s + expIn(e, r), 0);
  const expMat   = S.expenses.filter(e => e.cat === 'mat').reduce((s,e) => s + expIn(e, r), 0);
  const expOther = exp - expAds - expMat;
  const keptList = keptIn(r);
  const kept     = keptList.reduce((s,b) => s + num(b.keptAmount), 0);
  const cancels  = S.bookings.filter(b => b.status === 'cancelled' && inRange(b.cancelDate || b.dateOut, r)).length;
  const owing    = all.reduce((s,b) => s + balance(b), 0);
  const noDep    = all.filter(b => !b.depositPaid && b.status !== 'returned');
  /* Оборот считаем по кассе: сколько денег реально пришло за период.
     Задаток попадает в тот месяц, когда его получили, остаток — когда доплатили,
     возвращённые деньги вычитаются. Удержанный задаток отдельно считать не надо —
     он уже учтён в тот день, когда клиентка его принесла. */
  const pays     = S.payments.filter(p => inRange(p.date, r));
  const turnover = pays.reduce((s,p) => s + num(p.amount), 0);
  const nRest    = pays.filter(p => p.amount > 0 && (p.kind === 'rest' || p.kind === 'full')).length;
  const nDep     = pays.filter(p => p.amount > 0 && p.kind === 'deposit').length;
  return { n: done.length, gross, turnover, nRest, nDep, payouts, exp, expAds, expMat, expOther,
           received, owing, noDep, kept, keptList, cancels,
           avg: done.length ? gross / done.length : 0,
           net: turnover - payouts - exp };
}

/* Делим выбранный период на отрезки: короткий — по дням, средний — по неделям,
   длинный — по месяцам. Все графики строятся на этих отрезках. */
function buckets(r){
  let from = r[0], to = r[1];
  if(from === '0000-01-01'){
    const ds = S.bookings.map(b => b.dateOut).concat(S.expenses.map(e => e.date));
    from = ds.length ? ds.reduce((a,b) => a < b ? a : b) : ym(TODAY) + '-01';
  }
  if(to === '9999-12-31' || to > TODAY) to = TODAY;
  if(to < from) to = from;
  const days = diffDays(from, to) + 1, out = [];
  if(days <= 14){
    for(let i = 0; i < days; i++){ const d = addDays(from, i);
      out.push({ from:d, to:d, label: String(Number(d.slice(8))) }); }
  } else if(days <= 92){
    let a = from;
    while(a <= to){
      const b = addDays(a,6) > to ? to : addDays(a,6);
      out.push({ from:a, to:b, label: Number(a.slice(8)) + '.' + Number(a.slice(5,7)) });
      a = addDays(b,1);
    }
  } else {
    let y = Number(from.slice(0,4)), m = Number(from.slice(5,7));
    while(out.length < 60){
      const ms = y + '-' + String(m).padStart(2,'0');
      const bs = ms + '-01', be = ms + '-31';
      out.push({ from: bs < from ? from : bs, to: be > to ? to : be, label: MO[m-1] });
      if(be >= to) break;
      m++; if(m > 12){ m = 1; y++; }
    }
  }
  return out;
}

function dressRank(r){
  return S.dresses.map(d => {
    const bs = S.bookings.filter(b => b.dressId === d.id && b.status !== 'cancelled' && inRange(b.dateOut, r));
    return { d, n: bs.length,
             gross: bs.reduce((s,b) => s + num(b.price), 0),
             mine:  bs.reduce((s,b) => s + myCut(b), 0) };
  }).sort((a,b) => b.mine - a.mine || b.n - a.n);
}
function clientRank(r){
  const map = new Map();
  S.bookings.filter(b => inRange(b.dateOut, r)).forEach(b => {
    const k = b.clientId || clientKey(b); if(!k) return;
    const c = map.get(k) || { id:b.clientId, name:cName(b), phone:cPhone(b), insta:cInsta(b), n:0, sum:0, last:'', cx:0 };
    if(b.status === 'cancelled'){ c.cx++; } else { c.n++; c.sum += num(b.price); }
    if(b.dateOut > c.last) c.last = b.dateOut;
    c.name = cName(b);
    map.set(k, c);
  });
  return Array.from(map.values()).filter(c => c.n || c.cx).sort((a,b) => b.sum - a.sum);
}

/* ---------- 6. ФОТО (сжимаем — localStorage ~5 МБ) ---------- */
function readPhoto(file, cb, maxPx, q){
  const fr = new FileReader();
  fr.onload = () => {
    const img = new Image();
    img.onload = () => {
      const MAX = maxPx || 520; let { width:w, height:h } = img;
      const k = Math.min(1, MAX / Math.max(w,h)); w = Math.round(w*k); h = Math.round(h*k);
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      cb(c.toDataURL('image/jpeg', q || 0.62));
    };
    img.onerror = () => cb(null); img.src = fr.result;
  };
  fr.onerror = () => cb(null);
  fr.readAsDataURL(file);
}
/* ============================================================
   ОТРИСОВКА
   ============================================================ */
let showIns = false, openList = {};
let TAB = 'today', homeTab = 'ord', bookFilter = 'reserved', wardFilter = 'all', period = 'm';
let wardDate = null;   /* { o, bk } — показать платья, свободные на эти даты */

/* Раскрытие списка не должно прокручивать страницу: она уже смотрит на этот список. */
function keepScroll(fn){
  const el = document.getElementById('app');
  const winY = window.pageYOffset || document.documentElement.scrollTop || 0;
  const appY = el ? el.scrollTop : 0;
  fn();
  const back = () => {
    try{ window.scrollTo(0, winY); }catch(e){}
    if(document.scrollingElement) document.scrollingElement.scrollTop = winY;
    if(el) el.scrollTop = appY;
  };
  back();
  if(typeof requestAnimationFrame === 'function') requestAnimationFrame(back);
}
function toTop(){
  try{ window.scrollTo(0,0); }catch(e){}
  if(document.scrollingElement) document.scrollingElement.scrollTop = 0;
  if(document.documentElement)  document.documentElement.scrollTop  = 0;
  if(document.body)             document.body.scrollTop             = 0;
  const app = document.getElementById('app'); if(app) app.scrollTop = 0;
}
/* Подпись у кнопки, чтобы не гадать, что она добавит.
   На «Клиентах» её нет: клиентка заводится сама из примерки или заказа. */
const FAB = { today:'Добавить', book:'Добавить', ward:'Новое платье', money:'Расход' };
function drawFab(){
  const b = document.getElementById('fab'), l = document.getElementById('fabLbl');
  if(!b || !l) return;
  const t = FAB[TAB];
  b.classList.toggle('off', !t);
  l.textContent = t || '';
}
function go(tab){
  TAB = tab;
  try{ localStorage.setItem('atelier.view', tab + '|' + homeTab); }catch(e){}
  $$('.screen').forEach(s => s.classList.toggle('on', s.id === 's-' + tab));
  $$('.tab').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  renderAll();
  drawFab();
  toTop();                 /* после отрисовки, иначе высота ещё старая */
  if(typeof requestAnimationFrame === 'function') requestAnimationFrame(toTop);
  setTimeout(toTop, 0);
}
function fabAction(){
  haptic();
  if(TAB === 'cli')   return;                /* клиентки заводятся сами */
  if(TAB === 'ward')  return dressForm();
  if(TAB === 'money') return expenseForm();
  /* заказ можно завести сразу, без примерки (звонок, Директ, клиентка у двери) */
  openSheet(`<h3>Добавить</h3><div style="height:12px"></div>
    <button class="btn" data-on-click="closeSheet();setTimeout(() => bookingForm(null, null), 280)">👗 Новый заказ</button><div style="height:9px"></div>
    <button class="btn ghost" data-on-click="closeSheet();setTimeout(() => fittingForm(), 280)">✂️ Примерка</button><div style="height:9px"></div>
    <button class="btn ghost" data-on-click="closeSheet();setTimeout(() => expenseForm(), 280)">💸 Расход</button><div style="height:9px"></div>
    <button class="btn ghost" data-on-click="closeSheet()">Отмена</button>`);
}
/* рисуем только открытый экран — остальные перерисуются при переходе на них (go → renderAll) */
const RENDER = { today: () => renderToday(), book: () => renderBookings(), cli: () => renderClients(),
                 ward: () => renderWardrobe(), money: () => renderMoney() };
function renderAll(){ (RENDER[TAB] || RENDER.today)(); renderBadges(); }
/* красные счётчики на вкладках — единственное «уведомление», которое приложение может показать само */
function renderBadges(){
  const a = attention();
  const put = (tab, n) => {
    const el = document.querySelector(`.tab[data-tab="${tab}"]`); if(!el) return;
    const old = el.querySelector('.bdg'); if(old) old.remove();
    if(n > 0) el.insertAdjacentHTML('beforeend', `<span class="bdg">${n > 99 ? '99+' : n}</span>`);
  };
  put('today', a.overdue.length + a.today.length);
  put('book',  a.unpaid.length + a.noDep.length);
  if(navigator.setAppBadge) navigator.setAppBadge(a.total).catch(() => {});
}

const thumb = d => { const p = photoOf(d);
  return p ? `<img class="thumb" src="${p}" alt="">`
           : `<div class="thumb ph">${esc((d && d.name || '?').slice(0,2).toUpperCase())}</div>`; };
const chip = k => `<span class="chip c-${k}">${L[k] || k}</span>`;
/* карандаш рисуем вручную: текстовый символ ✎ на iPhone превращается в пустой квадрат */
const NOTE_ICON = '<span class="noteflag" title="есть заметка">'
  + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">'
  + '<path d="M4 20h4L19 9a2.5 2.5 0 0 0-3.5-3.5L4.5 16.5z"/></svg></span>';

/* Каждый заказ показывает два состояния: что с платьем и что с деньгами.
   Они переносятся на вторую строку, если не помещаются рядом. */
function lifeKey(b){
  if(b.status === 'out') return b.dateBack < TODAY ? 'late' : 'out';
  return b.status;
}
function payChip(b){
  if(b.status === 'cancelled')
    return num(b.keptAmount) ? `<span class="chip c-paid">Задаток ${azn(b.keptAmount)} ₼ мне</span>`
                             : '<span class="chip c-cancelled">Деньги возвращены</span>';
  if(!b.depositPaid)      return '<span class="chip c-nodep">Не подтверждён</span>';
  if(balance(b) > 0)      return `<span class="chip c-unpaid">Долг ${azn(balance(b))} ₼</span>`;
  return '<span class="chip c-paid">Оплачено</span>';
}
/* Бронь без задатка — это и есть «не подтверждён», второй чип был бы противоречием. */
const statusChips = b => `<div class="chips">${
  b.status === 'reserved' && !b.depositPaid
    ? '<span class="chip c-nodep">Не подтверждён</span>'
    : chip(lifeKey(b)) + payChip(b)}</div>`;

/* ---------- SVG-график: вертикальные столбцы ---------- */

/* ---------------- СЕГОДНЯ ---------------- */

function renderToday(){
  $('#todayDate').textContent = WDF[dowOf(TODAY)] + ', ' + Number(TODAY.slice(8)) + ' ' + MOR[Number(TODAY.slice(5,7))-1];
  const act = liveB();
  const overdue  = act.filter(b => b.status === 'out' && b.dateBack < TODAY);
  const dueToday = act.filter(b => b.status === 'out' && b.dateBack === TODAY);
  /* без задатка заказа ещё нет — такие живут в «Думают», а не в делах на сегодня */
  /* Задаток внесён, дата выдачи прошла, платье так и не забрали.
     Это не «сегодня» — это зависший заказ, с ним надо что-то решить. */
  const stale    = act.filter(b => b.status === 'reserved' && b.depositPaid && b.dateOut < TODAY);
  const outToday = act.filter(b => b.status === 'reserved' && b.depositPaid && b.dateOut === TODAY);
  const outTomor = act.filter(b => b.status === 'reserved' && b.depositPaid && b.dateOut === addDays(TODAY,1));
  const soon = act.filter(b => b.status === 'reserved' && b.depositPaid && b.dateOut > addDays(TODAY,1) && b.dateOut <= addDays(TODAY,7))
                  .sort((a,b) => a.dateOut.localeCompare(b.dateOut));
  const resv = act.filter(b => b.status === 'reserved' && b.depositPaid);
  const busy = S.dresses.filter(d => liveStatus(d) === 'rented').length;
  const conf = resv;
  const due  = conf.reduce((s,b) => s + balance(b), 0);

  const fToday = fitsOn(TODAY).filter(f => f.status === 'planned');
  const fTomor = fitsOn(addDays(TODAY,1)).filter(f => f.status === 'planned');
  const fLater = fitsUpcoming().filter(f => f.date > addDays(TODAY,1) && f.date <= addDays(TODAY,6));
  const fAll   = fToday.length + fTomor.length + fLater.length;

  let h = `<div class="card">
    <div class="hero">
      <div class="hl">
        <div class="lbl">Ожидается</div>
        <div class="money" style="margin-top:7px">${azn(due)}<span class="cur">₼</span></div>
        <div class="tiny" style="margin-top:8px">${nOrders(conf.length)} ${plural(conf.length,'ждёт','ждут','ждут')} выдачи</div>
      </div>
      <div class="hr">
        <button class="lv" data-on-click="bookFilter='reserved';go('book')">
          <span class="n" style="color:var(--brass)">${resv.length}</span><span class="k">Бронь</span></button>
        <button class="lv" data-on-click="bookFilter='out';go('book')">
          <span class="n" style="color:var(--alert)">${busy}</span><span class="k">Занято</span></button>
        <button class="lv" data-on-click="homeTab='fit';renderToday();toTop()">
          <span class="n" style="color:var(--plum)">${fAll}</span><span class="k">Примерки</span></button>
      </div>
    </div>
  </div>
  <div class="htabs">
    <button class="ht ${homeTab==='ord'?'on':''}" data-on-click="homeTab='ord';renderToday();toTop()">Заказы</button>
    <button class="ht ${homeTab==='fit'?'on':''}" data-on-click="homeTab='fit';renderToday();toTop()">Примерки</button>
  </div>`;

  const bookRow = (b, tail) => {
    const dr = dressById(b.dressId);
    return `<div class="row" data-on-click="bookingSheet(a0)" data-a0="${esc(b.id)}">${thumb(dr)}
      <div class="grow">
        <div class="nm">${esc(cName(b))}${b.notes ? ' ' + NOTE_ICON : ''}</div>
        <div class="code">${esc(dr ? dr.name : '—')}</div>
        ${statusChips(b)}
        <div class="tiny" style="margin-top:5px">${tail}</div>
      </div>
      <div class="amt">${azn(b.price)}</div></div>`;
  };
  const block = (title, arr, red, fn) => arr.length
    ? `<div class="sect"><h2 class="day${red?' alert':''}">${title} · <b>${arr.length}</b></h2></div>
       <div class="card" style="padding:2px 15px">${arr.map(fn).join('')}</div>` : '';

  if(homeTab === 'ord'){
    h += block('Возврат просрочен', overdue, 1, b => bookRow(b, `<span style="color:var(--alert)">${nDays(diffDays(b.dateBack, TODAY))} просрочки</span>`));
    h += block('Не забрали платье', stale, 1, b => bookRow(b,
      `<span style="color:var(--alert)">выдача была ${nDays(diffDays(b.dateOut, TODAY))} назад</span>`));
    h += block('Возврат сегодня', dueToday, 0, b => bookRow(b, fmtDate(b.dateBack)));
    h += block('Выдать сегодня', outToday, 0, b => { const h2 = heldBy(b);
      return bookRow(b, h2
        ? `<span style="color:var(--alert)">платье ещё у ${esc(cName(h2))}</span>`
        : `${fmtDate(b.dateOut)} → ${fmtDate(b.dateBack)}`); });
    h += block('Выдать завтра', outTomor, 0, b => { const h2 = heldBy(b);
      return bookRow(b, h2
        ? `<span style="color:var(--alert)">платье ещё у ${esc(cName(h2))}</span>`
        : `${fmtDate(b.dateOut)} → ${fmtDate(b.dateBack)}`); });
    h += block('Выдать ближайшие 7 дней', soon, 0, b => bookRow(b, `${fmtDate(b.dateOut)} · через ${nDays(diffDays(TODAY, b.dateOut))}`));
    if(!overdue.length && !stale.length && !dueToday.length && !outToday.length && !outTomor.length && !soon.length){
      h += `<div class="empty"><div class="t">На сегодня заказов нет</div>
        <div class="s">Спокойный день. Добавьте заказ или запишите примерку.</div></div>
        <button class="btn" data-on-click="fabAction()">Добавить</button>`;
    }
  } else {
    const fblock = (title, arr) => arr.length
      ? `<div class="sect"><h2 class="day">${title} · <b>${arr.length}</b></h2></div>
         <div class="card" style="padding:2px 15px">${arr.map(f => fitRow(f)).join('')}</div>` : '';
    h += fblock('Сегодня', fToday);
    h += fblock('Завтра', fTomor);
    h += fblock('Следующие 5 дней', fLater);
    if(!fAll){
      h += `<div class="empty"><div class="t">Примерок не назначено</div>
        <div class="s">Запишите клиентку — она придёт мерить и часто уходит с заказом.</div></div>
        <button class="btn" data-on-click="fittingForm()">Записать на примерку</button>`;
    } else {
      h += `<div style="height:6px"></div><button class="btn ghost" data-on-click="fittingsList()">Все примерки</button>`;
    }
  }
  $('#todayBody').innerHTML = h;
  try{ localStorage.setItem('atelier.view', TAB + '|' + homeTab); }catch(e){}
  const todo = overdue.length + stale.length + dueToday.length + outToday.length + fToday.length;
  $('#todaySub').textContent = todo
    ? todo + ' ' + plural(todo,'дело','дела','дел') + ' на сегодня'
    : 'на сегодня дел нет';
}
const nDays = n => n + ' ' + plural(n,'день','дня','дней');

function fitRow(f, withDate){
  const ds = (f.dressIds || []).map(x => dressById(x)).filter(Boolean);
  const wa = waNum(cPhone(f));
  return `<div class="row" data-on-click="fittingSheet(a0)" data-a0="${esc(f.id)}">
    <div class="fittime">${esc(f.time || '')}${withDate?`<i>${fmtDate(f.date)}</i>`:''}</div>
    <div class="grow"><div class="nm">${esc(cName(f))}${f.note ? ' ' + NOTE_ICON : ''}</div>
      <div class="tiny">${ds.length ? ds.map(d=>esc(d.name)).join(', ') : 'платья не выбраны'}</div></div>
    ${wa?`<button class="fbtn${remindClass(f)}" data-on-click="event.stopPropagation();remindFit(a0)" data-a0="${esc(f.id)}">Напомнить</button>`:''}
  </div>`;
}
const MOAZ = ['yanvar','fevral','mart','aprel','may','iyun','iyul','avqust','sentyabr','oktyabr','noyabr','dekabr'];
/* «сегодня» и «завтра» читаются живее даты; дальше — обычное число */
const dAZ = d => d === TODAY ? 'bu gün' : d === addDays(TODAY,1) ? 'sabah'
  : Number(d.slice(8)) + ' ' + MOAZ[Number(d.slice(5,7))-1];
const dRU = d => d === TODAY ? 'сегодня' : d === addDays(TODAY,1) ? 'завтра'
  : Number(d.slice(8)) + ' ' + MOR[Number(d.slice(5,7))-1];
const SEP = '\n——————\n';

/* напоминание накануне примерки */
function reminderText(f){
  const t = f.time || '';
  return 'Salam! 🌷\nSizə Sakiné Couture-dan yazırıq.\n'
       + 'Sizi ' + dAZ(f.date) + ', saat ' + t + ' gözləyirik.\n'
       + 'Zəhmət olmasa, qeydiyyatınızı təsdiqləyin. Sizi məmnuniyyətlə gözləyəcəyik 🤍'
       + SEP
       + 'Здравствуйте! 🌷\nЭто Sakiné Couture.\n'
       + 'Вы записаны на примерку ' + dRU(f.date) + ' в ' + t + '.\n'
       + 'Пожалуйста, подтвердите Вашу запись. Будем рады видеть Вас 🤍';
}
/* подтверждение сразу после записи: адрес и что примерка ни к чему не обязывает */
function fitInfoText(f){
  const t = f.time || '', ad = S.settings.address || ADDR_DEFAULT;
  return 'Salam! 🌷\nSizə Sakiné Couture-dan yazırıq.\n'
       + 'Sizi ' + dAZ(f.date) + ', saat ' + t + ' gözləyirik 🤍 Zəhmət olmasa, gəlişinizi təsdiqləyin!\n\n'
       + 'Ünvan: ' + ad
       + SEP
       + 'Здравствуйте! 🌷\nЭто Sakiné Couture.\n'
       + 'Ждём Вас ' + dRU(f.date) + ' в ' + t + ' 🤍 Просим Вас подтвердить Вашу запись!\n\n'
       + 'Адрес: ' + ad;
}
/* условия проката — суммы берём из самого заказа, чтобы текст не расходился с приложением */
function termsText(b){
  const d = dressById(b.dressId);
  const dep = azn(b.deposit || 20), cb = azn(S.settings.cashback || 15);
  return 'Bu paltar Sizə çox yaraşdi 😍 Onu ' + dAZ(b.dateOut) + ' üçün Sizin adınıza saxladim!\n'
   + 'Hər şeyin rahat keçməsi üçün bir neçə məqam 🤍\n'
   + '1. Paltarı ' + dep + ' ₼ beh və şəxsiyyət vəsiqəsinin şəkli ilə saxlayıram — birbaşa WhatsApp-a göndərə bilərsiniz. Bundan sonra tarix Sizindir, heç kimə verməyəcəyəm 🔒\n'
   + '2. İcarə — iki axşamlıq (bu gün götürdünüz, sabah geyindiniz, biri gün bizə qaytardınız 🙂)\n'
   + '3. Geri qaytarma — ' + dAZ(b.dateBack) + ', saat 18:00-ə qədər.\n'
   + '4. Yuyulma və ütü mənim üzərimdədir, bu barədə heç düşünməyin ✨\n'
   + '5. Ciddi zədə və ya gecikmə olarsa — ayrıca danışarıq. Amma açığı, bu, demək olar ki, baş vermir 😊\n'
   + 'Və bizdən Sizə kiçik hədiyyə 🎁 toydan bir neçə şəkil göndərsəniz və Instagram səhifəmizdə paylaşmağa icazə versəniz, paltarı qaytaranda ' + cb + ' ₼ cashback qazanacaqsınız. Üzünüz görünməyə bilər!'
   + SEP
   + 'Вам так идёт это платье 😍 Оставила его для Вас на ' + dRU(b.dateOut) + '!\n'
   + 'Пара моментов, чтобы всё прошло спокойно 🤍\n'
   + '1. Платье закрепляю после задатка ' + dep + ' ₼ и фото удостоверения — можно прислать прямо сюда, в WhatsApp. После этого дата Ваша, никому другому не отдам 🔒\n'
   + '2. Прокат — на два вечера (сегодня взяли, завтра надели, послезавтра вернули 🙂)\n'
   + '3. Возврат — ' + dRU(b.dateBack) + ' до 18:00.\n'
   + '4. Стирка и глажка — с меня, об этом даже не думайте ✨\n'
   + '5. Если вдруг серьёзное повреждение или задержка — обсудим отдельно. Но, честно, такое почти не случается 😊\n'
   + 'И маленький подарок от нас 🎁 пришлёте пару фото со свадьбы и разрешите опубликовать их в нашем Instagram — получите ' + cb + ' ₼ кэшбэк при возврате платья. Лицо можно не показывать!';
}
/* Открываем WhatsApp по её собственной ссылке: iOS переключается в приложение,
   наше окно остаётся как было. Запасного перехода на сайт нет намеренно —
   он мог бы увести само приложение на wa.me, откуда пришлось бы возвращаться. */
function waUrl(phone, text){
  const wa = waNum(phone);
  if(!wa) return '';
  return 'whatsapp://send?phone=' + wa + (text ? '&text=' + encodeURIComponent(text) : '');
}
function waSend(phone, text){
  const u = waUrl(phone, text);
  if(!u) return toast('У клиентки нет телефона');
  save();                                     /* пишем на диск до ухода из приложения */
  window.location.href = u;
  setTimeout(() => { if(!document.hidden) toast('WhatsApp не открылся', 3200); }, 1500);
}
/* предложить отправить — после записи примерки и после оформления заказа */
function offerSend(title, note, phone, text, btn){
  window._sendText = text; window._sendPhone = phone;
  openSheet(`
    <h3>${esc(title)}</h3>
    <div class="tiny" style="margin:6px 0 14px">${esc(note)}</div>
    <div class="card tight" style="white-space:pre-wrap;font-size:13.5px;line-height:1.5;max-height:260px;overflow:auto">${esc(text)}</div>
    <button class="btn" data-on-click="closeSheet();waSend(window._sendPhone, window._sendText)">${esc(btn)}</button>
    <div style="height:9px"></div>
    <button class="btn ghost" data-on-click="closeSheet()">Не сейчас</button>`);
}

function remindFit(id){
  const f = fitById(id); if(!f) return;
  if(!waNum(cPhone(f))) return toast('У клиентки нет телефона');
  f.remindedAt = TODAY;                       /* метка гаснет — видно, кому уже написали */
  save(); renderAll();
  waSend(cPhone(f), reminderText(f));
}
/* срочность: сегодня краснее всего, завтра оранжевый, дальше без цвета.
   После отправки цвет гаснет — видно, кому уже написали. */
function remindClass(f){
  if(f.status !== 'planned' || f.remindedAt === TODAY) return '';
  if(f.date === TODAY) return ' rem-t';
  if(f.date === addDays(TODAY,1)) return ' rem-m';
  return '';
}

/* полный список примерок — отдельным окном, без пятой вкладки */
/* Список предстоящих примерок. Прошедшие сюда не попадают — они уже
   разобраны по статусам и видны в карточке клиентки. */
function fittingsList(){
  const up = fitsUpcoming();
  openSheet(`<h3>Примерки</h3><div style="height:14px"></div>
    ${up.length
      ? `<div class="sect" style="margin-top:0"><h2>Предстоящие · <b>${up.length}</b></h2></div>
         <div class="card" style="padding:2px 14px">${up.map(f => fitRow(f, true)).join('')}</div>`
      : `<div class="empty"><div class="t">Примерок нет</div>
         <div class="s">Запишите клиентку — увидите её здесь и на первом экране.</div></div>`}
    <div style="height:9px"></div><button class="btn ghost" data-on-click="closeSheet()">Закрыть</button>`);
}

/* ---------------- ЗАКАЗЫ ---------------- */
const clearQ = id => { const e = $('#'+id); if(e){ e.value=''; e.dispatchEvent(new Event('input')); } };
const qv = id => { const e = $('#'+id); return e ? e.value.trim().toLowerCase() : ''; };

function bookMatches(b, q){
  if(!q) return true;
  const d = dressById(b.dressId);
  return [b.clientName, b.clientPhone, b.clientInsta, b.notes, d && d.name, d && d.code]
    .some(v => String(v||'').toLowerCase().includes(q));
}

function renderBookings(){
  const at = attention();
  const counts = {
    out:      S.bookings.filter(b => b.status === 'out').length,
    reserved: holdB().filter(b => b.status === 'reserved').length,
    thinking: S.fittings.filter(f => f.status === 'thinking' && !bookOf(f)).length + unconfirmed().length,
    fit:      fitsUpcoming().length,
    all:      S.bookings.length
  };
  $('#bookFilters').innerHTML = Object.keys(TABS).map(f =>
    `<button class="fbtn ${bookFilter===f?'on':''}" data-on-click="bookFilter=a0;renderBookings();toTop()" data-a0="${esc(f)}">${TABS[f]}${counts[f]?' · '+counts[f]:''}</button>`).join('');

  const q = qv('qBook');
  const owing = S.bookings.filter(b => b.status !== 'cancelled').reduce((s,x) => s + balance(x), 0);
  $('#bookSub').textContent = nOrders(counts.all) + (owing ? ' · долг ' + azn(owing) + ' ₼' : '');

  /* --- вкладка «Примерки»: всё, что назначено впереди --- */
  if(bookFilter === 'fit'){
    const up = fitsUpcoming().filter(f => !q ||
      [cName(f), cPhone(f), f.note].some(v => String(v||'').toLowerCase().includes(q)));
    $('#bookBody').innerHTML = up.length
      ? '<div class="card" style="padding:2px 14px">' + up.map(f => fitRow(f, true)).join('') + '</div>'
      : `<div class="empty"><div class="t">Примерок не назначено</div>
         <div class="s">Запишите клиентку — с примерки начинается каждый заказ.</div></div>
         <button class="btn" data-on-click="fittingForm()">Записать на примерку</button>`;
    return;
  }

  /* --- вкладка «Думают»: клиентки после примерки, решение ещё не принято --- */
  if(bookFilter === 'thinking'){
    /* Здесь всё, что ещё не стало заказом: и паузы после примерки,
       и брони без задатка — платье они не держат. */
    const th = S.fittings.filter(f => f.status === 'thinking' && !bookOf(f) &&
      (!q || [cName(f), cPhone(f), f.note].some(v => String(v||'').toLowerCase().includes(q))))
      .map(f => ({ kind:'fit', at:f.date, o:f }));
    const nb = unconfirmed().filter(b => bookMatches(b, q))
      .map(b => ({ kind:'book', at:b.dateOut, o:b }));
    const all = th.concat(nb).sort((a,b) => b.at.localeCompare(a.at));

    $('#bookBody').innerHTML = all.length
      ? '<div class="card" style="padding:2px 14px">' + all.map(x => {
          if(x.kind === 'fit'){
            const f = x.o, d = (f.dressIds||[]).map(y => dressById(y)).filter(Boolean)[0];
            return `<div class="row" data-on-click="fittingSheet(a0)" data-a0="${esc(f.id)}">${thumb(d)}
              <div class="grow"><div class="nm">${esc(cName(f))}${f.note ? ' ' + NOTE_ICON : ''}</div>
              <div class="code">${esc(d ? d.name : 'платье не выбрано')}</div>
              <div class="chips"><span class="chip c-unpaid">Думает</span></div>
              <div class="tiny" style="margin-top:5px">примерка ${fmtDate(f.date)}${
                diffDays(f.date, TODAY) > 0 ? ' · ' + nDays(diffDays(f.date, TODAY)) + ' назад' : ''}${
                (() => { const left = 7 - diffDays(f.date, TODAY);
                  return left <= 3 ? ` · <span style="color:var(--alert)">${
                    left <= 0 ? 'удалится сегодня' : 'удалится через ' + nDays(left)}</span>` : ''; })()}</div></div>
              <span class="tiny" style="color:var(--brass);flex:none">напомнить ▸</span></div>`;
          }
          const b = x.o, d = dressById(b.dressId), left = diffDays(TODAY, b.dateOut);
          return `<div class="row" data-on-click="bookingSheet(a0)" data-a0="${esc(b.id)}">${thumb(d)}
            <div class="grow"><div class="nm">${esc(cName(b))}${b.notes ? ' ' + NOTE_ICON : ''}</div>
            <div class="code">${esc(d ? d.name : '—')}</div>
            <div class="chips"><span class="chip c-nodep">Не подтверждён</span></div>
            <div class="tiny" style="margin-top:5px">${fmtDate(b.dateOut)} → ${fmtDate(b.dateBack)}${
              left < 0 ? ' · <span style="color:var(--alert)">срок прошёл</span>'
                       : left === 0 ? ' · <span style="color:var(--alert)">сегодня</span>'
                       : ' · через ' + nDays(left)}</div>
            <div class="tiny" style="margin-top:4px;color:var(--alert)">платье не занято</div></div>
            <div class="amt">${azn(b.price)}</div></div>`;
        }).join('') + '</div>'
      : `<div class="empty"><div class="t">Никто не думает</div>
         <div class="s">Сюда попадают клиентки после примерки и брони без задатка — платье они не занимают.</div></div>`;
    return;
  }

  /* --- вкладка «Бронь» группируется по платьям --- */
  if(bookFilter === 'reserved'){
    const res = holdB().filter(b => b.status === 'reserved' && bookMatches(b, q));
    if(!res.length){
      $('#bookBody').innerHTML = `<div class="empty"><div class="t">Броней нет</div>
        <div class="s">Будущие заказы появятся здесь.</div></div>`;
      return;
    }
    const byDress = new Map();
    res.forEach(b => { const k = b.dressId; if(!byDress.has(k)) byDress.set(k, []); byDress.get(k).push(b); });
    let h = '';
    byDress.forEach((arr, id) => {
      const d = dressById(id);
      arr.sort((x,y) => x.dateOut.localeCompare(y.dateOut));
      /* Шапка ведёт в заказ, а не в гардероб. Если броней несколько,
         шапка — просто название группы: заказ открывается со своей строки. */
      const one = arr.length === 1 ? arr[0].id : null;
      h += `<div class="card" style="padding:12px 14px">
        <div style="display:flex;gap:11px;align-items:center;margin-bottom:8px"
             ${one ? `data-on-click="bookingSheet(a0)" data-a0="${esc(one)}"` : 'style="cursor:default"'}>
          ${thumb(d)}<div class="grow"><div class="nm">${esc(d?d.name:'—')}</div>
          <div class="code">${esc(d&&d.code?d.code:'')}${d&&d.code?' · ':''}${arr.length} ${plural(arr.length,'бронь','брони','броней')}</div></div></div>` +
        /* тот же язык чипов, что и в остальных списках: «задаток есть» здесь
           был бы всегда истиной — во вкладке «Бронь» неподтверждённых нет */
        arr.map(b => `<div class="per" data-on-click="bookingSheet(a0)" data-a0="${esc(b.id)}">
          <span><b>${fmtDate(b.dateOut)} → ${fmtDate(b.dateBack)}</b><br>
          <span class="tiny">${esc(cName(b))}${b.notes ? ' ' + NOTE_ICON : ''}</span>
          ${statusChips(b)}</span>
          <span class="amt" style="font-size:17px">${azn(b.price)}</span></div>`).join('') + '</div>';
    });
    $('#bookBody').innerHTML = h;
    return;
  }

  /* --- обычные списки --- */
  let list = S.bookings.filter(b => bookMatches(b, q));
  if(bookFilter === 'out')    list = list.filter(b => b.status === 'out');
  /* отменённые остаются в истории — по ним видно, кто часто передумывает */
  list.sort((a,b) => bookFilter === 'all' ? b.dateOut.localeCompare(a.dateOut) : a.dateOut.localeCompare(b.dateOut));

  if(!list.length){
    $('#bookBody').innerHTML = `<div class="empty"><div class="t">${q ? 'Ничего не найдено' : 'Пусто'}</div>
      <div class="s">${q ? 'Попробуйте другое имя или номер.' : 'Здесь появятся заказы.'}</div></div>` +
      (!q && S.dresses.length ? `<button class="btn" data-on-click="fittingForm()">Записать на примерку</button>` : '');
    return;
  }
  $('#bookBody').innerHTML = '<div class="card" style="padding:2px 14px">' + list.map(b => {
    const dr = dressById(b.dressId);
    const left = balance(b);
    /* у броней справа сразу всё про деньги — отдельная вкладка «не оплачены» больше не нужна */
    return `<div class="row" data-on-click="bookingSheet(a0)" data-a0="${esc(b.id)}">${thumb(dr)}
      <div class="grow">
        <div class="nm">${esc(cName(b))}${b.notes ? ' ' + NOTE_ICON : ''}</div>
        <div class="code">${esc(dr ? dr.name : '—')}</div>
        ${statusChips(b)}
        <div class="tiny" style="margin-top:5px">${fmtDate(b.dateOut)} → ${fmtDate(b.dateBack)}</div>
        </div>
      <div class="amt">${azn(b.price)}</div></div>`;
  }).join('') + '</div>';
}

/* ---------------- КЛИЕНТЫ ---------------- */
/* Сортировка и отбор — два разных переключателя. Чтобы не путать,
   у сортировки активная пилюля обведённая, у отбора — залитая. */
const CSORT = { last:'Последние', sum:'По обороту', n:'По заказам' };
const CSEG  = { repeat:'Повторные', cold:'Давно не были',
                came:'Была, не заказала', noshow:'Не пришла', all:'Все' };
let cliSort = 'last', cliSeg = 'all';

function renderClients(){
  const q = qv('qCli');
  let rows = S.clients.map(c => ({ c, s: clientStats(c.id) }))
    .filter(x => x.s.n || x.s.cx || x.s.fits);          /* пустые записи не показываем */
  const total = rows.length;
  const seg = {
    all:    x => true,
    repeat: x => x.s.n > 1,
    cold:   x => x.s.n > 0 && x.s.last && diffDays(x.s.last, TODAY) > 90,
    came:   x => x.s.cameNoOrder,
    noshow: x => x.s.noshow
  };
  const counts = {}; Object.keys(CSEG).forEach(k => counts[k] = rows.filter(seg[k]).length);
  rows = rows.filter(seg[cliSeg]);
  if(q) rows = rows.filter(x => [x.c.name, x.c.phone, x.c.insta, x.c.note]
    .some(v => String(v||'').toLowerCase().includes(q)));
  rows.sort(cliSort === 'sum' ? (a,b) => b.s.sum - a.s.sum || b.s.n - a.s.n
          : cliSort === 'n'   ? (a,b) => b.s.n - a.s.n || b.s.sum - a.s.sum
                              : (a,b) => (b.s.last || '').localeCompare(a.s.last || ''));

  /* Подпись описывает то, что видно на экране: и счёт, и деньги считаем
     по отфильтрованному списку, иначе «19 клиенток · 940 ₼» вводит в заблуждение. */
  $('#cliSub').textContent = rows.length + ' ' + plural(rows.length,'клиентка','клиентки','клиенток')
    + ' · ' + azn(rows.reduce((s,x) => s + x.s.sum, 0)) + ' ₼'
    + (rows.length < total ? ' · из ' + total : '');
  $('#cliSortBtn').textContent = CSORT[cliSort] + ' ▾';
  $('#cliFilters').innerHTML =
    Object.keys(CSEG).map(k => counts[k] || k === 'all'
      ? `<button class="fbtn ${cliSeg===k?'on':''}" data-on-click="cliSeg=a0;renderClients();toTop()" data-a0="${esc(k)}">${CSEG[k]}${counts[k]?' · '+counts[k]:''}</button>`
      : '').join('');

  if(!rows.length){
    $('#cliBody').innerHTML = `<div class="empty"><div class="t">${q||cliSeg!=='all'?'Никого не нашлось':'Клиенток пока нет'}</div>
      <div class="s">${q||cliSeg!=='all'?'Попробуйте другой отбор.':'Они появятся сами, когда вы запишете заказ или примерку.'}</div></div>`;
    return;
  }
  $('#cliBody').innerHTML = '<div class="card" style="padding:2px 14px">' + rows.map(({c,s}) => {
    const wa = waNum(c.phone), ins = String(c.insta||'').replace(/^@/,'');
    const tail = s.last ? 'последний ' + fmtDate(s.last)
      : s.fs.length ? 'примерка ' + fmtDate(s.fs.map(f => f.date).sort().pop()) : '';
    return `<div class="row" data-on-click="clientSheet(a0)" data-a0="${esc(c.id)}">
      <div class="grow">
        <div class="nm">${esc(c.name || '—')}${c.note ? ' ' + NOTE_ICON : ''}</div>
        <div class="tiny" style="margin-top:3px">${
          s.n ? nOrders(s.n) + ' · ' + azn(s.sum) + ' ₼' : 'заказов нет'}${
          s.fits ? ' · ' + s.fits + ' ' + plural(s.fits,'примерка','примерки','примерок') : ''}${
          s.cx ? ' · ' + s.cx + ' ' + plural(s.cx,'отмена','отмены','отмен') : ''}</div>
        <div class="chips">${
          s.debt > 0 ? `<span class="chip c-nodep">Долг ${azn(s.debt)} ₼</span>` : ''}${
          s.n > 1 ? '<span class="chip c-available">Повторная</span>' : ''}${
          s.thinking ? '<span class="chip c-unpaid">Думает</span>'
          : s.cameNoOrder ? '<span class="chip c-reserved">Была, не заказала</span>'
          : s.waiting ? '<span class="chip c-available">Записана на примерку</span>'
          : s.noshow ? '<span class="chip c-rented">Не пришла</span>' : ''}</div>
        ${tail ? `<div class="tiny" style="margin-top:5px">${tail}</div>` : ''}
      </div>
      ${wa ? `<button class="fbtn" data-on-click="event.stopPropagation();waOpen(a0)" data-a0="${esc(wa)}">WhatsApp</button>`
           : ins ? `<button class="fbtn" data-on-click="event.stopPropagation();igOpen(a0)" data-a0="${esc(ins)}">Instagram</button>` : ''}
    </div>`;
  }).join('') + '</div>';
}
/* прямой переход в приложение вместо пустой вкладки браузера */
function waOpen(num){
  save();
  window.location.href = 'whatsapp://send?phone=' + num;
  setTimeout(() => { if(!document.hidden) toast('WhatsApp не открылся', 3200); }, 1500);
}
function igOpen(ins){
  save();
  window.location.href = 'https://instagram.com/' + encodeURIComponent(ins);
}

/* Из аналитики — сразу в карточку клиентки на её экране: так виден и контекст,
   и можно продолжить работу со списком. */
function openClient(id){
  const c = clientById(id);
  if(!c) return toast('Клиентка не найдена');
  go('cli');
  setTimeout(() => clientSheet(id), 120);
}
/* Сортировка — не фильтр, поэтому живёт отдельной кнопкой в шапке:
   в ряду пилюль подсвечивалось бы сразу два, и это читалось как ошибка. */
function sortSheet(){
  openSheet(`<h3>Как показывать</h3><div style="height:14px"></div>` +
    Object.keys(CSORT).map(k =>
      `<button class="btn ${cliSort===k?'':'ghost'}" data-on-click="cliSort=a0;closeSheet();renderClients();toTop()" data-a0="${esc(k)}">${
        CSORT[k]}</button><div style="height:9px"></div>`).join('') +
    `<button class="btn ghost" data-on-click="closeSheet()">Отмена</button>`);
}
function clientSheet(id){
  const c = clientById(id); if(!c) return;
  const s = clientStats(id);
  const wa = waNum(c.phone), ins = String(c.insta||'').replace(/^@/,'');
  openSheet(`
    <h3>${esc(c.name || 'Без имени')}</h3>
    <div class="tiny" style="margin:6px 0 14px">${esc(c.phone || 'телефон не указан')}${ins?' · @'+esc(ins):''}</div>
    <div class="contact">
      ${c.phone?`<a href="tel:${esc(c.phone)}"><svg viewBox="0 0 24 24" fill="none" stroke="#3E7A50" stroke-width="1.8" stroke-linecap="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .3 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.2a2 2 0 0 1 2.1-.5c.9.4 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg><span>Звонок</span></a>`:''}
      ${wa?`<a href="https://wa.me/${wa}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" fill="#25D366"><path d="M12 2a10 10 0 0 0-8.6 15L2 22l5.2-1.4A10 10 0 1 0 12 2zm5.8 14.2c-.2.7-1.4 1.3-2 1.4-.5.1-1.2.1-1.9-.1-.4-.1-1-.3-1.8-.6-3.1-1.3-5.1-4.4-5.3-4.6-.1-.2-1.2-1.6-1.2-3 0-1.4.7-2.1 1-2.4.2-.3.6-.4.8-.4h.6c.2 0 .4 0 .7.5l.9 2.1c.1.2.1.4 0 .6l-.4.5-.3.4c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.1 1 2.1 1.3 2.4 1.4.3.1.5.1.6-.1l.9-1c.2-.2.4-.2.6-.1l2 1c.3.1.5.2.5.3.1.2.1.7-.1 1.4z"/></svg><span>WhatsApp</span></a>`:''}
      ${ins?`<a href="https://instagram.com/${encodeURIComponent(ins)}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" fill="none" stroke="#A85A55" stroke-width="1.7"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="#A85A55" stroke="none"/></svg><span>@${esc(ins.slice(0,8))}</span></a>`:''}
    </div>
    <div class="card">
      <div class="kv"><span>Заказов</span><span class="v">${s.n}</span></div>
      <div class="kv"><span>Всего потратила</span><span class="v">${azn(s.sum)} ₼</span></div>
      ${s.debt>0?`<div class="kv"><span>Долг</span><span class="v" style="color:var(--alert)">${azn(s.debt)} ₼</span></div>`:''}
      ${s.cx?`<div class="kv"><span>Отмен</span><span class="v">${s.cx}</span></div>`:''}
      ${s.fits?`<div class="kv"><span>Примерок</span><span class="v">${s.fits}</span></div>`:''}
      ${s.first?`<div class="kv"><span>Первый заказ</span><span class="v" style="font-size:15px">${fmtLong(s.first)}</span></div>`:''}
      ${s.last?`<div class="kv"><span>Последний</span><span class="v" style="font-size:15px">${fmtLong(s.last)}${
        diffDays(s.last,TODAY)>90?` <span class="tiny" style="color:var(--alert)">${nDays(diffDays(s.last,TODAY))} назад</span>`:''}</span></div>`:''}
    </div>
    ${c.note?`<div class="card tight"><div class="lbl">Заметка</div><div style="margin-top:5px;font-size:14.5px">${esc(c.note)}</div></div>`:''}
    ${s.bs.length?`<div class="sect"><h2>Заказы · <b>${s.bs.length}</b></h2></div>
      <div class="card" style="padding:2px 14px">` + s.bs.slice().sort((a,b)=>b.dateOut.localeCompare(a.dateOut)).map(b => {
        const d = dressById(b.dressId);
        return `<div class="row" data-on-click="jumpBooking(a0)" data-a0="${esc(b.id)}">${thumb(d)}
          <div class="grow"><div class="nm" style="font-size:14.5px">${esc(d?d.name:'—')}${
            b.notes ? ' ' + NOTE_ICON : ''}</div>
          <div class="tiny">${fmtDate(b.dateOut)} → ${fmtDate(b.dateBack)}</div>
          <div class="chips">${chip(lifeKey(b))}</div></div>
          <div class="amt">${azn(b.price)}</div></div>`; }).join('') + '</div>' : ''}
    ${s.fs.length?`<div class="sect"><h2>Примерки · <b>${s.fs.length}</b></h2></div>
      <div class="card" style="padding:2px 14px">` + s.fs.slice().sort((a,b)=>b.date.localeCompare(a.date)).map(f =>
        `<div class="row" data-on-click="jumpFitting(a0)" data-a0="${esc(f.id)}">
          <div class="grow"><div class="nm" style="font-size:14.5px">${fmtLong(f.date)}${
            f.time?' · '+esc(f.time):''}${f.note ? ' ' + NOTE_ICON : ''}</div>
          <div class="chips"><span class="chip c-${f.status==='came'?'available':f.status==='noshow'?'rented':f.status==='thinking'?'unpaid':'reserved'}">${FIT[f.status]}</span></div></div></div>`).join('') + '</div>' : ''}
    <div style="height:10px"></div>
    <div class="btnrow">
      <button class="btn ghost" data-on-click="closeSheet();setTimeout(()=>clientForm(a0),260)" data-a0="${esc(id)}">Изменить</button>
      <button class="btn danger" data-on-click="delClient(a0)" data-a0="${esc(id)}">Удалить</button></div>`);
}
function jumpFitting(id){ closeSheet(); setTimeout(() => fittingSheet(id), 260); }

function clientForm(id){
  const c = id ? clientById(id) : null;
  openSheet(`
    <h3>${c ? 'Изменить клиентку' : 'Новая клиентка'}</h3>
    ${c?`<div class="note">Имя и контакты обновятся во всех её заказах и примерках.</div>`:'<div style="height:14px"></div>'}
    <div class="field"><label>Имя и фамилия <i>*</i></label><input id="c_name" value="${esc(c?c.name:'')}" placeholder="Айсель Мамедова" autocomplete="name"></div>
    <div class="field"><label>Телефон</label><input id="c_phone" type="tel" inputmode="tel" value="${esc(c?c.phone:'')}" placeholder="+994 50 123 45 67"></div>
    <div class="field"><label>Instagram</label><input id="c_insta" value="${esc(c?c.insta:'')}" placeholder="@nickname" autocapitalize="off" autocorrect="off"></div>
    <div class="field"><label>Заметка</label><textarea id="c_note" placeholder="Размер S, любит закрытые платья">${esc(c?c.note:'')}</textarea></div>
    <button class="btn" data-on-click="saveClient(a0||null)" data-a0="${esc(id||'')}">Сохранить</button>
    <div style="height:9px"></div><button class="btn ghost" data-on-click="closeSheet()">Отмена</button>`);
}
function saveClient(id){
  const name = val('c_name'); mark('c_name', !name);
  if(!name) return toast('Укажите имя');
  const c = id ? clientById(id) : { id: uid(), since: TODAY };
  if(!c) return;
  c.name = name; c.phone = val('c_phone'); c.insta = val('c_insta').replace(/^@/,''); c.note = val('c_note');
  if(!id) S.clients.push(c);
  syncClient(c);                                   /* переписываем копии в заказах */
  save(); closeSheet(); renderAll(); toast('Сохранено'); haptic();
}
function delClient(id){
  const st = clientStats(id);
  /* Заказы держат клиентку: список собирается из них, удалённая тут же вернулась бы. */
  if(st.n || st.cx)
    return toast('Сначала удалите ' + nOrders(st.n + st.cx), 3400);
  if(!confirm(st.fits
    ? 'Удалить клиентку и ' + st.fits + ' ' + plural(st.fits,'примерку','примерки','примерок') + '?'
    : 'Удалить клиентку?')) return;
  S.fittings = S.fittings.filter(f => f.clientId !== id);
  S.clients = S.clients.filter(c => c.id !== id);
  save(); closeSheet(); renderAll(); toast('Удалено');
}

/* ---------------- ГАРДЕРОБ ---------------- */
function renderWardrobe(){
  /* короткие подписи, чтобы шесть вкладок уместились в две строки */
  const WF = { all:'Все', available:'Свободно', reserved:'Бронь', rented:'В аренде', inactive:'Снято' };
  const wc = {}; ['available','reserved','rented','inactive'].forEach(k => wc[k] = 0);
  S.dresses.forEach(d => { const st = liveStatus(d); if(wc[st] !== undefined) wc[st]++; });
  wc.all = S.dresses.length - wc.inactive;
  $('#wardFilters').innerHTML =
    `<button class="fbtn ${wardDate?'on':''}" data-on-click="wardDateForm()">📆 ${wardDate ? fmtDate(wardDate.o) + (wardDate.bk !== wardDate.o ? '–' + fmtDate(wardDate.bk) : '') : 'На дату'}</button>` +
    (wardDate ? `<button class="fbtn" data-on-click="wardDate=null;renderWardrobe()">✕</button>` : '') +
    Object.keys(WF).map(f =>
    (f === 'inactive' && !wc.inactive) ? '' :
    `<button class="fbtn ${wardFilter===f?'on':''}" data-on-click="wardFilter=a0;renderWardrobe();toTop()" data-a0="${esc(f)}">${
      WF[f]}${wc[f]?' · '+wc[f]:''}</button>`).join('');

  const q = qv('qWard');
  const live = S.dresses.map(d => ({ d, st: liveStatus(d) }))
    .filter(x => !q || [x.d.name, x.d.code, x.d.color, x.d.size].some(v => String(v||'').toLowerCase().includes(q)));
  /* снятые с проката не мешаются в общем списке — у них своя вкладка */
  const shown = wardDate
    ? live.filter(x => x.st !== 'inactive' && !findClash(x.d.id, wardDate.o, wardDate.bk))
    : live.filter(x => wardFilter === 'all' ? x.st !== 'inactive' : x.st === wardFilter);
  const act = wc.all, free = wc.available;
  $('#wardSub').textContent = wardDate
    ? `Свободны на ${fmtDate(wardDate.o)}${wardDate.bk !== wardDate.o ? '–' + fmtDate(wardDate.bk) : ''}: ${shown.length} из ${act}`
    : `${act} ${plural(act,'платье','платья','платьев')} · ${free} свободно` + (wc.inactive ? ` · ${wc.inactive} снято` : '');

  if(!S.dresses.length){
    $('#wardBody').innerHTML = `<div class="empty"><div class="t">Гардероб пуст</div>
      <div class="s">Добавьте первое платье — фото, цена, размер.</div></div>
      <button class="btn" data-on-click="dressForm()">Добавить платье</button>`;
    return;
  }
  if(!shown.length){
    $('#wardBody').innerHTML = `<div class="empty"><div class="t">Ничего не найдено</div>
      <div class="s">Попробуйте другое название или код.</div></div>`;
    return;
  }
  $('#wardBody').innerHTML = '<div class="grid">' + shown.map(({d,st}) => {
    const bs = S.bookings.filter(b => b.dressId === d.id && b.status !== 'cancelled');
    const mine = bs.reduce((s,b) => s + myCut(b), 0);
    const res = dressReservations(d.id).filter(b => b.status === 'reserved');
    return `<button class="dcard ${st==='inactive'?'off':''}" data-on-click="dressSheet(a0)" data-a0="${esc(d.id)}">
      ${photoOf(d) ? `<img class="ph" src="${photoOf(d)}" alt="">`
                : `<div class="noph">${esc((d.name||'?').slice(0,2).toUpperCase())}</div>`}
      <div class="meta"><div class="nm">${esc(d.name)}</div>
        <div class="code" style="margin:2px 0 7px">${esc(d.code||'')}${d.size?' · '+esc(d.size):''}</div>
        ${chip(st)}
        <div class="tiny" style="margin-top:8px">${nTimes(bs.length)} · ${azn(mine)} ₼</div>
        ${res.length ? `<div class="tiny" style="color:var(--brass);margin-top:3px">${res.length} ${plural(res.length,'бронь','брони','броней')}</div>` : ''}
      </div></button>`;
  }).join('') + '</div>';
}

function wardDateForm(){
  const o = wardDate ? wardDate.o : TODAY, bk = wardDate ? wardDate.bk : addDays(TODAY, 2);
  openSheet(`<h3>Какие платья свободны?</h3><div style="height:12px"></div>
    <div class="two">
      <div class="field"><label>С</label><input id="wd_o" type="date" value="${o}"></div>
      <div class="field"><label>По</label><input id="wd_b" type="date" value="${bk}"></div></div>
    <button class="btn" data-on-click="applyWardDate()">Показать</button><div style="height:9px"></div>
    <button class="btn ghost" data-on-click="closeSheet()">Отмена</button>`);
}
function applyWardDate(){
  const o = val('wd_o'), bk = val('wd_b') || val('wd_o');
  if(!o) return toast('Укажите дату');
  if(bk < o) return toast('Вторая дата раньше первой');
  wardDate = { o, bk }; wardFilter = 'all'; closeSheet(); renderWardrobe(); toTop();
}

/* ---------------- АНАЛИТИКА ---------------- */
const PERIODS = { m:'Месяц', '3m':'3 месяца', '12m':'Год', all:'Всё время' };
function bucketWord(r){
  const n = buckets(r).length;
  if(!n) return '';
  const d = diffDays(buckets(r)[0].from, buckets(r)[0].to) + 1;
  return d === 1 ? 'по дням' : d <= 7 ? 'по неделям' : 'по месяцам';
}

function renderMoney(){
  $('#periodPick').innerHTML = Object.keys(PERIODS).map(p =>
    `<button class="fbtn ${period===p?'on':''}" data-on-click="period=a0;renderMoney();toTop()" data-a0="${esc(p)}">${PERIODS[p]}</button>`).join('')
    + `<button class="fbtn ${period==='custom'?'on':''}" data-on-click="rangeForm()">${
        period==='custom' ? fmtDate(customR[0]) + ' — ' + fmtDate(customR[1]) : 'Свой период'}</button>`;

  const r = rangeFor(period), st = stats(r);
  $('#moneySub').textContent = period === 'm' ? monthLbl(ym(TODAY))
    : period === 'custom' ? fmtLong(customR[0]) + ' — ' + fmtLong(customR[1])
    : PERIODS[period];

  let h = '';

  /* --- P&L: одна простая таблица сверху вниз --- */
  h += `<div class="card">
    <div class="pl"><span>Оборот</span><b>${azn(st.turnover)} ₼</b></div>
    <div class="tiny" style="margin:-2px 0 12px">получено по ${st.nRest} ${plural(st.nRest,'заказу','заказам','заказам')}${
      st.nDep ? ' · получено ' + st.nDep + ' ' + plural(st.nDep,'задаток','задатка','задатков') : ''}</div>
    <div class="pl"><span>Владелицам платьев</span><b class="${st.payouts?'neg':''}">${st.payouts?'−':''}${azn(st.payouts)} ₼</b></div>
    <div style="height:12px"></div>
    <div class="pl"><span>Расходы</span><b class="${st.exp?'neg':''}">${st.exp?'−':''}${azn(st.exp)} ₼</b></div>
    <div class="plsub" data-on-click="expHistory('ads')"><span>Реклама</span><span class="${st.expAds?'':'zero'}">${st.expAds?'−':''}${azn(st.expAds)}</span></div>
    <div class="plsub" data-on-click="expHistory('mat')"><span>Пошив и материалы</span><span class="${st.expMat?'':'zero'}">${st.expMat?'−':''}${azn(st.expMat)}</span></div>
    <div class="plsub" data-on-click="expHistory('other')"><span>Другое</span><span class="${st.expOther?'':'zero'}">${st.expOther?'−':''}${azn(st.expOther)}</span></div>
    <div class="plline"></div>
    <div class="pl"><span>${st.net>=0?'Чистая прибыль':'Чистый убыток'}</span>
      <b class="${st.net>=0?'pos':'neg'}">${st.net<0?'−':''}${azn(Math.abs(st.net))} ₼</b></div>
  </div>`;







  /* --- история денег --- */
  const pays = paymentsSorted().filter(p => inRange(p.date, r));
  h += `<div class="sect"><h2>История платежей${pays.length?' · <b>'+pays.length+'</b>':''}</h2>${listBtn('pay', pays.length)}</div>`;
  if(pays.length){
    h += `
      <div class="card" style="padding:2px 14px">` + (openList.pay ? pays : pays.slice(0,3)).map(p => {
        const d = p.dressId ? dressById(p.dressId) : null;
        const gone = !S.bookings.some(b => b.id === p.bookingId);
        const neg = p.amount < 0;
        return `<div class="row" data-on-click="openPayment(a0)" data-a0="${esc(p.id)}">
          ${thumb(d)}
          <div class="grow">
            <div class="nm" style="font-size:14.5px">${esc(p.clientName || '—')}</div>
            <div class="code">${esc(p.dressName || (d?d.name:'') || '—')}</div>
            <div class="tiny" style="margin-top:4px">${fmtLong(p.date)} · ${PKIND[p.kind]||''}${
              p.approx ? ' · дата примерная' : ''}</div>
          </div>
          <div class="amt" style="color:${neg?'var(--alert)':'var(--sage)'}">${neg?'−':'+'}${azn(Math.abs(p.amount))}</div>
        </div>`;
      }).join('') + '</div>';
  } else h += `<div class="card tight"><div class="tiny">За этот период денег не приходило.</div></div>`;

  /* --- платья --- */
  const dr = dressRank(r);
  h += `<div class="sect"><h2>Статистика по платьям</h2>${listBtn('dress', dr.length)}</div>`;
  if(dr.length){
    h += `<div class="card" style="padding:2px 14px">` +
      (openList.dress ? dr : dr.slice(0,3)).map(x => `<div class="row" data-on-click="dressSheet(a0)" data-a0="${esc(x.d.id)}" ${x.d.active===false?'style="opacity:.6"':''}>${thumb(x.d)}
        <div class="grow">
          <div class="nm" style="font-size:14.5px">${esc(x.d.name)}${x.d.active===false?' <span class="tiny">· снято</span>':''}</div>
          <div class="tiny">${x.n ? nTimes(x.n) : 'ни разу не сдавалось'}</div>
        </div>
        <div class="amt">${azn(x.mine)}</div></div>`).join('') + '</div>';
  } else h += `<div class="card tight"><div class="tiny">В гардеробе пока нет платьев.</div></div>`;

  /* --- клиенты --- */
  const cl = clientRank(r);
  const rep = cl.filter(c => c.n > 1).length;
  h += `<div class="sect"><h2>Клиенты${cl.length?' · <b>'+cl.length+'</b>'+(rep?', повторных '+rep:''):''}</h2>${listBtn('cli', cl.length)}</div>`;
  if(cl.length){
    h += `<div class="card" style="padding:2px 14px">` +
      (openList.cli ? cl : cl.slice(0,3)).map(c => `<div class="row" ${
        c.id ? `data-on-click="openClient(a0)" data-a0="${esc(c.id)}"` : ''}>
        <div class="grow"><div class="nm" style="font-size:14.5px">${esc(c.name || '—')}</div>
        <div class="tiny">${nOrders(c.n)}${c.cx ? ' · ' + c.cx + ' ' + plural(c.cx,'отмена','отмены','отмен') : ''}${c.insta ? ' · @' + esc(String(c.insta).replace(/^@/,'')) : ''} · последний ${fmtDate(c.last)}</div></div>
        <div class="amt">${azn(c.sum)}</div></div>`).join('') + '</div>';
  } else h += `<div class="card tight"><div class="tiny">За этот период заказов не было.</div></div>`;


  /* --- расходы --- */
  const ex = S.expenses.filter(e => expIn(e, r) > 0).sort((a,b) => b.date.localeCompare(a.date));
  h += `<div class="sect"><h2>Расходы${ex.length?' · <b>'+ex.length+'</b>':''}</h2>${
    listBtn('exp', ex.length)}<button class="act" data-on-click="expenseForm()">+ расход</button></div>`;
  h += ex.length
    ? `<div class="card" style="padding:2px 14px">` + (openList.exp ? ex : ex.slice(0,3)).map(e => `<div class="row" data-on-click="expenseForm(a0)" data-a0="${esc(e.id)}">
        <div class="grow"><div class="nm" style="font-size:14.5px">${L[e.cat]||e.cat}</div>
        <div class="tiny">${e.dateTo ? fmtDate(e.date) + ' → ' + fmtDate(e.dateTo) : fmtDate(e.date)}${e.note ? ' · ' + esc(e.note) : ''}</div></div>
        <div class="amt" style="color:var(--rose)">−${azn(e.amount)}</div></div>`).join('') + '</div>'
    : `<div class="card tight"><div class="tiny">За этот период расходов не записано.</div></div>`;

  /* --- выводы: всегда в самом низу, для любого периода --- */
  const ins = insights(r, st);
  h += `<div class="sect"><h2>Выводы${ins.length?' · <b>'+ins.length+'</b>':''}</h2>${
    ins.length ? `<button class="act" data-on-click="showIns=!showIns;keepScroll(renderMoney)">${showIns?'скрыть':'показать'}</button>` : ''}</div>`;
  h += ins.length
    ? (showIns ? `<div class="card">` +
        ins.map(x => `<div class="insight"><span class="ic">${x.i}</span><span>${x.t}</span></div>`).join('') + '</div>' : '')
    : `<div class="card tight"><div class="tiny">Пока мало данных: выводы появятся, когда за период наберётся хотя бы три заказа.</div></div>`;

  if(!S.dresses.length && !S.bookings.length){
    h = `<div class="empty"><div class="t">Пока нет данных</div>
      <div class="s">Цифры и графики появятся, как только вы добавите платья и заказы.</div></div>`;
  }
  $('#moneyBody').innerHTML = h;
}

/* короткие текстовые выводы — то, ради чего вообще смотрят статистику */
/* длинные списки показываем по пять — остальное по кнопке */
/* Списки показывают три строки, остальное — по кнопке, которая же и закрывает. */
function toggleList(key){ openList[key] = !openList[key]; keepScroll(renderMoney); }
/* Кнопка живёт в заголовке раздела: так её видно сразу, не прокручивая список. */
function listBtn(key, total){
  if(total <= 3) return '';
  return `<button class="act" data-on-click="toggleList(a0)" data-a0="${esc(key)}">${
    openList[key] ? 'закрыть' : 'показать все · ' + total}</button>`;
}
function openPayment(id){
  const p = S.payments.find(x => x.id === id); if(!p) return;
  const b = S.bookings.find(x => x.id === p.bookingId);
  if(b) return bookingSheet(b.id);
  toast('Заказ был удалён — запись о платеже сохранена', 2600);
}
function insights(r, st){
  const out = [];
  const bs = S.bookings.filter(b => b.status !== 'cancelled' && inRange(b.dateOut, r));
  if(bs.length < 3) return out;


  const dr = dressRank(r);
  if(dr.length && dr[0].mine > 0)
    out.push({ i:'03', t:`Больше всех приносит <b>${esc(dr[0].d.name)}</b> — ${azn(dr[0].mine)} ₼ за ${nTimes(dr[0].n)}.` });
  const idle = dr.filter(x => x.n === 0).length;
  if(idle) out.push({ i:'04', t:`${idle} ${plural(idle,'платье','платья','платьев')} не ${plural(idle,'сдавалось','сдавались','сдавались')} за период — стоит показать ${plural(idle,'его','их','их')} в Instagram.` });

  const cl = clientRank(r), rep = cl.filter(c => c.n > 1).length;
  if(cl.length >= 3) out.push({ i:'05', t:`Повторно вернулись <b>${rep} из ${cl.length}</b> ${plural(cl.length,'клиентки','клиенток','клиенток')}.` });

  if(st.expAds > 0 && st.n > 0){
    const per = st.expAds / st.n;
    out.push({ i:'06', t: per > st.avg
      ? `Реклама обходится в <b>${azn(per)} ₼</b> за заказ при среднем чеке ${azn(st.avg)} ₼ — каждый заказ убыточен по рекламе.`
      : `Реклама обходится в <b>${azn(per)} ₼</b> за заказ — это ${Math.round(per/Math.max(1,st.avg)*100)}% среднего чека.` });
  }
  if(st.expOther > 0 && st.gross > 0)
    out.push({ i:'07', t:`Прочие расходы — <b>${azn(st.expOther)} ₼</b>, ${Math.round(st.expOther/st.gross*100)}% оборота.` });
  if(st.owing > 0)
    out.push({ i:'08', t:`Клиентки должны <b>${azn(st.owing)} ₼</b> — это ${Math.round(st.owing/Math.max(1,st.gross)*100)}% оборота.` });
  const fs = S.fittings.filter(f => inRange(f.date, r) && f.status !== 'cancelled');
  if(fs.length >= 3){
    const came = fs.filter(f => f.status === 'came').length;
    const conv = fs.filter(f => f.bookingId).length;
    const no   = fs.filter(f => f.status === 'noshow').length;
    out.push({ i:'11', t:`Примерок: <b>${fs.length}</b>, дошли ${came}` +
      (no ? `, не пришли ${no}` : '') + (came ? `. Заказом закончились ${conv} из ${came}.` : '.') });
  }
  if(st.cancels > 0){
    const tot = st.n + st.cancels;
    out.push({ i:'10', t:`Отмен: <b>${st.cancels}</b> из ${tot} ${plural(tot,'заказа','заказов','заказов')}` +
      (st.kept ? `. Удержано задатков на ${azn(st.kept)} ₼.` : '. Задатки возвращены.') });
  }
  return out;
}
/* ============================================================
   ФОРМЫ И КАРТОЧКИ
   ============================================================ */
let photoBuf = null;
function openSheet(html){ $('#sheetBody').innerHTML = html; $('#scrim').classList.add('on');
  const sh = $('#sheet'); sh.style.transform = ''; sh.classList.remove('drag');
  sh.classList.add('on'); sh.scrollTop = 0; }
function closeSheet(){
  const sh = $('#sheet');
  sh.classList.remove('drag'); sh.style.transform = '';
  $('#scrim').classList.remove('on'); sh.classList.remove('on');
  photoBuf = null;
}
/* Свайп вниз закрывает окно. Тянем только когда список прокручен наверх,
   иначе жест мешал бы обычной прокрутке. */
(function(){
  const sh = document.getElementById('sheet');
  let y0 = 0, dy = 0, live = false;
  const startOK = e => sh.classList.contains('on') &&
    (sh.scrollTop <= 0 || document.getElementById('grab').contains(e.target));
  sh.addEventListener('touchstart', e => {
    if(!startOK(e)) { live = false; return; }
    live = true; dy = 0; y0 = e.touches[0].clientY; sh.classList.add('drag');
  }, {passive:true});
  sh.addEventListener('touchmove', e => {
    if(!live) return;
    dy = e.touches[0].clientY - y0;
    if(dy < 0){ dy = 0; return; }
    if(sh.scrollTop > 0){ live = false; sh.classList.remove('drag'); sh.style.transform = ''; return; }
    sh.style.transform = 'translateY(' + dy + 'px)';
  }, {passive:true});
  const end = () => {
    if(!live) return;
    live = false; sh.classList.remove('drag');
    if(dy > 110){ sh.style.transform = ''; closeSheet(); }
    else sh.style.transform = '';
    dy = 0;
  };
  sh.addEventListener('touchend', end, {passive:true});
  sh.addEventListener('touchcancel', end, {passive:true});
})();
const val = id => { const e = document.getElementById(id); return e ? e.value.trim() : ''; };
const mark = (id, bad) => { const e = document.getElementById(id); if(e) e.classList.toggle('bad', !!bad); };

/* ---------------- ПЛАТЬЕ ---------------- */
function dressForm(id){
  const d = id ? dressById(id) : null;
  photoBuf = d ? photoOf(d) : null;
  const own = d ? d.ownership !== 'partner' : true;
  openSheet(`
    <h3>${d ? 'Изменить платье' : 'Новое платье'}</h3><div style="height:14px"></div>
    <div class="field"><label>Фото</label>
      <div id="phPrev" style="margin-bottom:9px">${photoBuf?`<img src="${photoBuf}" style="width:100%;max-height:230px;object-fit:cover;border-radius:12px">`:''}</div>
      <label class="btn ghost sm" style="display:block">${photoBuf?'Заменить фото':'Выбрать фото'}
        <input type="file" accept="image/*" style="display:none" data-on-change="pickPhoto(this)"></label></div>
    <div class="two">
      <div class="field"><label>Название <i>*</i></label><input id="f_name" value="${esc(d?d.name:'')}" placeholder="Чёрное длинное"></div>
      <div class="field"><label>Код</label><input id="f_code" value="${esc(d?d.code:'')}" placeholder="D-01"></div></div>
    <div class="two">
      <div class="field"><label>Размер</label><input id="f_size" value="${esc(d?d.size:'')}" placeholder="M / 38"></div>
      <div class="field"><label>Цвет</label><input id="f_color" value="${esc(d?d.color:'')}"></div></div>
    <div class="two">
      <div class="field"><label>Цена аренды, ₼ <i>*</i></label><input id="f_price" type="number" inputmode="decimal" value="${d?nv(d.rentPrice):''}" placeholder="120"></div>
      <div class="field"><label>Задаток, ₼</label><input id="f_dep" type="number" inputmode="decimal" value="${d?nv(d.deposit):20}" placeholder="20"></div></div>
    <div class="field"><label>Чьё платье</label>
      <select id="f_own" data-on-change="toggleOwner()">
        <option value="own" ${own?'selected':''}>Моё</option>
        <option value="partner" ${!own?'selected':''}>Чужое, плачу владелице</option></select></div>
    <div id="ownBlock" style="display:${own?'block':'none'}"><div class="two">
      <div class="field"><label>Материалы, ₼</label><input id="f_mat" type="number" inputmode="decimal" value="${d?nv(d.costMat):''}" placeholder="100"></div>
      <div class="field"><label>Пошив, ₼</label><input id="f_sew" type="number" inputmode="decimal" value="${d?nv(d.costSew):''}" placeholder="100"></div></div></div>
    <div id="partBlock" style="display:${own?'none':'block'}"><div class="two">
      <div class="field"><label>Имя владельца</label><input id="f_oname" value="${esc(d?d.ownerName:'')}"></div>
      <div class="field"><label>Отдаю владелице, ₼</label><input id="f_fee" type="number" inputmode="decimal" value="${d?nv(d.ownerFee):''}" placeholder="50"></div></div></div>
    <div class="field"><label>Заметки</label><textarea id="f_notes">${esc(d?d.notes:'')}</textarea></div>
    <button class="btn" data-on-click="saveDress(a0||null)" data-a0="${esc(id||'')}">Сохранить</button>
    <div style="height:9px"></div><button class="btn ghost" data-on-click="closeSheet()">Отмена</button>`);
}
function toggleOwner(){
  const o = val('f_own') === 'own';
  document.getElementById('ownBlock').style.display  = o ? 'block' : 'none';
  document.getElementById('partBlock').style.display = o ? 'none'  : 'block';
}
function pickPhoto(inp){
  const f = inp.files && inp.files[0]; if(!f) return;
  readPhoto(f, data => { if(!data) return toast('Не удалось прочитать файл');
    photoBuf = data;
    document.getElementById('phPrev').innerHTML = `<img src="${data}" style="width:100%;max-height:230px;object-fit:cover;border-radius:12px">`; });
}
function saveDress(id){
  const name = val('f_name'), price = num(val('f_price'));
  mark('f_name', !name); mark('f_price', price <= 0);
  if(!name) return toast('Укажите название');
  if(price <= 0) return toast('Цена аренды должна быть больше нуля');
  const rec = { id: id || uid(), name, code: val('f_code'), size: val('f_size'), color: val('f_color'),
    rentPrice: price, ownership: val('f_own'),
    costMat: Math.max(0, num(val('f_mat'))), costSew: Math.max(0, num(val('f_sew'))),
    ownerName: val('f_oname'), ownerFee: Math.max(0, num(val('f_fee'))),
    status: 'available', notes: val('f_notes'), photo: photoBuf ? 1 : 0,
    deposit: Math.max(0, num(val('f_dep'))) || 20 };
  const i = S.dresses.findIndex(x => x.id === id);
  if(i > -1){
    const old = S.dresses[i];
    rec.active = old.active !== false;
    S.dresses[i] = rec;
  } else { rec.active = true; S.dresses.push(rec); }
  setPhoto(dressKey(rec.id), photoBuf).then(() => renderAll());
  save(); closeSheet(); renderAll(); toast('Сохранено'); haptic();
}

function dressSheet(id){
  const d = dressById(id); if(!d) return;
  const st = liveStatus(d);
  const bs = S.bookings.filter(b => b.dressId === id && b.status !== 'cancelled')
                       .sort((a,b) => b.dateOut.localeCompare(a.dateOut));
  const mine = bs.reduce((s,b) => s + myCut(b), 0);
  const res  = dressReservations(id);
  openSheet(`
    ${photoOf(d)?`<img src="${photoOf(d)}" style="width:100%;max-height:290px;object-fit:cover;border-radius:14px;margin-bottom:14px">`:''}
    <h3>${esc(d.name)}</h3>
    <div class="code" style="margin-bottom:11px">${esc(d.code||'')}${d.size?' · '+esc(d.size):''}${d.color?' · '+esc(d.color):''}</div>
    ${chip(st)}
    <div class="sect" style="margin-top:18px"><h2>Информация о платье</h2></div>
    <div class="card">
      <div class="kv"><span>Цена аренды</span><span class="v">${azn(d.rentPrice)} ₼</span></div>
      <div class="kv"><span>Задаток</span><span class="v">${azn(d.deposit || 20)} ₼</span></div>
      <div class="kv"><span>Размер</span><span class="v">${d.size ? esc(d.size) : '—'}</span></div>
      <div class="kv"><span>Владелица</span><span class="v" style="font-size:15px">${
        d.ownership === 'own' ? 'Моё'
          : esc(d.ownerName||'—') + ' · ' + azn(d.ownerFee) + ' ₼ с проката'}</span></div>
      <div class="kv"><span>Расход на материалы</span><span class="v">${azn(d.costMat)} ₼</span></div>
      <div class="kv"><span>Расход на пошив</span><span class="v">${azn(d.costSew)} ₼</span></div>
      ${d.active === false ? `<div class="kv"><span>Снято с проката</span><span class="v" style="font-size:15px">${fmtDate(d.offDate)}</span></div>` : ''}
    </div>

    <div class="sect"><h2>Статистика платья</h2></div>
    <div class="card">
      <div class="kv"><span>Заработано до сих пор</span><span class="v" style="color:#3E7A50">${azn(mine)} ₼</span></div>
      <div class="kv"><span>Сдавалось до сих пор</span><span class="v">${nTimes(bs.length)}</span></div>
    </div>

    <div class="sect"><h2>Заметки</h2></div>
    <div class="card tight"><div style="font-size:14.5px;${d.notes?'':'color:#A99997'}">${
      d.notes ? esc(d.notes) : 'Заметок нет'}</div></div>

    ${res.length?`<div class="sect"><h2>Занятые даты · ${res.length}</h2></div>
      <div class="card" style="padding:12px 14px">` + res.map(b => `<div class="per" data-on-click="jumpBooking(a0)" data-a0="${esc(b.id)}">
        <span><b>${fmtDate(b.dateOut)} → ${fmtDate(b.dateBack)}</b><br><span class="tiny">${esc(b.clientName||'—')}</span></span>
        <span class="tiny" style="flex:none;color:${b.status==='out'?'var(--alert)':'var(--brass)'}">${b.status==='out'?'у клиента':'бронь'}</span>
      </div>`).join('') + '</div>' : ''}
    <div style="height:8px"></div>
    ${st==='inactive'?`<button class="btn" data-on-click="reactivate(a0)" data-a0="${esc(id)}">Вернуть в прокат</button><div style="height:9px"></div>`
      :`<button class="btn" data-on-click="closeSheet();setTimeout(() => bookingForm(null, a0), 280)" data-a0="${esc(id)}">Забронировать</button><div style="height:9px"></div>`}
    ${bs.length?`<button class="btn ghost" data-on-click="toggleHistory(a0)" data-a0="${esc(id)}" id="histBtn">История заказов · ${bs.length}</button>
      <div id="histBox"></div><div style="height:9px"></div>`:''}
    <div class="btnrow">
      <button class="btn ghost" data-on-click="closeSheet();dressForm(a0)" data-a0="${esc(id)}">Изменить</button>
      ${d.active === false ? '' 
        : `<button class="btn danger" data-on-click="retireForm(a0)" data-a0="${esc(id)}">Снять с проката</button>`}
    </div>`);
}
/* история открывается по кнопке, а не сама — карточка остаётся короткой */
function toggleHistory(id){
  const box = document.getElementById('histBox'), btn = document.getElementById('histBtn');
  if(!box) return;
  if(box.innerHTML){ box.innerHTML = ''; btn.textContent = 'История заказов · ' +
    S.bookings.filter(b => b.dressId === id && b.status !== 'cancelled').length; return; }
  const bs = S.bookings.filter(b => b.dressId === id && b.status !== 'cancelled')
                       .sort((a,b) => b.dateOut.localeCompare(a.dateOut));
  btn.textContent = 'Скрыть историю';
  box.innerHTML = `<div class="card" style="padding:2px 14px;margin-top:9px">` +
    bs.map(b => `<div class="row" data-on-click="jumpBooking(a0)" data-a0="${esc(b.id)}">
      <div class="grow"><div class="nm" style="font-size:14.5px">${esc(b.clientName||'—')}</div>
      <div class="tiny">${fmtDate(b.dateOut)} → ${fmtDate(b.dateBack)}</div></div>
      <div class="amt">${azn(b.price)}</div></div>`).join('') + '</div>';
}

function jumpBooking(id){ closeSheet(); setTimeout(() => bookingSheet(id), 260); }
function jumpDress(id){ closeSheet(); setTimeout(() => dressSheet(id), 260); }


/* ---------------- ПРИМЕРКИ ----------------
   Примерка не занимает платье: его можно мерить и когда оно забронировано.
   Смысл — довести клиентку до заказа, поэтому у примерки есть исход. */
const FIT = { planned:'Назначена', came:'Пришла', noshow:'Не пришла', thinking:'Думает', cancelled:'Отменена' };
const fitById = id => S.fittings.find(f => f.id === id);
/* заказ примерки, если он ещё существует: ссылка могла остаться от удалённого */
const bookOf = f => f && f.bookingId ? S.bookings.find(b => b.id === f.bookingId) : null;
const fitsOn  = d  => S.fittings.filter(f => f.date === d && f.status !== 'cancelled')
                                .sort((a,b) => (a.time||'').localeCompare(b.time||''));
const fitsUpcoming = () => S.fittings.filter(f => f.status === 'planned' && f.date >= TODAY)
                                     .sort((a,b) => a.date.localeCompare(b.date) || (a.time||'').localeCompare(b.time||''));
let fitDresses = [];

function fittingForm(id, preset){
  const f = id ? fitById(id) : null;
  window._fitEdit = id || null;
  fitDresses = f ? (f.dressIds || []).slice() : (preset ? [preset] : []);
  openSheet(`
    <h3>${f ? 'Изменить примерку' : 'Запись на примерку'}</h3><div style="height:14px"></div>
    <div class="two">
      <div class="field"><label>Дата <i>*</i></label><input id="t_date" type="date" value="${f?f.date:TODAY}"></div>
      <div class="field"><label>Время <i>*</i></label><input id="t_time" type="time" value="${f?f.time:'12:00'}"></div></div>
    <div id="t_known"></div>
    <div class="field"><label>Имя <i>*</i></label><input id="t_client" value="${esc(f?f.clientName:'')}" placeholder="Айсель Мамедова" autocomplete="name"></div>
    <div class="two">
      <div class="field"><label>Телефон <i>*</i></label><input id="t_phone" type="tel" inputmode="tel" value="${esc(f?f.clientPhone:'')}" placeholder="+994 50 123 45 67" data-on-input="fitLookup()"></div>
      <div class="field"><label>Instagram</label><input id="t_insta" value="${esc(f?f.clientInsta:'')}" placeholder="@nickname" autocapitalize="off" data-on-input="fitLookup()"></div></div>
    <div class="field"><label>Какие платья смотрит</label><div id="t_dresses"></div></div>
    <div class="field"><label>Заметка</label><textarea id="t_note">${esc(f?f.note:'')}</textarea></div>
    <button class="btn" data-on-click="saveFitting(a0||null)" data-a0="${esc(id||'')}">Сохранить</button>
    <div style="height:9px"></div>
    ${id?`<button class="btn danger" data-on-click="delFitting(a0)" data-a0="${esc(id)}">Удалить</button>`
        :`<button class="btn ghost" data-on-click="closeSheet()">Отмена</button>`}`);
  drawFitDresses();
}
function drawFitDresses(){
  const box = document.getElementById('t_dresses'); if(!box) return;
  const chosen = fitDresses.map(id => dressById(id)).filter(Boolean);
  box.innerHTML = (chosen.length
    ? `<div style="display:flex;gap:7px;flex-wrap:wrap;margin-bottom:9px">` + chosen.map(d =>
        `<button class="fbtn on" data-on-click="fitToggle(a0)" data-a0="${esc(d.id)}">${esc(d.name)} ×</button>`).join('') + '</div>'
    : '') + `<button class="btn ghost sm" data-on-click="fitPicker()">${chosen.length?'Добавить ещё':'Выбрать платья'}</button>`;
}
function fitToggle(id){
  const i = fitDresses.indexOf(id);
  if(i > -1) fitDresses.splice(i,1); else fitDresses.push(id);
  drawFitDresses();
}
function fitPicker(){
  window._fitBack = $('#sheetBody').innerHTML;
  window._fitVals = {};
  ['t_date','t_time','t_client','t_phone','t_insta','t_note'].forEach(id => {
    const e = document.getElementById(id); if(e) window._fitVals[id] = e.value; });
  $('#sheetBody').innerHTML = `<h3>Платья на примерку</h3>
    <div class="hint" style="margin:6px 0 12px">Примерка не занимает платье — можно выбрать любое</div>
    <div class="pickgrid">` + S.dresses.filter(d => d.active !== false).map(d =>
      `<button class="pk ${fitDresses.includes(d.id)?'on':''}" data-on-click="fitToggle(a0);this.classList.toggle('on')" data-a0="${esc(d.id)}">
        ${photoOf(d)?`<img src="${photoOf(d)}" alt="">`:`<div class="noph">${esc((d.name||'?').slice(0,2).toUpperCase())}</div>`}
        <div class="t"><b>${esc(d.name)}</b><i>${esc(d.code||'')}</i></div></button>`).join('') +
    `</div><div style="height:12px"></div><button class="btn" data-on-click="fitBack()">Готово</button>`;
  $('#sheet').scrollTop = 0;
}
function fitBack(){
  if(!window._fitBack) return;
  $('#sheetBody').innerHTML = window._fitBack;
  const v = window._fitVals || {};
  Object.keys(v).forEach(id => { const e = document.getElementById(id); if(e) e.value = v[id]; });
  drawFitDresses(); $('#sheet').scrollTop = 0;
}
function fitLookup(){
  const box = document.getElementById('t_known'); if(!box || window._fitEdit) return;
  const hit = findClient(val('t_phone'), val('t_insta'));
  if(!hit){ box.innerHTML = ''; return; }
  const set = (id,v) => { const e = document.getElementById(id); if(e && v && !e.value) e.value = v; };
  set('t_client', hit.name); set('t_insta', hit.insta);
  box.innerHTML = `<div class="suggest"><b>${esc(hit.name)}</b> — уже была: ${nOrders(hit.n)} на ${azn(hit.sum)} ₼.</div>`;
}
function saveFitting(id){
  const date = val('t_date'), time = val('t_time');
  const name = val('t_client'), phone = val('t_phone');
  mark('t_client', !name); mark('t_phone', !phone);
  if(!date || !time) return toast('Укажите дату и время');
  if(!name || !phone) return toast('Заполните имя и телефон');
  const old = id ? fitById(id) : null;
  const rec = { id: id || uid(), date, time, clientName: name, clientPhone: phone,
    clientInsta: val('t_insta').replace(/^@/,''), dressIds: fitDresses.slice(),
    clientId: ensureClient({ clientName:name, clientPhone:phone, clientInsta:val('t_insta') }),
    note: val('t_note'), status: old ? old.status : 'planned', bookingId: old ? old.bookingId : null };
  const i = S.fittings.findIndex(x => x.id === id);
  if(i > -1) S.fittings[i] = rec; else S.fittings.push(rec);
  window._fitEdit = null;
  const isNew = !id;
  homeTab = 'fit';                 /* чтобы новая запись была видна сразу */
  save(); closeSheet(); renderAll(); haptic();
  if(isNew && cPhone(rec)) offerSend('Примерка записана',
    cName(rec) + ' · ' + fmtLong(rec.date) + (rec.time ? ' в ' + rec.time : ''),
    cPhone(rec), fitInfoText(rec), 'Отправить в WhatsApp');
  else toast('Сохранено');
}
function delFitting(id){
  if(!confirm('Удалить примерку?')) return;
  S.fittings = S.fittings.filter(x => x.id !== id);
  save(); closeSheet(); renderAll(); toast('Удалено');
}
function fittingSheet(id){
  const f = fitById(id); if(!f) return;
  const wa = waNum(cPhone(f));
  const insta = String(f.clientInsta || '').replace(/^@/,'');
  const ds = (f.dressIds || []).map(x => dressById(x)).filter(Boolean);
  const bk = bookOf(f);
  openSheet(`
    <h3>${esc(cName(f))}</h3>
    <div style="margin:8px 0 15px"><span class="chip c-${f.status==='came'?'available':f.status==='noshow'?'rented':f.status==='thinking'?'unpaid':f.status==='cancelled'?'cancelled':'reserved'}">${FIT[f.status]}</span></div>
    <div class="card">
      <div class="kv"><span>Когда</span><span class="v" style="font-size:15px">${fmtLong(f.date)} · ${esc(f.time)}</span></div>
      ${ds.length?`<div class="kv"><span>Платья</span><span class="v" style="font-size:15px">${ds.map(d=>esc(d.name)).join(', ')}</span></div>`:''}
    </div>
    <div class="contact">
      ${f.clientPhone?`<a href="tel:${esc(f.clientPhone)}"><svg viewBox="0 0 24 24" fill="none" stroke="#3E7A50" stroke-width="1.8" stroke-linecap="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .3 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.2a2 2 0 0 1 2.1-.5c.9.4 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg><span>Звонок</span></a>`:''}
      ${wa?`<a href="https://wa.me/${wa}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" fill="#25D366"><path d="M12 2a10 10 0 0 0-8.6 15L2 22l5.2-1.4A10 10 0 1 0 12 2zm5.8 14.2c-.2.7-1.4 1.3-2 1.4-.5.1-1.2.1-1.9-.1-.4-.1-1-.3-1.8-.6-3.1-1.3-5.1-4.4-5.3-4.6-.1-.2-1.2-1.6-1.2-3 0-1.4.7-2.1 1-2.4.2-.3.6-.4.8-.4h.6c.2 0 .4 0 .7.5l.9 2.1c.1.2.1.4 0 .6l-.4.5-.3.4c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.1 1 2.1 1.3 2.4 1.4.3.1.5.1.6-.1l.9-1c.2-.2.4-.2.6-.1l2 1c.3.1.5.2.5.3.1.2.1.7-.1 1.4z"/></svg><span>WhatsApp</span></a>`:''}
      ${insta?`<a href="https://instagram.com/${encodeURIComponent(insta)}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" fill="none" stroke="#A85A55" stroke-width="1.7"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/></svg><span>@${esc(insta.slice(0,9))}</span></a>`:''}
    </div>
    ${f.note?`<div class="card tight"><div class="lbl">Заметка</div><div style="margin-top:5px;font-size:14.5px">${esc(f.note)}</div></div>`:''}
    ${bk?`<div class="note">Из этой примерки вышел заказ: ${esc(cName(bk))} · ${
      fmtDate(bk.dateOut)} → ${fmtDate(bk.dateBack)}</div>`:''}
    ${f.status==='planned'?`
      <button class="btn go" data-on-click="askOutcome(a0)" data-a0="${esc(id)}">Пришла</button><div style="height:9px"></div>
      <button class="btn ghost" data-on-click="fitNoshow(a0)" data-a0="${esc(id)}">Не пришла</button><div style="height:9px"></div>
      <button class="btn ghost" data-on-click="closeSheet();setTimeout(()=>fittingForm(a0),260)" data-a0="${esc(id)}">Перезаписалась</button><div style="height:9px"></div>`:''}
    ${f.status==='thinking'?`
      <button class="btn" data-on-click="fitToOrder(a0)" data-a0="${esc(id)}">Создать заказ</button><div style="height:9px"></div>
      <button class="btn ghost" data-on-click="fitUpd(a0, x => x.status='came')" data-a0="${esc(id)}">Не взяла</button><div style="height:9px"></div>`:''}
    ${f.status==='came' && !bk?`<button class="btn" data-on-click="fitToOrder(a0)" data-a0="${esc(id)}">Создать заказ</button><div style="height:9px"></div>`:''}
    <button class="btn danger" data-on-click="delFitting(a0)" data-a0="${esc(id)}">Удалить примерку</button>`);
}
function fitUpd(id, fn){ const f = fitById(id); if(!f) return;
  fn(f); save(); closeSheet(); renderAll(); toast('Сохранено'); haptic();
}
/* после примерки важен исход: без него не посчитать, окупаются ли примерки */
function askOutcome(id){
  const f = fitById(id); if(!f) return;
  openSheet(`
    <h3>Примерка прошла</h3>
    <div class="tiny" style="margin:6px 0 16px">${esc(cName(f))} · ${fmtLong(f.date)}</div>
    <div class="field"><label>Чем закончилась?</label></div>
    <button class="btn go" data-on-click="outTook(a0)" data-a0="${esc(id)}">Взяла — оформить заказ</button>
    <div style="height:9px"></div>
    <button class="btn" data-on-click="outThinks(a0)" data-a0="${esc(id)}">Думает</button>
    <div style="height:9px"></div>
    <button class="btn ghost" data-on-click="outNo(a0)" data-a0="${esc(id)}">Не взяла</button>
    <div class="hint">«Думает» попадёт в Заказы → Думают, чтобы не забыть напомнить</div>`);
}
function outTook(id){ fitUpd(id, f => f.status = 'came'); fitToOrder(id); }
function outThinks(id){ const f = fitById(id); if(!f) return;
  f.status = 'thinking'; save(); closeSheet(); renderAll(); toast('В «Думают»'); haptic(); }
function outNo(id){ const f = fitById(id); if(!f) return;
  f.status = 'came'; f.noOrder = true; save(); closeSheet(); renderAll(); toast('Записано'); haptic(); }
const fitNoshow = id => fitUpd(id, f => f.status = 'noshow');
/* примерка превращается в заказ — данные клиентки и платье переносятся */
function fitToOrder(id){
  const f = fitById(id); if(!f) return;
  closeSheet();
  setTimeout(() => {
    bookingForm(null, (f.dressIds || [])[0] || null);
    const set = (i,v) => { const e = document.getElementById(i); if(e && v) e.value = v; };
    set('b_client', f.clientName); set('b_phone', f.clientPhone); set('b_insta', f.clientInsta);
    window._fromFit = id;
  }, 280);
}

/* ---------------- ОТМЕНА ЗАКАЗА ---------------- */
/* Заказы не удаляются: отмена — это тоже история, а удержанный задаток — доход. */
let cKeepDep = true, cKeepRest = false;
function cancelForm(id){
  const b = S.bookings.find(x => x.id === id); if(!b) return;
  window._cancelId = id;
  const paid = num(b.paidTotal), dep = Math.min(num(b.deposit), paid), rest = Math.max(0, paid - dep);
  const d = dressById(b.dressId);
  cKeepDep = dep > 0; cKeepRest = false;
  openSheet(`
    <h3>Отменить заказ</h3>
    <div class="tiny" style="margin:6px 0 14px">${esc(b.clientName||'')} · ${esc(d?d.name:'')} · ${fmtDate(b.dateOut)} → ${fmtDate(b.dateBack)}</div>
    ${paid > 0 ? `<div class="note">Клиентка заплатила ${azn(paid)} ₼${
        rest > 0 ? `: задаток ${azn(dep)} ₼ и доплата ${azn(rest)} ₼` : ''}.</div>` : ''}
    ${rest > 0 ? `<div class="field"><label>Доплата ${azn(rest)} ₼ — что с ней?</label>
        <div class="seg">
          <button type="button" id="rY" class="yes" data-on-click="setKeepRest(1)">Остаётся мне</button>
          <button type="button" id="rN" class="no"  data-on-click="setKeepRest(0)">Вернула клиентке</button>
        </div></div>` : ''}
    ${dep > 0 ? `<div class="field"><label>Задаток ${azn(dep)} ₼ — что с ним?</label>
        <div class="seg">
          <button type="button" id="kY" class="yes" data-on-click="setKeepDep(1)">Остаётся мне</button>
          <button type="button" id="kN" class="no"  data-on-click="setKeepDep(0)">Вернула клиентке</button>
        </div></div>` : ''}
    ${paid === 0 ? `<div class="note">Денег по этому заказу не было — возвращать нечего.</div>` : ''}
    <div id="keepHint"></div>
    <div class="note">Даты <b>${fmtDate(b.dateOut)} → ${fmtDate(b.dateBack)}</b> сразу освободятся.
      Заказ останется в истории с пометкой «Отменён».</div>
    <button class="btn danger" data-on-click="doCancel(a0)" data-a0="${esc(id)}">Отменить заказ</button>
    <div style="height:9px"></div>
    <button class="btn ghost" data-on-click="closeSheet()">Не отменять</button>`);
  if(rest > 0) setKeepRest(0);
  if(dep > 0)  setKeepDep(1);
}
function setKeepDep(v){
  cKeepDep = !!v;
  const y = document.getElementById('kY'), n = document.getElementById('kN');
  if(y) y.classList.toggle('on', cKeepDep);
  if(n) n.classList.toggle('on', !cKeepDep);
  cancelHint();
}
function setKeepRest(v){
  cKeepRest = !!v;
  const y = document.getElementById('rY'), n = document.getElementById('rN');
  if(y) y.classList.toggle('on', cKeepRest);
  if(n) n.classList.toggle('on', !cKeepRest);
  cancelHint();
}
function cancelHint(){
  const box = document.getElementById('keepHint'); if(!box || !window._cancelId) return;
  const b = S.bookings.find(x => x.id === window._cancelId); if(!b) return;
  const paid = num(b.paidTotal), dep = Math.min(num(b.deposit), paid), rest = Math.max(0, paid - dep);
  const keep = (cKeepDep ? dep : 0) + (cKeepRest ? rest : 0);
  const back = paid - keep;
  box.innerHTML = keep > 0
    ? `<div class="note">Вам остаётся <b>${azn(keep)} ₼</b>${back ? `, клиентке возвращается ${azn(back)} ₼` : ''}.</div>`
    : `<div class="warn">Клиентке возвращается всё: ${azn(back)} ₼.</div>`;
}
function doCancel(id){
  const b = S.bookings.find(x => x.id === id); if(!b) return;
  const paid = num(b.paidTotal), dep = Math.min(num(b.deposit), paid), rest = Math.max(0, paid - dep);
  const keep = (cKeepDep ? dep : 0) + (cKeepRest ? rest : 0);
  const back = paid - keep;
  if(back > 0) addPayment(b, -back, 'refund');
  b.status = 'cancelled'; b.cancelDate = TODAY; b.keptAmount = keep;
  save(); closeSheet(); renderAll(); haptic();
  toast(keep ? 'Отменён · вам осталось ' + azn(keep) + ' ₼' : 'Заказ отменён · деньги возвращены');
}

/* ---------------- СНЯТИЕ ПЛАТЬЯ С ПРОКАТА ---------------- */
/* Платья не удаляются: заработок за прошлые годы должен остаться в статистике. */
let dSold = false;
function retireForm(id){
  const d = dressById(id); if(!d) return;
  const live = holdB().filter(b => b.dressId === id);
  if(live.length) return toast('Сначала закройте ' + nOrders(live.length) + ' по этому платью');
  const bs = S.bookings.filter(b => b.dressId === id && b.status !== 'cancelled');
  const mine = bs.reduce((s,b) => s + myCut(b), 0);
  openSheet(`
    <h3>Снять с проката</h3>
    <div class="tiny" style="margin:6px 0 14px">${esc(d.name)}${d.code?' · '+esc(d.code):''}</div>
    <div class="note">История сохранится: ${nTimes(bs.length)}, ${azn(mine)} ₼ заработка.
      Платье уйдёт во вкладку «Снято» и перестанет предлагаться в примерках.</div>
    <button class="btn danger" data-on-click="doRetire(a0)" data-a0="${esc(id)}">Снять с проката</button>
    <div style="height:9px"></div>
    <button class="btn ghost" data-on-click="closeSheet()">Отмена</button>`);
}
function doRetire(id){
  const d = dressById(id); if(!d) return;
  d.active = false; d.offDate = TODAY; d.status = 'available';
  save(); closeSheet(); renderAll(); toast('Снято с проката'); haptic();
}
function reactivate(id){
  const d = dressById(id); if(!d) return;
  d.active = true; d.offDate = null;
  save(); closeSheet(); renderAll(); toast('Вернулось в прокат'); haptic();
}

/* ---------------- ЗАКАЗ ---------------- */
let bDress = null, bIdPhoto = null, bClient = null, bDepPaid = true, bFilled = null, backTouched = false;

function bookingForm(id, preset){
  if(!S.dresses.length) return toast('Сначала добавьте платье в гардероб');
  window._edit = id || null;
  const b = id ? S.bookings.find(x => x.id === id) : null;
  bDress   = b ? b.dressId : (preset || null);
  bIdPhoto = b ? idPhotoOf(b) : null;
  bClient  = null; bFilled = null;
  backTouched = !!b;                  /* у существующего заказа дата возврата уже выбрана */
  bDepPaid = b ? !!b.depositPaid : true;
  openSheet(`
    <h3>${b ? 'Изменить заказ' : 'Новый заказ'}</h3><div style="height:14px"></div>
    <div class="field"><label>Платье <i>*</i></label><div id="dressSlot"></div></div>
    <div id="clash"></div>
    <div class="two">
      <div class="field"><label>Выдача <i>*</i></label><input id="b_out" type="date" value="${b?b.dateOut:TODAY}" data-on-change="outChanged()"></div>
      <div class="field"><label>Возврат <i>*</i></label><input id="b_back" type="date" value="${b?b.dateBack:addDays(TODAY,2)}" data-on-change="backChanged()"></div></div>

    <div class="sect" style="margin-top:8px"><h2>Клиент</h2></div>
    <div id="known"></div>
    <div class="field"><label>Имя и фамилия <i>*</i></label><input id="b_client" value="${esc(b?b.clientName:'')}" placeholder="Айсель Мамедова" autocomplete="name"></div>
    <div class="two">
      <div class="field"><label>Телефон <i>*</i></label><input id="b_phone" type="tel" inputmode="tel" value="${esc(b?b.clientPhone:'')}" placeholder="+994 50 123 45 67" data-on-input="lookupClient()"></div>
      <div class="field"><label>Instagram</label><input id="b_insta" value="${esc(b?b.clientInsta:'')}" placeholder="@nickname" autocapitalize="off" autocorrect="off" data-on-input="lookupClient()"></div></div>
    <div class="field"><label>Удостоверение личности</label>
      <div class="idbox"><div id="idPrev"></div>
        <div class="idbtns">
          <label class="btn ghost sm">Камера
            <input type="file" accept="image/*" capture="environment" style="display:none" data-on-change="pickID(this)"></label>
          <label class="btn ghost sm">Галерея
            <input type="file" accept="image/*" style="display:none" data-on-change="pickID(this)"></label>
        </div></div>
      <div id="idDrop"></div></div>

    <div class="sect" style="margin-top:8px"><h2>Оплата</h2></div>
    <div class="two">
      <div class="field"><label>Цена, ₼ <i>*</i></label><input id="b_price" type="number" inputmode="decimal" value="${b?nv(b.price):''}" placeholder="120" data-on-input="syncPay()"></div>
      <div class="field"><label>Задаток, ₼</label><input id="b_dep" type="number" inputmode="decimal" value="${b?nv(b.deposit):20}" data-on-input="syncPay()"></div></div>
    <div class="field"><label>Задаток получен?</label>
      <div class="seg">
        <button type="button" id="segY" class="yes" data-on-click="setDep(1)">Да</button>
        <button type="button" id="segN" class="no"  data-on-click="setDep(0)">Нет</button>
      </div></div>
    ${b ? `<div class="field"><label>Оплачено всего, ₼</label><input id="b_paid" type="number" inputmode="decimal" value="${nv(b.paidTotal)}" placeholder="0" data-on-input="syncPay()"></div>` : ''}
    <div id="payHint"></div>
    <div class="field"><label>Заметки</label><textarea id="b_notes">${esc(b?b.notes:'')}</textarea></div>
    <div class="savebar"><button class="btn" data-on-click="saveBooking(a0||null)" data-a0="${esc(id||'')}">Сохранить</button></div>
    <div style="height:9px"></div><button class="btn ghost" data-on-click="closeSheet()">Отмена</button>`);
  drawDressSlot(); drawID(); setDep(bDepPaid ? 1 : 0);
  fillFromDress();                 /* платье могло прийти из карточки или примерки */
  checkClash();
}

/* задаток получен — да или нет, без выпадающих списков */
function setDep(v){
  bDepPaid = !!v;
  const y = document.getElementById('segY'), n = document.getElementById('segN');
  if(y) y.classList.toggle('on', bDepPaid);
  if(n) n.classList.toggle('on', !bDepPaid);
  syncPay();
}

/* Цена и задаток всегда берутся у выбранного платья — неважно, выбрали его
   в сетке, из карточки платья или из примерки. При правке не трогаем. */
function fillFromDress(){
  if(window._edit || !bDress) return;
  const d = dressById(bDress); if(!d) return;
  const pe = document.getElementById('b_price'), de = document.getElementById('b_dep');
  if(pe) pe.value = d.rentPrice;
  if(de) de.value = d.deposit || 20;
  syncPay();
}

/* ---- выбор платья: не выпадающий список, а сетка с фото ---- */
function drawDressSlot(){
  const box = document.getElementById('dressSlot'); if(!box) return;
  const d = bDress ? dressById(bDress) : null;
  box.innerHTML = d
    ? `<div class="chosen" data-on-click="openPicker()">
         ${photoOf(d)?`<img src="${photoOf(d)}" alt="">`:`<div class="noph">${esc((d.name||'?').slice(0,2).toUpperCase())}</div>`}
         <div class="grow"><div class="nm" style="font-size:14.5px">${esc(d.name)}</div>
         <div class="code">${esc(d.code||'')}${d.size?' · '+esc(d.size):''} · ${azn(d.rentPrice)} ₼</div></div>
         <span class="tiny" style="color:var(--brass)">сменить</span></div>`
    : `<button class="btn ghost" data-on-click="openPicker()">Выбрать платье из гардероба</button>`;
}
const FORM_IDS = ['b_out','b_back','b_client','b_phone','b_insta','b_price','b_dep','b_paid','b_notes'];
function openPicker(){
  const o = val('b_out'), bk = val('b_back');
  /* Разметку мы сохраняем как есть, но введённый текст в ней не остаётся —
     поэтому снимаем значения полей отдельно и возвращаем их после выбора. */
  window._formVals = {};
  FORM_IDS.forEach(id => { const e = document.getElementById(id); if(e) window._formVals[id] = e.value; });
  window._pickBack = $('#sheetBody').innerHTML;
  const cards = S.dresses.filter(d => d.active !== false).map(d => {
    const busy = (o && bk && bk >= o) ? findClash(d.id, o, bk, window._edit) : null;
    const st = liveStatus(d);
    return `<button class="pk ${bDress===d.id?'on':''} ${busy?'busy':''}" data-on-click="choose(a0,a1==='1')" data-a0="${esc(d.id)}" data-a1="${esc(busy?1:0)}">
      ${busy?'<div class="flag">занято</div>':''}
      ${photoOf(d)?`<img src="${photoOf(d)}" alt="">`:`<div class="noph">${esc((d.name||'?').slice(0,2).toUpperCase())}</div>`}
      <div class="t"><b>${esc(d.name)}</b><i>${esc(d.code||'')} · ${azn(d.rentPrice)} ₼</i></div></button>`;
  }).join('');
  $('#sheetBody').innerHTML = `<h3>Выберите платье</h3>
    <div class="hint" style="margin:6px 0 12px">${o&&bk?`на ${fmtDate(o)} → ${fmtDate(bk)}`:'сначала укажите даты, чтобы видеть занятые'}</div>
    <div class="search" style="padding:0 0 12px"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
      <input id="qPick" placeholder="Название, код, цвет…" data-on-input="filterPicker()" autocapitalize="off"></div>
    <div class="pickgrid" id="pickGrid">${cards}</div>
    <div style="height:12px"></div>
    <button class="btn ghost" data-on-click="backFromPicker()">Отмена</button>`;
  $('#sheet').scrollTop = 0;
}
function filterPicker(){
  const q = (document.getElementById('qPick').value||'').trim().toLowerCase();
  Array.from(document.querySelectorAll('#pickGrid .pk')).forEach(el => {
    el.style.display = !q || el.textContent.toLowerCase().includes(q) ? '' : 'none';
  });
}
function backFromPicker(){
  if(!window._pickBack) return;          /* защита: сетка не открывалась */
  $('#sheetBody').innerHTML = window._pickBack;
  const v = window._formVals || {};
  FORM_IDS.forEach(id => { const e = document.getElementById(id); if(e && v[id] !== undefined) e.value = v[id]; });
  drawDressSlot(); drawID(); setDep(bDepPaid ? 1 : 0);
  fillFromDress();                 /* платье могло прийти из карточки или примерки */
  checkClash();
  $('#sheet').scrollTop = 0;
}
function choose(id, busy){
  if(busy) return toast('Это платье занято на выбранные даты');
  bDress = id;
  const d = dressById(id);
  backFromPicker();
  fillFromDress(); haptic();
}

/* ---- узнаём постоянную клиентку и подставляем всё сами ---- */
function lookupClient(){
  const box = document.getElementById('known'); if(!box) return;
  if(window._edit) return;                                  // при правке не трогаем
  const hit = findClient(val('b_phone'), val('b_insta'));
  if(!hit){ bClient = null; box.innerHTML = ''; return; }
  const key = phoneKey(hit.phone) || hit.insta;
  if(bFilled === key) return;                               // уже подставили
  if(window._dismissed === key) return;                     // сказали «другая клиентка»
  bClient = hit; bFilled = key;
  const set = (id,v) => { const e = document.getElementById(id); if(e && v && !e.value) e.value = v; };
  set('b_client', hit.name); set('b_insta', hit.insta);
  const pe = document.getElementById('b_phone');
  if(pe && hit.phone) pe.value = hit.phone;                 // приводим номер к сохранённому виду
  if(hit.idPhoto && !bIdPhoto){ bIdPhoto = hit.idPhoto; drawID(); }
  box.innerHTML = `<div class="suggest"><b>${esc(hit.name)}</b> — постоянная клиентка.
    ${nOrders(hit.n)} на ${azn(hit.sum)} ₼, последний ${fmtDate(hit.last)}.
    Данные подставлены${hit.idPhoto ? ', удостоверение тоже' : ''}.<br>
    <span class="go" data-on-click="notThisClient(a0)" data-a0="${esc(key)}">Это другая клиентка →</span></div>`;
  haptic();
}
function notThisClient(key){
  window._dismissed = key; bClient = null; bFilled = null;
  ['b_client','b_insta'].forEach(id => { const e = document.getElementById(id); if(e) e.value = ''; });
  bIdPhoto = null; drawID();
  document.getElementById('known').innerHTML = '';
  const e = document.getElementById('b_client'); if(e) e.focus();
}

/* ---- фото удостоверения: камера или галерея ---- */
function drawID(){
  const p = document.getElementById('idPrev'), d = document.getElementById('idDrop');
  if(p) p.innerHTML = bIdPhoto ? `<img class="idsmall" src="${bIdPhoto}" data-on-click="viewID()">`
                               : '<span class="tiny" style="width:64px;display:block">нет фото</span>';
  if(d) d.innerHTML = bIdPhoto
    ? `<button class="btn danger sm" style="margin-top:9px" data-on-click="dropID()">Удалить фото удостоверения</button>` : '';
}
function pickID(inp){
  const f = inp.files && inp.files[0]; if(!f) return;
  readPhoto(f, data => { if(!data) return toast('Не удалось прочитать файл');
    bIdPhoto = data; drawID(); toast('Фото добавлено'); haptic(); }, 1200, 0.7);
  inp.value = '';
}
function dropID(){ bIdPhoto = null; drawID(); }
function viewID(){
  const el = document.querySelector('#idPrev img'); if(!el) return;
  const big = el.classList.toggle('idbig');
  el.classList.toggle('idsmall', !big);
  haptic();
}

/* Сдвигаем возврат вслед за выдачей, иначе календарь возврата открывается
   на старом месяце и легко выбрать 4 августа вместо 4 сентября. */
/* Прокат по умолчанию на два вечера: выдали 17-го — вернуть 19-го.
   Как только она сама поставит дату возврата, мы её больше не трогаем. */
function outChanged(){
  const o = val('b_out'), bk = val('b_back'), be = document.getElementById('b_back');
  if(o && be){
    if(!backTouched || !bk || bk <= o) be.value = addDays(o, 2);
  }
  checkClash();
}
function backChanged(){ backTouched = true; checkClash(); }
function checkClash(){
  const box = document.getElementById('clash'); if(!box) return;
  box.innerHTML = '';
  const o = val('b_out'), bk = val('b_back');
  if(!bDress || !o || !bk) return;
  if(bk < o){ box.innerHTML = '<div class="warn">Дата возврата раньше даты выдачи</div>'; return; }
  const c = findClash(bDress, o, bk, window._edit);
  if(c){ box.innerHTML = `<div class="warn"><b>Это платье уже занято на эти даты</b><br>${esc(c.clientName||'—')} · ${fmtDate(c.dateOut)} → ${fmtDate(c.dateBack)}</div>`; return; }
  /* показываем соседние брони — платье можно бронировать много раз на разные даты */
  const others = dressReservations(bDress).filter(x => x.id !== window._edit);
  if(others.length) box.innerHTML = `<div class="note">Другие брони этого платья:<br>` +
    others.map(x => `${fmtDate(x.dateOut)} → ${fmtDate(x.dateBack)} · ${esc(x.clientName||'—')}`).join('<br>') + '</div>';
}
function syncPay(){
  const box = document.getElementById('payHint'); if(!box) return;
  const price = num(val('b_price')), dep = num(val('b_dep'));
  const pe = document.getElementById('b_paid');
  const paid = pe ? num(pe.value) : (bDepPaid ? dep : 0);
  const left = Math.max(0, price - paid);
  box.innerHTML = !price ? ''
    : !bDepPaid ? `<div class="warn">Без задатка заказ не подтверждён — платье выдать нельзя</div>`
    : left === 0 ? `<div class="note">Оплачено полностью: ${azn(paid)} ₼</div>`
    : `<div class="note">Задаток ${azn(paid)} ₼ получен · остаток <b>${azn(left)} ₼</b>.
       Платье выдаётся только после полной оплаты.</div>`;
}
function saveBooking(id){
  const o = val('b_out'), bk = val('b_back');
  const name = val('b_client'), phone = val('b_phone');
  const price = num(val('b_price'));
  mark('b_client', !name); mark('b_phone', !phone); mark('b_price', price <= 0);
  if(!bDress) return toast('Выберите платье');
  if(!o || !bk) return toast('Укажите даты выдачи и возврата');
  if(bk < o) return toast('Дата возврата раньше даты выдачи');
  if(!name || !phone) return toast('Заполните имя и телефон');
  if(price <= 0) return toast('Цена должна быть больше нуля');
  if(findClash(bDress, o, bk, id)) return toast('Платье занято на эти даты');
  const old = id ? S.bookings.find(x => x.id === id) : null;
  const dep = Math.max(0, num(val('b_dep')));
  const pe = document.getElementById('b_paid');
  const paid = Math.max(0, pe ? num(pe.value) : (bDepPaid ? dep : 0));
  const dd = dressById(bDress);
  /* правка не должна терять отмену, удержанный задаток и прочие поля — дополняем старую запись */
  const rec = Object.assign({}, old || {}, { id: id || uid(), dressId: bDress, dateOut: o, dateBack: bk,
    clientName: name, clientPhone: phone, clientInsta: val('b_insta').replace(/^@/,''),
    clientId: ensureClient({ clientName:name, clientPhone:phone, clientInsta:val('b_insta') }),
    idPhoto: bIdPhoto ? 1 : 0,
    price, deposit: dep, depositPaid: bDepPaid,
    paidTotal: Math.min(paid, price),
    notes: val('b_notes'), migPaid: true,      /* учтён сразу, миграция его не тронет */
    /* новый заказ всегда бронь — выдать можно только после полной оплаты */
    status: old ? old.status : 'reserved',
    ownerFee: old && old.dressId === bDress && old.ownerFee != null ? old.ownerFee
      : (dd && dd.ownership === 'partner' ? num(dd.ownerFee) : 0) });
  const i = S.bookings.findIndex(x => x.id === id);
  const before = old ? num(old.paidTotal) : 0;
  if(i > -1) S.bookings[i] = rec; else S.bookings.push(rec);
  const delta = num(rec.paidTotal) - before;
  if(delta > 0) addPayment(rec, delta, before === 0 ? (delta >= num(rec.price) ? 'full' : 'deposit') : 'rest');
  if(delta < 0) addPayment(rec, delta, 'correction');   /* сумма уменьшена — журнал платежей должен совпадать */
  if(window._fromFit){
    const f = fitById(window._fromFit);
    /* Заказ создан — решение принято, в «Думают» ей больше не место. */
    if(f){ f.bookingId = rec.id; f.status = 'came'; }
    window._fromFit = null;
  }
  window._edit = null;
  setPhoto(idKey(rec.id), bIdPhoto).then(() => renderAll());
  const isNew = !id;
  save(); closeSheet(); renderAll(); haptic();
  if(isNew && cPhone(rec)) offerSend('Заказ создан',
    cName(rec) + ' · ' + fmtDate(rec.dateOut) + ' → ' + fmtDate(rec.dateBack),
    cPhone(rec), termsText(rec), 'Отправить условия');
  else toast('Сохранено');
}

function bookingSheet(id){
  const b = S.bookings.find(x => x.id === id); if(!b) return;
  const d = dressById(b.dressId), late = b.status === 'out' && b.dateBack < TODAY;
  const oc = ownerCut(b), left = balance(b), ps = payState(b);
  const paidPct = num(b.price) ? Math.min(100, num(b.paidTotal)/num(b.price)*100) : 0;
  const insta = cInsta(b);
  const wa = waNum(cPhone(b));
  openSheet(`
    <h3>${esc(cName(b))}</h3>
    <div style="margin:8px 0 15px">${late ? chip('late') : chip(b.status === 'returned' ? 'returned' : b.status)}</div>
    <div class="card" style="padding:2px 14px;margin-bottom:12px">
      <div class="row" ${d?`data-on-click="jumpDress(a0)" data-a0="${esc(d.id)}"`:''}>${thumb(d)}
        <div class="grow"><div class="nm">${esc(d?d.name:'—')}</div>
        <div class="code">${esc(d&&d.code?d.code:'')}${d&&d.size?(d.code?' · ':'')+esc(d.size):''}</div></div></div></div>
    <div class="card">
      <div class="kv"><span>Выдача</span><span class="v" style="font-size:15px">${fmtLong(b.dateOut)}</span></div>
      <div class="kv"><span>Возврат</span><span class="v" style="font-size:15px;${late?'color:var(--alert)':''}">${fmtLong(b.dateBack)}</span></div>
      <div class="kv"><span>Цена</span><span class="v">${azn(b.price)} ₼</span></div>
      <div class="kv"><span>Задаток ${azn(b.deposit)} ₼</span><span class="v" style="font-size:15px;color:${b.depositPaid?'var(--sage)':'var(--alert)'}">${b.depositPaid?'получен':'не получен'}</span></div>
      <div class="kv"><span>Оплачено</span><span class="v" style="color:${ps==='full'?'var(--sage)':'var(--chalk)'}">${azn(b.paidTotal)} ₼</span></div>
      ${left>0?`<div class="kv"><span>Остаток</span><span class="v" style="color:var(--alert)">${azn(left)} ₼</span></div>`:''}
      <div class="paybar"><i style="width:${paidPct.toFixed(0)}%;background:${ps==='full'?'var(--sage)':'var(--brass)'}"></i><i style="flex:1;background:var(--ink3)"></i></div>
      ${oc>0?`<div style="margin-top:12px">
        <div class="kv"><span>Владельцу платья</span><span class="v" style="color:var(--rose)">−${azn(oc)} ₼</span></div>
        <div class="kv"><span>Мне</span><span class="v" style="color:var(--sage)">${azn(myCut(b))} ₼</span></div></div>`:''}
    </div>
    <div class="contact">
      ${cPhone(b)?`<a href="tel:${esc(cPhone(b))}"><svg viewBox="0 0 24 24" fill="none" stroke="#3E7A50" stroke-width="1.8" stroke-linecap="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .3 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.2a2 2 0 0 1 2.1-.5c.9.4 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg><span>Звонок</span></a>`:''}
      ${wa?`<a href="https://wa.me/${wa}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" fill="#25D366"><path d="M12 2a10 10 0 0 0-8.6 15L2 22l5.2-1.4A10 10 0 1 0 12 2zm5.8 14.2c-.2.7-1.4 1.3-2 1.4-.5.1-1.2.1-1.9-.1-.4-.1-1-.3-1.8-.6-3.1-1.3-5.1-4.4-5.3-4.6-.1-.2-1.2-1.6-1.2-3 0-1.4.7-2.1 1-2.4.2-.3.6-.4.8-.4h.6c.2 0 .4 0 .7.5l.9 2.1c.1.2.1.4 0 .6l-.4.5-.3.4c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.1 1 2.1 1.3 2.4 1.4.3.1.5.1.6-.1l.9-1c.2-.2.4-.2.6-.1l2 1c.3.1.5.2.5.3.1.2.1.7-.1 1.4z"/></svg><span>WhatsApp</span></a>`:''}
      ${insta?`<a href="https://instagram.com/${encodeURIComponent(insta)}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" fill="none" stroke="#D98E9E" stroke-width="1.7"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="#D98E9E" stroke="none"/></svg><span>@${esc(insta.slice(0,9))}</span></a>`:''}
    </div>
    ${idPhotoOf(b)?`<div class="card tight">
      <div style="display:flex;align-items:center;gap:12px">
        <img id="idThumb" src="${idPhotoOf(b)}" class="idsmall" data-on-click="toggleID()">
        <div class="grow"><div class="lbl">Удостоверение личности</div>
        <div class="tiny" style="margin-top:3px" id="idHint">нажмите, чтобы увеличить</div></div>
      </div></div>`:''}
    ${b.notes?`<div class="card tight"><div class="lbl">Заметки</div><div style="margin-top:5px;font-size:14.5px">${esc(b.notes)}</div></div>`:''}
    ${b.status !== 'cancelled' && !b.depositPaid?`<button class="btn" data-on-click="paySheet(a0,'deposit')" data-a0="${esc(id)}">Задаток получен</button><div style="height:9px"></div>`:''}
    ${b.status !== 'cancelled' && left>0&&b.depositPaid?`<button class="btn" data-on-click="paySheet(a0,'rest')" data-a0="${esc(id)}">Принять оплату · осталось ${azn(left)} ₼</button><div style="height:9px"></div>`:''}
    ${b.status==='reserved' ? (canHandOut(b)
        ? `<button class="btn go" data-on-click="markOut(a0)" data-a0="${esc(id)}">Выдать клиенту</button><div style="height:9px"></div>`
        : `<button class="btn blocked" disabled>Выдать клиенту</button>
           <div class="hint">${handOutBlock(b)}</div>`) : ''}
    ${b.status==='out' ? (canTakeBack(b)
        ? `<button class="btn go" data-on-click="markReturned(a0)" data-a0="${esc(id)}">Принять возврат</button><div style="height:9px"></div>`
        : `<button class="btn blocked" disabled>Принять возврат</button>
           <div class="hint">Остаток ${azn(left)} ₼ не оплачен — примите оплату перед возвратом</div>`) : ''}
    ${b.status === 'reserved'
      ? `<button class="btn danger" data-on-click="closeSheet();cancelForm(a0)" data-a0="${esc(id)}">Отменить заказ</button><div style="height:9px"></div>` : ''}
    ${b.status === 'cancelled' && num(b.keptAmount)
      ? `<div class="note">Задаток ${azn(b.keptAmount)} ₼ остался вам · отменён ${fmtDate(b.cancelDate)}</div>` : ''}
    ${b.status === 'cancelled' && !num(b.keptAmount)
      ? `<div class="note">Отменён ${fmtDate(b.cancelDate)} · деньги возвращены</div>` : ''}
    <div class="btnrow">
      ${b.status !== 'cancelled' ? `<button class="btn ghost" data-on-click="closeSheet();bookingForm(a0)" data-a0="${esc(id)}">Изменить</button>` : ''}
      <button class="btn danger" data-on-click="delBooking(a0)" data-a0="${esc(id)}">Удалить</button></div>`);
}
/* Разворачивается на месте, а не в новой вкладке — иначе некуда нажать, чтобы свернуть. */
function toggleID(){
  const el = document.getElementById('idThumb'), h = document.getElementById('idHint');
  if(!el) return;
  const big = el.classList.toggle('idbig');
  el.classList.toggle('idsmall', !big);
  if(h) h.textContent = big ? 'нажмите, чтобы свернуть' : 'нажмите, чтобы увеличить';
  haptic();
}
const upd = (id, fn) => { const b = S.bookings.find(x => x.id === id); if(!b) return;
  fn(b); save(); closeSheet(); renderAll(); toast('Сохранено'); haptic(); };
/* Пока задатка не было, даты мог занять кто-то другой — проверяем перед подтверждением. */
function takeDeposit(id){
  const b = S.bookings.find(x => x.id === id); if(!b) return;
  const c = findClash(b.dressId, b.dateOut, b.dateBack, b.id);
  if(c) return toast('Эти даты уже заняты: ' + cName(c) + ' · ' + fmtDate(c.dateOut), 4200);
  _takeDeposit(id);
}
const _takeDeposit = id => upd(id, b => {
  const was = num(b.paidTotal), now = Math.max(was, num(b.deposit));
  b.depositPaid = true; b.paidTotal = now;
  addPayment(b, now - was, 'deposit');
});
const payFull = id => upd(id, b => {
  const add = num(b.price) - num(b.paidTotal);
  b.paidTotal = num(b.price); b.depositPaid = true;
  addPayment(b, add, was0(b) ? 'full' : 'rest');
});
const was0 = b => !S.payments.some(p => p.bookingId === b.id);
/* Окно оплаты: сумма (можно часть) и настоящая дата — чтобы деньги попадали в правильный месяц */
function paySheet(id, kind){
  const b = S.bookings.find(x => x.id === id); if(!b) return;
  if(kind === 'deposit'){
    const c = findClash(b.dressId, b.dateOut, b.dateBack, b.id);
    if(c) return toast('Эти даты уже заняты: ' + cName(c) + ' · ' + fmtDate(c.dateOut), 4200);
  }
  const left = balance(b);
  const def = kind === 'deposit' ? Math.min(left, Math.max(num(b.deposit) - num(b.paidTotal), 0) || num(b.deposit)) : left;
  closeSheet();
  setTimeout(() => openSheet(`
    <h3>${kind === 'deposit' ? 'Задаток' : 'Оплата'}</h3><div style="height:10px"></div>
    <div class="note">${esc(cName(b))} · цена ${azn(b.price)} ₼ · уже оплачено ${azn(b.paidTotal)} ₼ · осталось ${azn(left)} ₼</div>
    <div class="two">
      <div class="field"><label>Сумма, ₼ <i>*</i></label><input id="p_amt" type="number" inputmode="decimal" value="${nv(def)}"></div>
      <div class="field"><label>Дата получения</label><input id="p_date" type="date" value="${TODAY}" max="${TODAY}"></div></div>
    <div class="savebar"><button class="btn" data-on-click="savePay(a0,a1)" data-a0="${esc(id)}" data-a1="${esc(kind)}">Сохранить</button></div>
    <div style="height:9px"></div><button class="btn ghost" data-on-click="closeSheet()">Отмена</button>`), 280);
}
function savePay(id, kind){
  const b = S.bookings.find(x => x.id === id); if(!b) return;
  const amt = num(val('p_amt')), date = val('p_date') || TODAY;
  if(amt <= 0) return toast('Введите сумму');
  if(date > TODAY) return toast('Дата не может быть в будущем');
  const add = Math.min(amt, Math.max(0, num(b.price) - num(b.paidTotal)));
  if(add <= 0) return toast('Заказ уже оплачен полностью');
  const first = was0(b);
  b.paidTotal = num(b.paidTotal) + add; b.depositPaid = true;
  const kindNow = kind === 'deposit' ? 'deposit' : (num(b.paidTotal) >= num(b.price) && first ? 'full' : first ? 'deposit' : 'rest');
  addPayment(b, add, kindNow, date);
  save(); closeSheet(); renderAll(); haptic();
  toast(add < amt ? 'Записано ' + azn(add) + ' ₼ (больше цены принять нельзя)' : 'Оплата записана', 3000);
}
/* «Отменить» на несколько секунд после выдачи и возврата */
function undoToast(msg, revert){
  let el = document.getElementById('undoBar');
  if(!el){
    el = document.createElement('div'); el.id = 'undoBar';
    el.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(86px + env(safe-area-inset-bottom));z-index:60;background:#231315;color:#FFFAF8;border-radius:14px;padding:6px 8px 6px 16px;display:flex;align-items:center;gap:10px;font-size:15px;box-shadow:0 6px 20px rgba(0,0,0,.25)';
    document.body.appendChild(el);
  }
  el.innerHTML = '<span style="flex:1">' + esc(msg) + '</span><button style="background:none;border:0;color:#F0C987;font-weight:700;font-size:15px;min-height:44px;padding:0 10px">Отменить</button>';
  el.style.display = 'flex';
  el.querySelector('button').onclick = () => { revert(); save(); renderAll(); el.style.display = 'none'; toast('Отменено'); haptic(); };
  clearTimeout(window._undoT); window._undoT = setTimeout(() => { el.style.display = 'none'; }, 6000);
}

/* ПРАВИЛО 1: без задатка платье из дома не уходит */
function markOut(id){
  const b = S.bookings.find(x => x.id === id); if(!b) return;
  /* выдать можно только бронь: завершённый или отменённый заказ переоткрывать нельзя */
  if(b.status !== 'reserved') return toast('Этот заказ уже не в брони');
  if(!b.depositPaid) return toast('Нельзя выдать без задатка');
  if(balance(b) > 0) return toast('Сначала примите остаток ' + azn(balance(b)) + ' ₼');
  const h = heldBy(b);
  if(h) return toast('Платье ещё у ' + (h.clientName || 'другой клиентки'), 3200);
  b.status = 'out'; save(); closeSheet(); renderAll(); haptic();
  undoToast('Выдано: ' + cName(b), () => { b.status = 'reserved'; });
}
/* ПРАВИЛО 2: возврат принимается только после полной оплаты */
function markReturned(id){
  const b = S.bookings.find(x => x.id === id); if(!b) return;
  if(b.status !== 'out') return toast('Платье не выдано');
  if(!canTakeBack(b)) return toast('Сначала примите остаток ' + azn(balance(b)) + ' ₼');
  b.status = 'returned';
  save(); closeSheet(); renderAll(); haptic();
  undoToast('Платье принято: ' + cName(b), () => { b.status = 'out'; });
}
function delBooking(id){
  const pays = S.payments.filter(p => p.bookingId === id);
  if(!confirm(pays.length
    ? 'Удалить заказ и ' + pays.length + ' ' + plural(pays.length,'платёж','платежа','платежей') + '?\nДеньги уйдут из аналитики.'
    : 'Удалить заказ?')) return;
  setPhoto(idKey(id), null);
  S.payments = S.payments.filter(p => p.bookingId !== id);   /* иначе в аналитике остаются деньги от несуществующего заказа */
  S.fittings.forEach(f => { if(f.bookingId === id) f.bookingId = null; });  /* примерка снова становится видимой */
  S.bookings = S.bookings.filter(x => x.id !== id);
  save(); closeSheet(); renderAll(); toast('Удалено');
}

/* ---------------- ИСТОРИЯ РАСХОДОВ ПО КАТЕГОРИИ ---------------- */
function expHistory(cat){
  const r = rangeFor(period);
  const list = S.expenses.filter(e => e.cat === cat && expIn(e, r) > 0)
                         .sort((a,b) => b.date.localeCompare(a.date));
  const total = list.reduce((s,e) => s + expIn(e, r), 0);
  const bs = buckets(r).length || 1;
  openSheet(`
    <h3>${L[cat]}</h3>
    <div class="tiny" style="margin:6px 0 14px">${period === 'custom'
      ? fmtLong(customR[0]) + ' — ' + fmtLong(customR[1]) : PERIODS[period]}</div>
    <div class="card">
      <div class="kv"><span>Всего за период</span><span class="v" style="color:var(--rose)">${azn(total)} ₼</span></div>
      <div class="kv"><span>Операций</span><span class="v">${list.length}</span></div>
      ${list.length ? `<div class="kv"><span>В среднем за ${bucketWord(r).replace('по ','').replace('дням','день').replace('неделям','неделю').replace('месяцам','месяц')}</span><span class="v">${azn(total/bs)} ₼</span></div>` : ''}
    </div>
    ${list.length
      ? `<div class="sect"><h2>Операции</h2></div><div class="card" style="padding:2px 14px">` +
        list.map(e => `<div class="row" data-on-click="closeSheet();setTimeout(()=>expenseForm(a0),260)" data-a0="${esc(e.id)}">
          <div class="grow"><div class="nm" style="font-size:14.5px">${azn(e.amount)} ₼</div>
          <div class="tiny">${e.dateTo ? fmtDate(e.date) + ' → ' + fmtDate(e.dateTo) + ' · по ' + azn(expPerDay(e)) + ' ₼/день' : fmtLong(e.date)}${e.note ? ' · ' + esc(e.note) : ''}</div></div>
          <span class="tiny" style="color:var(--brass)">изменить ▸</span></div>`).join('') + '</div>'
      : `<div class="empty"><div class="t">За этот период пусто</div>
         <div class="s">Расходы этой категории здесь появятся.</div></div>`}
    <button class="btn" data-on-click="closeSheet();setTimeout(()=>expenseForm(),260)">Добавить расход</button>
    <div style="height:9px"></div>
    <button class="btn ghost" data-on-click="closeSheet()">Закрыть</button>`);
}

/* ---------------- ПЕРИОД ДЛЯ АНАЛИТИКИ ---------------- */
function rangeForm(){
  openSheet(`
    <h3>Свой период</h3>
    <div class="tiny" style="margin:6px 0 15px">Сравнение будет с таким же по длине отрезком до него.</div>
    <div class="two">
      <div class="field"><label>С</label><input id="r_from" type="date" value="${customR[0]}" data-on-change="hintRange()"></div>
      <div class="field"><label>По</label><input id="r_to" type="date" value="${customR[1]}" data-on-change="hintRange()"></div></div>
    <div class="lbl" style="margin-bottom:8px">Быстрый выбор</div>
    <div class="pick" style="margin-bottom:16px">
      <button class="p" data-on-click="quickR(7)">7 дней</button>
      <button class="p" data-on-click="quickR(30)">30 дней</button>
      <button class="p" data-on-click="quickR(90)">90 дней</button>
      <button class="p" data-on-click="quickR(180)">Полгода</button>
      <button class="p" data-on-click="prevMonthR()">Прошлый месяц</button>
      <button class="p" data-on-click="thisYearR()">Этот год</button>
      <button class="p" data-on-click="seasonR()">Сезон свадеб</button>
    </div>
    <div id="rHint"></div>
    <button class="btn" data-on-click="applyRange()">Показать</button>
    <div style="height:9px"></div>
    <button class="btn ghost" data-on-click="closeSheet()">Отмена</button>`);
  hintRange();
}
function setR(from, to){
  const a = document.getElementById('r_from'), b = document.getElementById('r_to');
  if(a) a.value = from; if(b) b.value = to; hintRange();
}
const quickR = n => setR(addDays(TODAY, -(n-1)), TODAY);
function prevMonthR(){ const d = new Date(); d.setDate(1); d.setMonth(d.getMonth()-1);
  const m = ym(iso(d)); const last = addDays(ym(iso(new Date(d.getFullYear(), d.getMonth()+1, 1))) + '-01', -1);
  setR(m + '-01', last); }
function thisYearR(){ setR(TODAY.slice(0,4) + '-01-01', TODAY); }
/* свадебный сезон в Азербайджане — с мая по октябрь */
function seasonR(){ const y = TODAY.slice(0,4); setR(y + '-05-01', y + '-10-31'); }
function hintRange(){
  const box = document.getElementById('rHint'); if(!box) return;
  const f = val('r_from'), t = val('r_to');
  if(!f || !t){ box.innerHTML = ''; return; }
  if(t < f){ box.innerHTML = '<div class="warn">Конечная дата раньше начальной</div>'; return; }
  const n = diffDays(f, t) + 1;
  box.innerHTML = `<div class="note">${n} ${plural(n,'день','дня','дней')} · ${fmtLong(f)} — ${fmtLong(t)}</div>`;
}
function applyRange(){
  const f = val('r_from'), t = val('r_to');
  if(!f || !t) return toast('Укажите обе даты');
  if(t < f) return toast('Конечная дата раньше начальной');
  customR = [f, t]; period = 'custom';
  closeSheet(); go('money'); toast('Период применён'); haptic();
}

/* ---------------- РАСХОДЫ ---------------- */
function expenseForm(id){
  const e = id ? S.expenses.find(x => x.id === id) : null;
  if(e && e.auto) return toast('Эта строка обновляется автоматически из рекламного кабинета Meta', 3500);
  openSheet(`
    <h3>${e ? 'Изменить расход' : 'Новый расход'}</h3><div style="height:14px"></div>
    <div class="field"><label>Категория</label><select id="e_cat">
      ${['ads','mat','other'].map(c=>`<option value="${c}" ${e&&e.cat===c?'selected':''}>${L[c]}</option>`).join('')}
    </select></div>
    <div class="tiny" style="margin:-6px 0 12px;line-height:1.45">Реклама в Instagram (Meta) записывается сама — сюда только другая реклама (блогеры и т.п.).</div>
    <div class="two">
      <div class="field"><label>Сумма, ₼ <i>*</i></label><input id="e_amt" type="number" inputmode="decimal" value="${e?nv(e.amount):''}" placeholder="400" data-on-input="expHint()"></div>
      <div class="field"><label>Дата <i>*</i></label><input id="e_date" type="date" value="${e?e.date:TODAY}" data-on-change="expHint()"></div></div>
    <div class="field"><label>По какое число <span class="tiny" style="text-transform:none;letter-spacing:0">— если реклама шла несколько дней</span></label>
      <input id="e_to" type="date" value="${e&&e.dateTo?e.dateTo:''}" data-on-change="expHint()"></div>
    <div id="expHintBox"></div>
    <div class="field"><label>Заметка</label><input id="e_note" value="${esc(e?e.note:'')}"></div>
    <button class="btn" data-on-click="saveExpense(a0||null)" data-a0="${esc(id||'')}">Сохранить</button><div style="height:9px"></div>
    ${id?`<button class="btn danger" data-on-click="delExpense(a0)" data-a0="${esc(id)}">Удалить</button>`
        :`<button class="btn ghost" data-on-click="closeSheet()">Отмена</button>`}`);
}
/* Реклама в Instagram идёт несколько дней, поэтому сумма размазывается
   по дням поровну — иначе весь бюджет падает в один день и график врёт. */
function expDays(e){ return e.dateTo ? Math.max(1, diffDays(e.date, e.dateTo) + 1) : 1; }
function expPerDay(e){ return num(e.amount) / expDays(e); }
/* сколько из этого расхода попадает в заданный период */
function expIn(e, r){
  if(!e.dateTo) return inRange(e.date, r) ? num(e.amount) : 0;
  const from = e.date > r[0] ? e.date : r[0];
  const to   = e.dateTo < r[1] ? e.dateTo : r[1];
  if(to < from) return 0;
  return expPerDay(e) * (diffDays(from, to) + 1);
}
function expHint(){
  const box = document.getElementById('expHintBox'); if(!box) return;
  const a = num(val('e_amt')), from = val('e_date'), to = val('e_to');
  if(!a || !from || !to){ box.innerHTML = ''; return; }
  if(to < from){ box.innerHTML = '<div class="warn">Конечная дата раньше начальной</div>'; return; }
  const n = diffDays(from, to) + 1;
  box.innerHTML = `<div class="note">${n} ${plural(n,'день','дня','дней')} · по ${azn(a/n)} ₼ в день</div>`;
}
function saveExpense(id){
  const a = num(val('e_amt')); mark('e_amt', a <= 0);
  if(a <= 0) return toast('Сумма должна быть больше нуля');
  const from = val('e_date') || TODAY;
  let to = val('e_to') || '';
  if(to && to < from) return toast('Конечная дата раньше начальной');
  const rec = { id: id || uid(), cat: val('e_cat'), amount: a, date: from, dateTo: to || null, note: val('e_note') };
  const i = S.expenses.findIndex(x => x.id === id);
  if(i > -1) S.expenses[i] = rec; else S.expenses.push(rec);
  save(); closeSheet(); renderAll(); toast('Сохранено'); haptic();
}
function delExpense(id){ if(!confirm('Удалить этот расход?')) return;
  S.expenses = S.expenses.filter(x => x.id !== id);
  save(); closeSheet(); renderAll(); toast('Удалено'); }

/* ---------------- НАСТРОЙКИ ---------------- */
function openSettings(){
  setTimeout(() => {   /* защищает ли iPhone память приложения от автоочистки */
    const el = document.getElementById('persistInfo');
    if(el && navigator.storage && navigator.storage.persisted)
      navigator.storage.persisted().then(p => { el.innerHTML = '<br>Защита памяти от автоочистки: <b>' + (p ? 'включена' : 'нет') + '</b>.'; }).catch(() => {});
  }, 50);
  const kb = (new Blob([JSON.stringify(S)]).size / 1024).toFixed(0);
  const ph = Object.keys(PH).length;
  const mb = (Object.values(PH).reduce((s,v) => s + v.length, 0) / 1048576).toFixed(1);
  openSheet(`
    <h3>Резервная копия</h3>
    <div class="note">${typeof Cloud !== 'undefined' && Cloud.connected()
      ? `Данные хранятся на этом телефоне, а копия сама уходит в облако (см. «Облако» ниже).<br><br>
      <b>Файл-копию всё равно полезно иногда сохранять себе в WhatsApp.</b>`
      : `Данные хранятся только на этом телефоне — не в iCloud.
      Если очистить Safari или потерять телефон, восстановить их можно только из копии.<br><br>
      <b>Раз в месяц сохраняйте копию и отправляйте себе в WhatsApp.</b>`}</div>
    <button class="btn" data-on-click="exportData()">Сохранить в файл</button><div style="height:9px"></div>
    <label class="btn ghost" style="display:block">Восстановить из файла
      <input type="file" accept="application/json,.json" style="display:none" data-on-change="importData(this)"></label>
    ${typeof Cloud !== 'undefined' ? Cloud.settingsHTML() : ''}
    <div class="sect"><h2>Для сообщений клиенткам</h2></div>
    <div class="field"><label>Адрес</label>
      <textarea id="st_addr" data-on-change="S.settings.address=this.value.trim()||ADDR_DEFAULT;save()">${esc(S.settings.address||ADDR_DEFAULT)}</textarea></div>
    <div class="field"><label>Кэшбэк за фото со свадьбы, ₼</label>
      <input id="st_cb" type="number" inputmode="decimal" value="${num(S.settings.cashback)||15}"
             data-on-change="S.settings.cashback=Math.max(0,num(this.value));save()"></div>
    ${archiveHTML()}
    <div class="sect"><h2>Место</h2></div>
    <div class="card">
      <div class="kv"><span>Записи</span><span class="v" style="font-size:15px">${kb} КБ</span></div>
      <div class="kv"><span>Фотографии</span><span class="v" style="font-size:15px">${ph} шт · ${mb} МБ</span></div>
      <div class="kv"><span>Хранилище фото</span><span class="v" style="font-size:15px;color:${DB_OK?'var(--sage)':'var(--alert)'}">${DB_OK?'в порядке':'недоступно'}</span></div>
    </div>
    <div class="tiny" style="margin-top:-4px;line-height:1.45">Фотографии лежат отдельно и места хватит на тысячи снимков.
      Не удаляйте иконку приложения с экрана: вместе с ней iPhone стирает данные на телефоне (копия в облаке останется).
      <span id="persistInfo"></span></div>
    <div style="height:22px"></div>
    <button class="btn danger" data-on-click="resetAll()">Удалить все данные</button><div style="height:9px"></div>
    <button class="btn ghost" data-on-click="closeSheet()">Закрыть</button>
    <div class="tiny" style="text-align:center;margin-top:16px;font-family:var(--mono)">Версия ${VERSION}</div>`);
}

function archiveHTML(){
  const A = S.archive || { bookings: [], fittings: [] };
  const rows = A.bookings.map(b => ({ kind: 'b', id: b.id, d: b.dateOut, t: cName(b) + ' · ' + ((dressById(b.dressId) || {}).name || ''), why: b.why }))
    .concat(A.fittings.map(f => ({ kind: 'f', id: f.id, d: f.date, t: (f.clientName || '—') + ' · примерка', why: f.why })))
    .sort((a, b) => (b.d || '').localeCompare(a.d || '')).slice(0, 30);
  if(!rows.length) return '';
  return `<div class="sect"><h2>Архив · ${A.bookings.length + A.fittings.length}</h2></div>
    <div class="card" style="padding:4px 14px">${rows.map(r => `<div class="kv"><span>${fmtDate(r.d)} · ${esc(r.t)}<br><span class="tiny">${esc(r.why || '')}</span></span>
      <button class="fbtn" data-on-click="restoreArchived(a0,a1)" data-a0="${esc(r.kind)}" data-a1="${esc(r.id)}">Вернуть</button></div>`).join('')}</div>
    <div class="tiny" style="margin-top:-4px;line-height:1.45">Сюда автоматически убираются брони без задатка с прошедшей датой и «Думает» старше недели. Ничего не удаляется.</div>`;
}
function restoreArchived(kind, id){
  const A = S.archive; if(!A) return;
  if(kind === 'b'){
    const b = A.bookings.find(x => x.id === id); if(!b) return;
    A.bookings = A.bookings.filter(x => x.id !== id);
    delete b.archivedAt; delete b.why; b.keep = true; S.bookings.push(b);
    A.payments.filter(p => p.bookingId === id).forEach(p => { delete p.archivedAt; S.payments.push(p); });
    A.payments = A.payments.filter(p => p.bookingId !== id);
  } else {
    const f = A.fittings.find(x => x.id === id); if(!f) return;
    A.fittings = A.fittings.filter(x => x.id !== id);
    delete f.archivedAt; delete f.why; f.keep = true; S.fittings.push(f);
  }
  save(); openSettings(); renderAll(); toast('Возвращено'); haptic();
}
function exportData(){
  /* фото лежат отдельно — в копию их надо вложить, иначе она бесполезна */
  const snap = JSON.parse(JSON.stringify(S));
  snap.dresses.forEach(d => { if(d.photo) d.photo = PH[dressKey(d.id)] || 0; });
  snap.bookings.forEach(b => { if(b.idPhoto) b.idPhoto = PH[idKey(b.id)] || 0; });
  const name = 'sakine-couture-' + TODAY + '.json';
  const blob = new Blob([JSON.stringify(snap)], { type:'application/json' });
  const file = new File([blob], name, { type:'application/json' });
  if(navigator.canShare && navigator.canShare({ files:[file] })){
    navigator.share({ files:[file], title:name }).then(() => toast('Копия готова')).catch(() => {});
    return;
  }
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 800);
  toast('Копия готова');
}
function importData(inp){
  const f = inp.files && inp.files[0]; if(!f) return;
  if(!confirm('Заменить все данные на телефоне данными из файла «' + f.name + '»?')){ inp.value = ''; return; }
  const fr = new FileReader();
  fr.onload = () => {
    try{
      const d = JSON.parse(fr.result);
      if(!d || !Array.isArray(d.dresses)) throw 0;
      S = Object.assign(JSON.parse(JSON.stringify(BLANK)), d,
        { settings: Object.assign({}, BLANK.settings, d.settings || {}) });
      if(!Array.isArray(S.clients)) S.clients = [];
      if(!Array.isArray(S.payments)) S.payments = [];
      if(!Array.isArray(S.fittings)) S.fittings = [];
      buildClients(S);
      S.dresses.forEach(x => { if(x.deposit === undefined) x.deposit = 20;
                               if(x.keepPct === undefined) x.keepPct = 50;
      /* переводим старый процент в фиксированную сумму — её потом можно поправить */
      if(x.ownerFee === undefined)
        x.ownerFee = x.ownership === 'partner'
          ? Math.round(num(x.rentPrice) * (100 - num(x.keepPct || 50)) / 100) : 0;
                               if(x.active === undefined) x.active = true; });
      LOAD_FAILED = false;           /* файл прочитан целиком — снова можно сохранять */
      const bn = document.getElementById('loadFailBanner'); if(bn) bn.remove();
      save(); closeSheet(); renderAll();
      migratePhotos().then(() => { renderAll(); toast('Восстановлено'); });
    }catch(e){ toast('Не удалось прочитать файл'); }
  };
  fr.onerror = () => toast('Не удалось прочитать файл');
  fr.readAsText(f);
}
function resetAll(){
  if(!confirm('Удалить всё? Данные не восстановить без резервной копии.')) return;
  Object.keys(PH).forEach(k => setPhoto(k, null));
  S = JSON.parse(JSON.stringify(BLANK));
  save(); closeSheet(); renderAll(); toast('Удалено');
}

/* ---------------- СТАРТ ---------------- */
if(!S.archive) S.archive = { bookings: [], fittings: [], payments: [] };
migratePayments();
buildClients(S);                 /* здесь ckey/uid/TODAY уже существуют */
/* Бронь без задатка, у которой прошла дата выдачи, — это не заказ, а забытое намерение.
   Убираем сами, но только если по ней не проходило денег. */
(function(){
  const msg = [];

  /* Бронь без задатка с прошедшей датой — не заказ, а забытое намерение.
     Убираем сама, но только если по ней не проходило денег. */
  const dead = S.bookings.filter(b => b.status === 'reserved' && !b.depositPaid && !b.keep &&
    b.dateOut < TODAY && !S.payments.some(p => p.bookingId === b.id) && !num(b.paidTotal));
  if(dead.length){
    const ids = new Set(dead.map(b => b.id));
    S.bookings = S.bookings.filter(b => !ids.has(b.id));
    /* не удаляем, а убираем в архив (Настройки → Архив) — фото удостоверения остаётся при нём */
    dead.forEach(b => S.archive.bookings.push(Object.assign({}, b, { archivedAt: TODAY, why: 'бронь без задатка, дата прошла' })));
    msg.push(dead.length + ' ' + plural(dead.length,'бронь','брони','броней') + ' без задатка');
  }

  /* Платежи без заказа — след старой версии, где удаление заказа их оставляло.
     По нынешнему правилу денег без заказа не бывает. */
  const orphan = S.payments.filter(p => p.bookingId && !S.bookings.some(b => b.id === p.bookingId));
  if(orphan.length){
    const oids = new Set(orphan.map(p => p.id));
    S.payments = S.payments.filter(p => !oids.has(p.id));
    orphan.forEach(p => S.archive.payments.push(Object.assign({}, p, { archivedAt: TODAY })));
    msg.push(orphan.length + ' ' + plural(orphan.length,'платёж','платежа','платежей') + ' от удалённых заказов');
  }

  /* «Думает» дольше недели — решение так и не пришло. */
  const stale = S.fittings.filter(f => f.status === 'thinking' && !f.bookingId && !f.keep &&
    diffDays(f.date, TODAY) > 7);
  if(stale.length){
    const ids = new Set(stale.map(f => f.id));
    S.fittings = S.fittings.filter(f => !ids.has(f.id));
    stale.forEach(f => S.archive.fittings.push(Object.assign({}, f, { archivedAt: TODAY, why: '«Думает» больше недели' })));
    msg.push(stale.length + ' ' + plural(stale.length,'примерка','примерки','примерок') + ' из «Думают»');
  }

  if(!msg.length) return;
  save();
  setTimeout(() => toast('В архив: ' + msg.join(' и ') + ' (Настройки → Архив)', 5000), 900);
})();
/* возвращаемся туда, где она была: после ухода в WhatsApp iOS может перезапустить приложение */
/* Всегда открываемся на главной. Вкладку внутри неё помним:
   после ухода в WhatsApp приложение может перезапуститься, и терять
   список примерок посреди работы не хочется. */
(function(){
  try{
    const v = (localStorage.getItem('atelier.view') || '').split('|');
    if(v[1] === 'fit' || v[1] === 'ord') homeTab = v[1];
  }catch(e){}
  renderAll(); go('today');
})();
window.PHOTOS_READY = initPhotos().then(() => renderAll()).catch(() => renderAll());
/* Удостоверения не храним вечно: через 60 дней после возврата фото удаляется (и с телефона, и из облака) */
const ID_KEEP_DAYS = 60;
window.PHOTOS_READY.then(() => {
  if(LOAD_FAILED || !DB_OK) return;
  const lim = addDays(TODAY, -ID_KEEP_DAYS); let n = 0;
  const drop = b => { setPhoto(idKey(b.id), null); b.idPhoto = 0; b.idPhotoRemoved = TODAY; n++; };
  S.bookings.forEach(b => { if(b.status === 'returned' && b.idPhoto && b.dateBack && b.dateBack < lim) drop(b); });
  ((S.archive && S.archive.bookings) || []).forEach(b => { if(b.idPhoto && b.archivedAt && b.archivedAt < lim) drop(b); });
  if(n){ save(); renderAll(); }
});
/* iOS может выгрузить приложение, пока открыт WhatsApp — пишем на диск заранее */
document.addEventListener('visibilitychange', () => {
  if(document.hidden) return save();
  if(iso() !== TODAY){ save(); location.reload(); }       /* наступил новый день — списки «сегодня» должны обновиться */
});
/* красная полоса, если данные не прочитались: редактировать нельзя, пока не восстановлена копия */
if(LOAD_FAILED){
  const bn = document.createElement('div'); bn.id = 'loadFailBanner';
  bn.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:99;background:#A62A1F;color:#fff;padding:calc(10px + env(safe-area-inset-top)) 14px 10px;font-size:14.5px;line-height:1.4';
  bn.innerHTML = '<b>Данные не прочитались.</b> Изменения НЕ сохраняются. Откройте Настройки → «Восстановить из облака» или «Восстановить из файла». ' +
    '<button data-on-click="downloadCorrupt()" style="margin-top:6px;background:#fff;color:#A62A1F;border:0;border-radius:10px;padding:8px 12px;font-weight:700;min-height:40px">Скачать нечитаемые данные</button>';
  document.body.appendChild(bn);
}
function downloadCorrupt(){
  let r = ''; try{ r = localStorage.getItem(KEY + '.corrupt') || localStorage.getItem(KEY) || ''; }catch(e){}
  const url = URL.createObjectURL(new Blob([r], { type: 'text/plain' })), a = document.createElement('a');
  a.href = url; a.download = 'sakine-unreadable-' + TODAY + '.txt'; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 800);
}
window.addEventListener('pagehide', () => save());
if('serviceWorker' in navigator)
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
/* ---------- 7. ОБЛАКО (Netlify) ----------
   Копия всех данных (записи + все фото, включая удостоверения) в облаке.
   - отправляется сама после каждого сохранения, в фоне, приложение не ждёт;
   - нет интернета — ждёт и досылает, когда связь появится (и при следующем открытии);
   - если данные на телефоне не прочитались (LOAD_FAILED) или пусты — облако не трогаем;
   - каждая фотография отправляется один раз, дальше только список «какое фото где».
   Ключи atelier.v2 и atelier-photos не меняются. */
const Cloud = (() => {
  const K_KEY = 'atelier.cloud.key', K_ST = 'atelier.cloud.status', K_SENT = 'atelier.cloud.sent';
  const RETRY = [5, 15, 60, 300];                 /* секунды между попытками */
  const lsGet = k => { try{ return localStorage.getItem(k); }catch(e){ return null; } };
  const lsSet = (k, v) => { try{ if(v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); }catch(e){} };
  const readJSON = (k, d) => { try{ return JSON.parse(lsGet(k)) || d; }catch(e){ return d; } };

  let st = readJSON(K_ST, {});                    /* {lastOk, lastFp, state, msg, cloudAt} */
  let sent = new Set(readJSON(K_SENT, []));       /* фото, которые облако уже получило */
  let timer = null, running = false, again = false, fails = 0, ready = false, restoring = false;
  const hashes = new Map();                       /* ключ фото -> {data, hash} */
  const key = () => lsGet(K_KEY) || '';
  const CAN = !!(self.crypto && crypto.subtle && self.fetch && self.TextEncoder);

  function setState(state, msg, extra){
    st = Object.assign({}, st, { state, msg: msg || '' }, extra || {});
    lsSet(K_ST, JSON.stringify(st));
    const el = document.getElementById('cloudStatus'); if(el) el.innerHTML = statusHTML();
  }
  async function sha(s){
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');
  }
  async function photoHash(k, data){
    const c = hashes.get(k);
    if(c && c.data === data) return c.hash;
    const h = await sha(data); hashes.set(k, { data, hash: h }); return h;
  }
  async function api(method, path, body, k){
    const r = await fetch(path, { method, body, cache: 'no-store',
      headers: Object.assign({ 'x-sakine-key': k || key() }, body ? { 'content-type': 'text/plain;charset=UTF-8' } : {}) });
    let j = null; try{ j = await r.clone().json(); }catch(e){}
    return { status: r.status, ok: r.ok, json: j, res: r };
  }
  const totalRecords = s => ['dresses','bookings','expenses','payments','fittings','clients']
    .reduce((n, k) => n + (Array.isArray(s[k]) ? s[k].length : 0), 0);
  /* записи, которые внесли руками: авто-расходы на рекламу (их приложение создаёт само) не считаются —
     иначе новый телефон с одними авто-расходами затёр бы облако вместо того, чтобы предложить восстановление */
  const ownRecords = s => totalRecords(s) - (Array.isArray(s.expenses) ? s.expenses.filter(e => e && e.auto).length : 0);

  /* отложенный запуск: не мешаем работе, собираем несколько сохранений в одно */
  function mark(delay){
    if(!key() || !CAN) return;
    if(st.state === 'ok') setState('pending', '');      /* видно сразу, даже если приложение закроют */
    clearTimeout(timer);
    timer = setTimeout(run, delay == null ? 2500 : delay);
  }
  function retryLater(){
    const s = RETRY[Math.min(fails, RETRY.length - 1)]; fails++;
    clearTimeout(timer); timer = setTimeout(run, s * 1000);
  }

  async function run(){
    if(!key() || !CAN) return;
    if(running){ again = true; return; }
    if(!ready || restoring) return;                      /* фото ещё не загружены / идёт восстановление */
    if(LOAD_FAILED) return setState('paused', 'Данные на телефоне не прочитались — облако не трогаем. Восстановите копию.');
    if(!DB_OK) return setState('paused', 'Хранилище фото недоступно — облако не трогаем, чтобы не потерять фото там.');
    if(navigator.onLine === false) return setState('offline', 'Нет интернета — отправлю, когда связь появится.');
    running = true; again = false;
    try{
      const records = JSON.stringify(S);
      if(ownRecords(S) === 0) return setState('paused', 'На телефоне нет данных — облако не трогаем.');
      const photos = {};
      for(const k of Object.keys(PH).sort()) photos[k] = await photoHash(k, PH[k]);
      const fp = await sha(records + '\n' + JSON.stringify(photos));
      if(st.lastFp && fp === st.lastFp){ fails = 0; if(st.state !== 'ok') setState('ok', ''); return; }  /* в облаке уже это же */
      setState('sending', 'Отправляю…');

      let missing = Object.keys(photos).filter(k => !sent.has(photos[k]));
      for(let attempt = 0; attempt < 3; attempt++){
        for(const k of missing){
          const data = PH[k]; if(!data) continue;
          const h = await photoHash(k, data);
          const r = await api('PUT', '/api/photo/' + h, data);
          if(r.status === 401) return setState('wrongkey', 'Ключ не подходит — проверьте его в настройках.');
          if(!r.ok) throw new Error('photo ' + r.status);
          sent.add(h);
        }
        lsSet(K_SENT, JSON.stringify(Array.from(sent)));
        const r = await api('PUT', '/api/state',
          JSON.stringify({ records: JSON.parse(records), photos, savedAt: new Date().toISOString() }));
        if(r.ok){
          fails = 0;
          return setState('ok', '', { lastOk: new Date().toISOString(), lastFp: fp, cloudAt: r.json && r.json.savedAt });
        }
        if(r.status === 401) return setState('wrongkey', 'Ключ не подходит — проверьте его в настройках.');
        if(r.status === 409 && r.json && r.json.error === 'refused_empty')
          return setState('paused', 'Облако не перезаписано: на телефоне пусто, а в облаке есть данные.');
        if(r.status === 409 && r.json && r.json.error === 'missing_photos'){
          const need = new Set(r.json.missing);
          need.forEach(h => sent.delete(h));
          missing = Object.keys(photos).filter(k => need.has(photos[k]));
          continue;                                     /* досылаем недостающие фото и повторяем */
        }
        throw new Error('state ' + r.status + (r.json && r.json.detail ? ': ' + r.json.detail : ''));
      }
      throw new Error('photos');
    }catch(e){
      setState('error', navigator.onLine === false ? 'Нет интернета — отправлю, когда связь появится.'
        : 'Не получилось отправить, попробую снова. (' + String(e && e.message || e).slice(0, 80) + ')');
      retryLater();
    }finally{
      running = false;
      if(again) mark(500);
    }
  }

  /* ---- восстановление ---- */
  async function restore(date){
    if(!key()) return;
    let doc;
    try{
      const r = await api('GET', '/api/state' + (date ? '?date=' + encodeURIComponent(date) : ''));
      if(r.status === 401) return alert('Ключ не подходит.');
      if(r.status === 404) return alert('В облаке пока нет копии' + (date ? ' за эту дату.' : '.'));
      if(!r.ok) throw new Error(r.status);
      doc = r.json;
    }catch(e){ return alert('Не удалось получить копию из облака. Проверьте интернет и попробуйте ещё раз.'); }
    const c = doc.counts || {}, when = new Date(doc.savedAt).toLocaleString('ru-RU');
    if(!confirm('Заменить ВСЕ данные на этом телефоне копией из облака?\n\n' +
      'Копия от ' + when + '\nПлатьев: ' + (c.dresses || 0) + ', заказов: ' + (c.bookings || 0) +
      ', клиенток: ' + (c.clients || 0) + ', фото: ' + (doc.photoCount || 0) +
      '\n\nТо, что сейчас на телефоне, будет заменено. Если сомневаетесь — сначала «Сохранить в файл».')) return;
    toast('Загружаю копию…', 60000);
    restoring = true; clearTimeout(timer);
    /* сначала скачиваем всё; если хоть что-то не скачалось — ничего не меняем */
    const got = {};
    const entries = Object.entries(doc.photos || {});
    try{
      for(let i = 0; i < entries.length; i += 4){
        await Promise.all(entries.slice(i, i + 4).map(async ([k, h]) => {
          const r = await api('GET', '/api/photo/' + h);
          if(!r.ok && r.status === 404 && k.startsWith('id:')) return;   /* удостоверение уже удалено по сроку */
          if(!r.ok) throw new Error('photo ' + r.status);
          const data = await r.res.text();
          if(await sha(data) !== h) throw new Error('photo damaged');
          got[k] = data;
        }));
      }
    }catch(e){ restoring = false; toast('', 1); return alert('Не удалось скачать фотографии. Ничего не изменено. Попробуйте ещё раз.'); }
    for(const k of Object.keys(PH)) if(!(k in got)) await setPhoto(k, null);
    for(const [k, v] of Object.entries(got)) await setPhoto(k, v);
    Object.values(doc.photos || {}).forEach(h => sent.add(h));
    lsSet(K_SENT, JSON.stringify(Array.from(sent)));
    S = doc.records; LOAD_FAILED = false;           /* копия прочитана целиком — можно сохранять */
    if(!save()){ restoring = false; return alert('Не удалось записать данные на телефон.'); }
    toast('Восстановлено', 3000);
    /* перезапуск: записи проходят тот же путь, что при обычном открытии */
    setTimeout(() => location.reload(), 600);
  }

  /* ---- настройки ---- */
  function statusHTML(){
    if(!CAN) return 'Этот браузер не поддерживает облако.';
    if(!key()) return 'Не подключено.';
    const t = st.lastOk ? new Date(st.lastOk).toLocaleString('ru-RU', { day:'numeric', month:'long', hour:'2-digit', minute:'2-digit' }) : 'ещё не было';
    const col = st.state === 'ok' ? 'var(--sage)' : (st.state === 'sending' || st.state === 'offline' || st.state === 'pending') ? 'var(--dim)' : 'var(--alert)';
    const word = { ok:'всё в облаке', pending:'есть новые изменения', sending:'отправляю…', offline:'ждёт интернета', error:'ошибка', wrongkey:'неверный ключ', paused:'остановлено' }[st.state] || 'ожидание';
    return `<div class="kv"><span>Последняя синхронизация</span><span class="v" style="font-size:15px">${esc(t)}</span></div>
      <div class="kv"><span>Состояние</span><span class="v" style="font-size:15px;color:${col}">${esc(word)}</span></div>
      ${st.msg ? `<div class="tiny" style="line-height:1.45;padding:6px 0 2px">${esc(st.msg)}</div>` : ''}`;
  }
  function settingsHTML(){
    if(!CAN) return '';
    if(!key()) return `
      <div class="sect"><h2>Облако</h2></div>
      <div class="note">Копия всех данных и фото в облаке, обновляется сама. Введите ключ синхронизации один раз.</div>
      <div class="field"><label>Ключ синхронизации</label>
        <input id="cloudKey" type="password" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
      <button class="btn" data-on-click="Cloud.connect()">Подключить облако</button>`;
    return `
      <div class="sect"><h2>Облако</h2></div>
      <div class="card" id="cloudStatus">${statusHTML()}</div>
      <button class="btn ghost" data-on-click="Cloud.syncNow()">Синхронизировать сейчас</button><div style="height:9px"></div>
      <button class="btn ghost" data-on-click="Cloud.restore()">Восстановить из облака</button><div style="height:9px"></div>
      <button class="btn ghost sm" data-on-click="Cloud.pickDate()">Восстановить копию за другой день…</button>
      <div class="tiny" style="margin-top:8px;line-height:1.45">Ключ сохранён на этом телефоне.
        <a href="#" data-on-click="Cloud.forget();return false" style="color:var(--dim)">Отключить облако</a></div>`;
  }
  async function connect(){
    const inp = document.getElementById('cloudKey'), k = (inp && inp.value || '').trim();
    if(k.length < 16) return alert('Ключ слишком короткий — проверьте, что он скопирован целиком.');
    let r;
    try{ r = await api('GET', '/api/ping', null, k); }
    catch(e){ return alert('Нет связи с сервером. Проверьте интернет.'); }
    if(r.status === 401) return alert('Ключ не подходит.');
    if(!r.ok) return alert('Облако ещё не настроено на сервере (' + r.status + ').');
    lsSet(K_KEY, k); fails = 0;
    setState('idle', '', { lastFp: null });
    const L = r.json && r.json.latest;
    toast('Облако подключено', 2500);
    openSettings();
    if(L && ownRecords(S) === 0 && confirm('В облаке есть копия от ' + new Date(L.savedAt).toLocaleString('ru-RU') +
       ', а на этом телефоне пусто. Восстановить её сейчас?')) return restore();
    mark(300);
  }
  function forget(){
    if(!confirm('Отключить облако на этом телефоне? Данные в облаке останутся.')) return;
    lsSet(K_KEY, null); lsSet(K_ST, null); st = {}; openSettings();
  }
  async function pickDate(){
    let r;
    try{ r = await api('GET', '/api/snapshots'); }catch(e){ return alert('Нет связи с сервером.'); }
    if(!r.ok) return alert(r.status === 401 ? 'Ключ не подходит.' : 'Не удалось получить список копий.');
    const dates = (r.json && r.json.dates) || [];
    if(!dates.length) return alert('Копий пока нет.');
    const ans = prompt('Копии по дням (последние ' + Math.min(dates.length, 30) + '):\n' +
      dates.slice(0, 30).join('\n') + '\n\nВведите дату (ГГГГ-ММ-ДД):', dates[0]);
    if(!ans) return;
    if(!dates.includes(ans.trim())) return alert('Копии за эту дату нет.');
    restore(ans.trim());
  }
  function syncNow(){ fails = 0; st.lastFp = null; mark(0); }

  /* ---- расходы на рекламу Meta: сами, по месяцам, курс 1,70 ₼ за $ ----
     Каждый месяц — одна строка «Реклама Meta (авто)», она обновляется при каждом открытии приложения.
     Ручные строки «Реклама» удаляются один раз при первом подключении (чтобы не считать дважды). */
  const AD_RATE = 1.7;
  const monthEnd = m => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); };
  async function adCosts(force){
    if(!key() || !CAN || LOAD_FAILED) return;
    const last = +(lsGet('atelier.cloud.adsAt') || 0);
    if(!force && Date.now() - last < 5 * 60000) return;     /* не чаще раза в 5 минут */
    let r;
    try{ r = await api('GET', '/api/ads/monthly'); }catch(e){ return; }
    if(!r.ok || !r.json || !Array.isArray(r.json.months)) return;
    lsSet('atelier.cloud.adsAt', String(Date.now()));
    let changed = false;
    if(!S.settings.metaAdsAuto){
      const before = S.expenses.length;
      S.expenses = S.expenses.filter(e => !(e.cat === 'ads' && !e.auto));
      S.settings.metaAdsAuto = TODAY; changed = true;
      if(S.expenses.length !== before) setTimeout(() => toast('Реклама Meta теперь считается автоматически', 3500), 600);
    }
    for(const m of r.json.months){
      if(!/^\d{4}-\d{2}$/.test(m.month)) continue;
      const id = 'meta-' + m.month, usd = num(m.usd), amount = Math.round(usd * AD_RATE * 100) / 100;
      const cur = S.expenses.find(e => e.id === id);
      if(!amount){ if(cur){ S.expenses = S.expenses.filter(e => e.id !== id); changed = true; } continue; }
      const to = m.month === TODAY.slice(0, 7) ? TODAY : monthEnd(m.month);
      const rec = { id, cat: 'ads', amount, date: m.month + '-01', dateTo: to,
        note: 'Реклама Meta (авто) · $' + usd.toFixed(2) + ' × ' + AD_RATE, auto: true };
      if(!cur){ S.expenses.push(rec); changed = true; }
      else if(cur.amount !== rec.amount || cur.dateTo !== rec.dateTo || cur.note !== rec.note){ Object.assign(cur, rec); changed = true; }
    }
    if(changed){ save(); renderAll(); }
  }

  /* ---- подключаемся к приложению ---- */
  const _save = save;
  save = function(){ const ok = _save.apply(this, arguments); if(ok) mark(); return ok; };
  const _setPhoto = setPhoto;
  setPhoto = function(){ const p = _setPhoto.apply(this, arguments); p.then(() => mark(), () => {}); return p; };
  window.addEventListener('online', () => { fails = 0; mark(300); });
  document.addEventListener('visibilitychange', () => { if(!document.hidden){ mark(1500); adCosts(); } });
  Promise.resolve(window.PHOTOS_READY).catch(() => {}).then(() => { ready = true; mark(1500); adCosts(true); });

  return { mark, run, restore, connect, forget, pickDate, syncNow, settingsHTML, statusHTML, adCosts, connected: () => !!key() && CAN };
})();

/* ---------- Button and field actions ----------
   The server's security rule (CSP) does not run code written inside the page (inline click code), so every button and
   field carries its action as a label instead: data-on-click="saveBooking(a0||null)" data-a0="<id>". The label is the key
   of this list, which runs the same code with the same values (a0, a1 = data-a0, data-a1 of the element).
   A new button: add its exact label here as well (tests/unit-app-events.mjs checks that both sides match). */
const ON = {
  "Cloud.connect()": function(event, a0, a1){ Cloud.connect() },
  "Cloud.forget();return false": function(event, a0, a1){ Cloud.forget();return false },
  "Cloud.pickDate()": function(event, a0, a1){ Cloud.pickDate() },
  "Cloud.restore()": function(event, a0, a1){ Cloud.restore() },
  "Cloud.syncNow()": function(event, a0, a1){ Cloud.syncNow() },
  "S.settings.address=this.value.trim()||ADDR_DEFAULT;save()": function(event, a0, a1){ S.settings.address=this.value.trim()||ADDR_DEFAULT;save() },
  "S.settings.cashback=Math.max(0,num(this.value));save()": function(event, a0, a1){ S.settings.cashback=Math.max(0,num(this.value));save() },
  "applyRange()": function(event, a0, a1){ applyRange() },
  "applyWardDate()": function(event, a0, a1){ applyWardDate() },
  "askOutcome(a0)": function(event, a0, a1){ askOutcome(a0) },
  "backChanged()": function(event, a0, a1){ backChanged() },
  "backFromPicker()": function(event, a0, a1){ backFromPicker() },
  "bookFilter='out';go('book')": function(event, a0, a1){ bookFilter='out';go('book') },
  "bookFilter='reserved';go('book')": function(event, a0, a1){ bookFilter='reserved';go('book') },
  "bookFilter=a0;renderBookings();toTop()": function(event, a0, a1){ bookFilter=a0;renderBookings();toTop() },
  "bookingSheet(a0)": function(event, a0, a1){ bookingSheet(a0) },
  "choose(a0,a1==='1')": function(event, a0, a1){ choose(a0,a1==='1') },
  "clearQ('qBook')": function(event, a0, a1){ clearQ('qBook') },
  "clearQ('qCli')": function(event, a0, a1){ clearQ('qCli') },
  "clearQ('qWard')": function(event, a0, a1){ clearQ('qWard') },
  "cliSeg=a0;renderClients();toTop()": function(event, a0, a1){ cliSeg=a0;renderClients();toTop() },
  "cliSort=a0;closeSheet();renderClients();toTop()": function(event, a0, a1){ cliSort=a0;closeSheet();renderClients();toTop() },
  "clientSheet(a0)": function(event, a0, a1){ clientSheet(a0) },
  "closeSheet()": function(event, a0, a1){ closeSheet() },
  "closeSheet();bookingForm(a0)": function(event, a0, a1){ closeSheet();bookingForm(a0) },
  "closeSheet();cancelForm(a0)": function(event, a0, a1){ closeSheet();cancelForm(a0) },
  "closeSheet();dressForm(a0)": function(event, a0, a1){ closeSheet();dressForm(a0) },
  "closeSheet();setTimeout(() => bookingForm(null, a0), 280)": function(event, a0, a1){ closeSheet();setTimeout(() => bookingForm(null, a0), 280) },
  "closeSheet();setTimeout(() => bookingForm(null, null), 280)": function(event, a0, a1){ closeSheet();setTimeout(() => bookingForm(null, null), 280) },
  "closeSheet();setTimeout(() => expenseForm(), 280)": function(event, a0, a1){ closeSheet();setTimeout(() => expenseForm(), 280) },
  "closeSheet();setTimeout(() => fittingForm(), 280)": function(event, a0, a1){ closeSheet();setTimeout(() => fittingForm(), 280) },
  "closeSheet();setTimeout(()=>clientForm(a0),260)": function(event, a0, a1){ closeSheet();setTimeout(()=>clientForm(a0),260) },
  "closeSheet();setTimeout(()=>expenseForm(),260)": function(event, a0, a1){ closeSheet();setTimeout(()=>expenseForm(),260) },
  "closeSheet();setTimeout(()=>expenseForm(a0),260)": function(event, a0, a1){ closeSheet();setTimeout(()=>expenseForm(a0),260) },
  "closeSheet();setTimeout(()=>fittingForm(a0),260)": function(event, a0, a1){ closeSheet();setTimeout(()=>fittingForm(a0),260) },
  "closeSheet();waSend(window._sendPhone, window._sendText)": function(event, a0, a1){ closeSheet();waSend(window._sendPhone, window._sendText) },
  "delBooking(a0)": function(event, a0, a1){ delBooking(a0) },
  "delClient(a0)": function(event, a0, a1){ delClient(a0) },
  "delExpense(a0)": function(event, a0, a1){ delExpense(a0) },
  "delFitting(a0)": function(event, a0, a1){ delFitting(a0) },
  "doCancel(a0)": function(event, a0, a1){ doCancel(a0) },
  "doRetire(a0)": function(event, a0, a1){ doRetire(a0) },
  "downloadCorrupt()": function(event, a0, a1){ downloadCorrupt() },
  "dressForm()": function(event, a0, a1){ dressForm() },
  "dressSheet(a0)": function(event, a0, a1){ dressSheet(a0) },
  "dropID()": function(event, a0, a1){ dropID() },
  "event.stopPropagation();igOpen(a0)": function(event, a0, a1){ event.stopPropagation();igOpen(a0) },
  "event.stopPropagation();remindFit(a0)": function(event, a0, a1){ event.stopPropagation();remindFit(a0) },
  "event.stopPropagation();waOpen(a0)": function(event, a0, a1){ event.stopPropagation();waOpen(a0) },
  "expHint()": function(event, a0, a1){ expHint() },
  "expHistory('ads')": function(event, a0, a1){ expHistory('ads') },
  "expHistory('mat')": function(event, a0, a1){ expHistory('mat') },
  "expHistory('other')": function(event, a0, a1){ expHistory('other') },
  "expenseForm()": function(event, a0, a1){ expenseForm() },
  "expenseForm(a0)": function(event, a0, a1){ expenseForm(a0) },
  "exportData()": function(event, a0, a1){ exportData() },
  "fabAction()": function(event, a0, a1){ fabAction() },
  "filterPicker()": function(event, a0, a1){ filterPicker() },
  "fitBack()": function(event, a0, a1){ fitBack() },
  "fitLookup()": function(event, a0, a1){ fitLookup() },
  "fitNoshow(a0)": function(event, a0, a1){ fitNoshow(a0) },
  "fitPicker()": function(event, a0, a1){ fitPicker() },
  "fitToOrder(a0)": function(event, a0, a1){ fitToOrder(a0) },
  "fitToggle(a0)": function(event, a0, a1){ fitToggle(a0) },
  "fitToggle(a0);this.classList.toggle('on')": function(event, a0, a1){ fitToggle(a0);this.classList.toggle('on') },
  "fitUpd(a0, x => x.status='came')": function(event, a0, a1){ fitUpd(a0, x => x.status='came') },
  "fittingForm()": function(event, a0, a1){ fittingForm() },
  "fittingSheet(a0)": function(event, a0, a1){ fittingSheet(a0) },
  "fittingsList()": function(event, a0, a1){ fittingsList() },
  "go('book')": function(event, a0, a1){ go('book') },
  "go('cli')": function(event, a0, a1){ go('cli') },
  "go('money')": function(event, a0, a1){ go('money') },
  "go('today')": function(event, a0, a1){ go('today') },
  "go('ward')": function(event, a0, a1){ go('ward') },
  "hintRange()": function(event, a0, a1){ hintRange() },
  "homeTab='fit';renderToday();toTop()": function(event, a0, a1){ homeTab='fit';renderToday();toTop() },
  "homeTab='ord';renderToday();toTop()": function(event, a0, a1){ homeTab='ord';renderToday();toTop() },
  "importData(this)": function(event, a0, a1){ importData(this) },
  "jumpBooking(a0)": function(event, a0, a1){ jumpBooking(a0) },
  "jumpDress(a0)": function(event, a0, a1){ jumpDress(a0) },
  "jumpFitting(a0)": function(event, a0, a1){ jumpFitting(a0) },
  "lookupClient()": function(event, a0, a1){ lookupClient() },
  "markOut(a0)": function(event, a0, a1){ markOut(a0) },
  "markReturned(a0)": function(event, a0, a1){ markReturned(a0) },
  "notThisClient(a0)": function(event, a0, a1){ notThisClient(a0) },
  "openClient(a0)": function(event, a0, a1){ openClient(a0) },
  "openPayment(a0)": function(event, a0, a1){ openPayment(a0) },
  "openPicker()": function(event, a0, a1){ openPicker() },
  "openSettings()": function(event, a0, a1){ openSettings() },
  "outChanged()": function(event, a0, a1){ outChanged() },
  "outNo(a0)": function(event, a0, a1){ outNo(a0) },
  "outThinks(a0)": function(event, a0, a1){ outThinks(a0) },
  "outTook(a0)": function(event, a0, a1){ outTook(a0) },
  "paySheet(a0,'deposit')": function(event, a0, a1){ paySheet(a0,'deposit') },
  "paySheet(a0,'rest')": function(event, a0, a1){ paySheet(a0,'rest') },
  "period=a0;renderMoney();toTop()": function(event, a0, a1){ period=a0;renderMoney();toTop() },
  "pickID(this)": function(event, a0, a1){ pickID(this) },
  "pickPhoto(this)": function(event, a0, a1){ pickPhoto(this) },
  "prevMonthR()": function(event, a0, a1){ prevMonthR() },
  "quickR(180)": function(event, a0, a1){ quickR(180) },
  "quickR(30)": function(event, a0, a1){ quickR(30) },
  "quickR(7)": function(event, a0, a1){ quickR(7) },
  "quickR(90)": function(event, a0, a1){ quickR(90) },
  "rangeForm()": function(event, a0, a1){ rangeForm() },
  "reactivate(a0)": function(event, a0, a1){ reactivate(a0) },
  "renderBookings()": function(event, a0, a1){ renderBookings() },
  "renderClients()": function(event, a0, a1){ renderClients() },
  "renderWardrobe()": function(event, a0, a1){ renderWardrobe() },
  "resetAll()": function(event, a0, a1){ resetAll() },
  "restoreArchived(a0,a1)": function(event, a0, a1){ restoreArchived(a0,a1) },
  "retireForm(a0)": function(event, a0, a1){ retireForm(a0) },
  "saveBooking(a0||null)": function(event, a0, a1){ saveBooking(a0||null) },
  "saveClient(a0||null)": function(event, a0, a1){ saveClient(a0||null) },
  "saveDress(a0||null)": function(event, a0, a1){ saveDress(a0||null) },
  "saveExpense(a0||null)": function(event, a0, a1){ saveExpense(a0||null) },
  "saveFitting(a0||null)": function(event, a0, a1){ saveFitting(a0||null) },
  "savePay(a0,a1)": function(event, a0, a1){ savePay(a0,a1) },
  "seasonR()": function(event, a0, a1){ seasonR() },
  "setDep(0)": function(event, a0, a1){ setDep(0) },
  "setDep(1)": function(event, a0, a1){ setDep(1) },
  "setKeepDep(0)": function(event, a0, a1){ setKeepDep(0) },
  "setKeepDep(1)": function(event, a0, a1){ setKeepDep(1) },
  "setKeepRest(0)": function(event, a0, a1){ setKeepRest(0) },
  "setKeepRest(1)": function(event, a0, a1){ setKeepRest(1) },
  "showIns=!showIns;keepScroll(renderMoney)": function(event, a0, a1){ showIns=!showIns;keepScroll(renderMoney) },
  "sortSheet()": function(event, a0, a1){ sortSheet() },
  "syncPay()": function(event, a0, a1){ syncPay() },
  "thisYearR()": function(event, a0, a1){ thisYearR() },
  "toggleHistory(a0)": function(event, a0, a1){ toggleHistory(a0) },
  "toggleID()": function(event, a0, a1){ toggleID() },
  "toggleList(a0)": function(event, a0, a1){ toggleList(a0) },
  "toggleOwner()": function(event, a0, a1){ toggleOwner() },
  "viewID()": function(event, a0, a1){ viewID() },
  "wardDate=null;renderWardrobe()": function(event, a0, a1){ wardDate=null;renderWardrobe() },
  "wardDateForm()": function(event, a0, a1){ wardDateForm() },
  "wardFilter=a0;renderWardrobe();toTop()": function(event, a0, a1){ wardFilter=a0;renderWardrobe();toTop() }
};
(function(){
  const TYPES = ['click', 'change', 'input'];
  const SEL = TYPES.map(t => '[data-on-' + t + ']').join(',');
  function bind(el){
    if(el.__on) return; el.__on = true;
    TYPES.forEach(t => {
      const key = el.getAttribute('data-on-' + t);
      if(key == null) return;
      const fn = ON[key];
      if(!fn){ console.error('No action for', t, key); return; }
      el.addEventListener(t, function(ev){
        if(fn.call(this, ev, this.getAttribute('data-a0'), this.getAttribute('data-a1')) === false) ev.preventDefault();
      });
    });
  }
  function scan(node){
    if(node.nodeType !== 1) return;
    if(node.matches(SEL)) bind(node);
    node.querySelectorAll(SEL).forEach(bind);
  }
  /* new screens are drawn with innerHTML: their buttons get their actions right after, before anyone can tap them */
  new MutationObserver(list => list.forEach(m => m.addedNodes.forEach(scan)))
    .observe(document.documentElement, { childList: true, subtree: true });
  scan(document.documentElement);
})();
