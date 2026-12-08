// Button menu for the Sakiné Telegram bot (reply keyboards with icons, sub-menus, "back").
// Several people can use the bot (owner + people the owner invites with a one-time code).
import { randomBytes } from "node:crypto";
import {
  botStore, send, bakuToday, addDays, nextWeekday, parseDate, human,
  loadLatest, todayText, freeText, weekText,
} from "./telegram.mjs";
import { graph, IG_USER_ID } from "./meta.mjs";
import { makePlan, planText } from "./stories.mjs";

const AD_ACCOUNT = "act_595503193240347";
const MONTHLY_CAP_USD = 260; // agreed hard limit; ad changes stay disabled until the owner approves the strategy
const COMPETITORS = ["by_gunayrajabli", "gmoon_couture", "gozalincouture", "projectbridexvoila", "iconiccouturee"];
const BACK = "⬅️ Главное меню";

const kb = (rows) => ({ reply_markup: { keyboard: rows.map((r) => r.map((text) => ({ text }))), resize_keyboard: true, is_persistent: true } });
export const MENUS = {
  main: kb([["📅 Сегодня"], ["📣 Реклама", "📸 Сторис"], ["📊 Статистика", "👗 Платья"], ["💬 Клиентки", "⚙️ Настройки"]]),
  ads: kb([["📈 Состояние рекламы"], ["💰 Бюджет", "⏯ Пауза / Запуск"], ["🎯 Объявления", "💡 Предложения"], ["🗓 Отчёт за неделю"], [BACK]]),
  stories: kb([["📋 План на сегодня"], ["⏸ Пауза сторис", "▶️ Включить сторис"], ["⏭ Пропустить следующую", "🕘 История"], [BACK]]),
  stats: kb([["💵 Деньги", "📱 Instagram"], ["🔁 Путь клиентки", "🏆 Конкуренты"], [BACK]]),
  dresses: kb([["🗓 Свободно в субботу", "🗓 Свободно в воскресенье"], ["📆 Свободно на дату"], ["⭐ Лидеры", "💤 Давно не выходили"], [BACK]]),
  clients: kb([["⏰ Когда пишут", "🔥 Что спрашивают"], [BACK]]),
  settings: kb([["👥 Кто имеет доступ", "➕ Добавить человека"], [BACK]]),
};

// ---------- people ----------
import { getPeople } from "./telegram.mjs";
export { getPeople };
export async function isAllowed(st, chatId) {
  return (await getPeople(st)).some((p) => String(p.chat_id) === String(chatId));
}

// ---------- helpers ----------
const num = (x) => parseFloat(x) || 0;
const usd = (x) => "$" + num(x).toFixed(2).replace(/\.00$/, "");
const act = (row, k) => num(((row.actions || []).find((a) => a.action_type === k) || {}).value);
const MSG = "onsite_conversion.messaging_conversation_started_7d";
async function adsInsights(preset) {
  const j = await graph(`${AD_ACCOUNT}/insights`, { fields: "spend,reach,impressions,frequency,actions", date_preset: preset });
  return (j.data && j.data[0]) || {};
}

// ---------- screens ----------
async function adsStatus() {
  const acc = await graph(AD_ACCOUNT, { fields: "account_status,amount_spent,balance,currency" });
  const st = { 1: "активен ✅", 2: "отключён ⛔", 3: "долг по оплате ⚠️", 7: "на проверке", 9: "льготный период" }[acc.account_status] || `статус ${acc.account_status}`;
  const [w, m] = await Promise.all([adsInsights("last_7d"), adsInsights("this_month")]);
  const conv = act(w, MSG), cpc = conv ? num(w.spend) / conv : 0;
  return [
    "<b>📈 Состояние рекламы</b>", "",
    `Аккаунт: ${st}`,
    acc.balance && num(acc.balance) > 0 ? `К оплате: ${usd(num(acc.balance) / 100)}` : null,
    "",
    `<b>7 дней:</b> потрачено ${usd(w.spend || 0)}, переписок ${conv}${conv ? `, ${usd(cpc)} за переписку` : ""}`,
    `<b>Этот месяц:</b> ${usd(m.spend || 0)} из лимита ${usd(MONTHLY_CAP_USD)}`,
    "",
    "Цель: ≤ $1 за переписку. История: лучший месяц — $0,98.",
  ].filter((x) => x !== null).join("\n");
}
async function adsWeek() {
  const j = await graph(`${AD_ACCOUNT}/insights`, { fields: "ad_name,spend,actions,frequency", level: "ad", date_preset: "last_7d" });
  const rows = (j.data || []).sort((a, b) => num(b.spend) - num(a.spend));
  if (!rows.length) return "<b>🗓 Отчёт за неделю</b>\n\nЗа 7 дней рекламы не было.";
  return ["<b>🗓 Отчёт за неделю</b>", ""].concat(rows.map((r) => {
    const c = act(r, MSG); return `• ${r.ad_name}: ${usd(r.spend)}, переписок ${c}${c ? ` (${usd(num(r.spend) / c)})` : ""}`;
  })).join("\n");
}
async function adsList() {
  const j = await graph(`${AD_ACCOUNT}/ads`, { fields: "name,effective_status", limit: 50 });
  const on = (j.data || []).filter((a) => a.effective_status === "ACTIVE");
  return ["<b>🎯 Объявления</b>", "", `Включено: ${on.length}`].concat(on.map((a) => `• ${a.name}`),
    ["", "Старая кампания «Insta Trafik» ещё включена — её нужно остановить до пополнения карты (см. стратегию)."]).join("\n");
}
const ADS_LOCKED = "🔒 Управление рекламой (бюджет, пауза, предложения) включится после утверждения стратегии.\n" +
  `Лимит: ${usd(MONTHLY_CAP_USD)} в месяц — кнопки не позволят его превысить, каждое изменение нужно будет подтвердить.`;

async function instagram() {
  const now = Math.floor(Date.now() / 1000);
  const [p, ins] = await Promise.all([
    graph(IG_USER_ID, { fields: "followers_count,media_count" }),
    graph(`${IG_USER_ID}/insights`, { metric: "reach,views,profile_views,accounts_engaged", metric_type: "total_value", period: "day", since: now - 28 * 86400, until: now }),
  ]);
  const v = Object.fromEntries((ins.data || []).map((m) => [m.name, (m.total_value || {}).value || 0]));
  const last = await graph(`${IG_USER_ID}/media`, { fields: "timestamp", limit: 1 });
  const lastIso = last.data && last.data[0] && last.data[0].timestamp.slice(0, 10);
  return [
    "<b>📱 Instagram (28 дней)</b>", "",
    `Подписчики: ${p.followers_count}`,
    `Охват: ${v.reach} · Просмотры: ${v.views}`,
    `Заходы в профиль: ${v.profile_views} · Вовлечённых: ${v.accounts_engaged}`,
    lastIso ? `Последний пост: ${human(lastIso)}` : null,
  ].filter(Boolean).join("\n");
}
async function competitors() {
  const rows = await Promise.all(COMPETITORS.map(async (u) => {
    try {
      const j = await graph(IG_USER_ID, { fields: `business_discovery.username(${u}){followers_count,media.limit(1){timestamp}}` });
      const b = j.business_discovery; const t = b.media && b.media.data[0] && b.media.data[0].timestamp.slice(0, 10);
      return { u, f: b.followers_count, t };
    } catch { return { u, f: null, t: null }; }
  }));
  return ["<b>🏆 Конкуренты</b>", ""].concat(rows.sort((a, b) => (b.f || 0) - (a.f || 0))
    .map((r) => `• @${r.u}: ${r.f ? r.f.toLocaleString("ru-RU") : "—"}${r.t ? ` · пост ${human(r.t)}` : ""}`)).join("\n");
}
function money(doc, iso) {
  const R = doc.records, m = iso.slice(0, 7), prev = addDays(m + "-01", -1).slice(0, 7);
  const sum = (mo) => (R.payments || []).filter((p) => (p.date || "").startsWith(mo)).reduce((s, p) => s + num(p.amount), 0);
  const exp = (mo) => (R.expenses || []).filter((e) => (e.date || "").startsWith(mo)).reduce((s, e) => s + num(e.amount), 0);
  return [
    "<b>💵 Деньги</b>", "",
    `Этот месяц: оплаты ${sum(m)} ₼, расходы ${exp(m)} ₼`,
    `Прошлый месяц: оплаты ${sum(prev)} ₼, расходы ${exp(prev)} ₼`,
    "Цель сезона: 1 500 ₼ в месяц",
    sum(m) === 0 ? "\n⚠️ Оплат за этот месяц в приложении нет — внесите их, иначе прибыль не посчитать." : null,
  ].filter(Boolean).join("\n");
}
function funnel(doc) {
  const R = doc.records, f = R.fittings || [], b = (R.bookings || []).filter((x) => x.status !== "cancelled");
  const came = f.filter((x) => x.status === "came").length, noshow = f.filter((x) => x.status === "noshow").length;
  const per = new Map(); b.forEach((x) => per.set(x.clientId, (per.get(x.clientId) || 0) + 1));
  const repeat = [...per.values()].filter((n) => n > 1).length;
  return [
    "<b>🔁 Путь клиентки</b>", "",
    `Примерок: ${f.length} · пришли ${came} · не пришли ${noshow}`,
    `Броней: ${b.length}`,
    `Вернулись второй раз: ${repeat} из ${(R.clients || []).length}`,
  ].join("\n");
}
function leaders(doc) {
  const R = doc.records, d = new Map((R.dresses || []).map((x) => [x.id, x])), agg = new Map();
  (R.bookings || []).filter((b) => b.status !== "cancelled").forEach((b) => {
    const a = agg.get(b.dressId) || { n: 0, s: 0 }; a.n++; a.s += num(b.price); agg.set(b.dressId, a);
  });
  const top = [...agg.entries()].sort((a, b) => b[1].s - a[1].s).slice(0, 8);
  return ["<b>⭐ Лидеры по выручке</b>", ""].concat(top.map(([id, a]) => `• ${(d.get(id) || {}).name || "?"}: ${a.n} прок., ${a.s} ₼`)).join("\n");
}
function idle(doc, iso) {
  const R = doc.records, last = new Map();
  (R.bookings || []).filter((b) => b.status !== "cancelled").forEach((b) => { if (!last.has(b.dressId) || b.dateOut > last.get(b.dressId)) last.set(b.dressId, b.dateOut); });
  const list = (R.dresses || []).filter((x) => x.active !== false).map((x) => ({ x, l: last.get(x.id) || null }))
    .sort((a, b) => (a.l || "") .localeCompare(b.l || "")).slice(0, 10);
  return ["<b>💤 Давно не выходили</b>", ""].concat(list.map(({ x, l }) => `• ${x.name}: ${l ? "последний раз " + human(l) : "ни разу"}`)).join("\n");
}
async function history(st) {
  const h = ((await st.get("stories/history", { type: "json" })) || []).slice(-10).reverse();
  if (!h.length) return "<b>🕘 История сторис</b>\n\nПока ничего не опубликовано.";
  return ["<b>🕘 История сторис</b>", ""].concat(h.map((x) => `• ${human(x.date)} ${x.time}`)).join("\n");
}
async function skipNext(context) {
  const st = botStore(context), key = `stories/plan/${bakuToday()}`, plan = await st.get(key, { type: "json" });
  const s = plan && plan.slots.find((x) => x.state === "planned" || x.state === "notified");
  if (!s) return "Сегодня больше нет запланированных сторис.";
  s.state = "rejected"; await st.setJSON(key, plan);
  return `⏭ Сторис в ${s.time} пропущена.`;
}

// ---------- router ----------
// returns { text, menu } ; menu = key of MENUS to show
export async function route(text, context, chatId) {
  const st = botStore(context), t = (text || "").trim(), today = bakuToday();
  const pending = await st.get(`await/${chatId}`, { type: "json" });
  const data = async () => { const d = await loadLatest(context); if (!d) throw new Error("В облаке пока нет данных приложения."); return d; };

  if (pending && pending.kind === "date" && !/^[⬅📅📣📸📊👗💬⚙]/u.test(t)) {
    await st.delete(`await/${chatId}`);
    const iso = parseDate(t, today);
    return iso ? { text: freeText(await data(), iso), menu: "dresses" } : { text: "Не поняла дату. Пример: 20.12", menu: "dresses" };
  }
  switch (t) {
    case "/start": case "/menu": case BACK: return { text: "Главное меню 👇", menu: "main" };
    case "📅 Сегодня": return { text: todayText(await data(), today), menu: "main" };
    case "📣 Реклама": return { text: "📣 <b>Реклама</b> — выберите раздел 👇", menu: "ads" };
    case "📸 Сторис": return { text: "📸 <b>Сторис</b> — выберите раздел 👇", menu: "stories" };
    case "📊 Статистика": return { text: "📊 <b>Статистика</b> — выберите раздел 👇", menu: "stats" };
    case "👗 Платья": return { text: "👗 <b>Платья</b> — выберите раздел 👇", menu: "dresses" };
    case "💬 Клиентки": return { text: "💬 <b>Клиентки</b> — выберите раздел 👇", menu: "clients" };
    case "⚙️ Настройки": return { text: "⚙️ <b>Настройки</b> 👇", menu: "settings" };

    case "📈 Состояние рекламы": return { text: await adsStatus(), menu: "ads" };
    case "🗓 Отчёт за неделю": return { text: await adsWeek(), menu: "ads" };
    case "🎯 Объявления": return { text: await adsList(), menu: "ads" };
    case "💰 Бюджет": case "⏯ Пауза / Запуск": case "💡 Предложения": return { text: ADS_LOCKED, menu: "ads" };

    case "📋 План на сегодня": return { text: planText(await makePlan(context)), menu: "stories" };
    case "⏸ Пауза сторис": await st.setJSON("stories/settings", { paused: true }); return { text: "⏸ Автосторис на паузе.", menu: "stories" };
    case "▶️ Включить сторис": await st.setJSON("stories/settings", { paused: false }); return { text: "▶️ Автосторис включены.", menu: "stories" };
    case "⏭ Пропустить следующую": return { text: await skipNext(context), menu: "stories" };
    case "🕘 История": return { text: await history(st), menu: "stories" };

    case "💵 Деньги": return { text: money(await data(), today), menu: "stats" };
    case "📱 Instagram": return { text: await instagram(), menu: "stats" };
    case "🔁 Путь клиентки": return { text: funnel(await data()), menu: "stats" };
    case "🏆 Конкуренты": return { text: await competitors(), menu: "stats" };

    case "🗓 Свободно в субботу": return { text: freeText(await data(), nextWeekday(today, 6)), menu: "dresses" };
    case "🗓 Свободно в воскресенье": return { text: freeText(await data(), nextWeekday(today, 0)), menu: "dresses" };
    case "📆 Свободно на дату": await st.setJSON(`await/${chatId}`, { kind: "date" }); return { text: "Напишите дату, например <b>20.12</b>", menu: "dresses" };
    case "⭐ Лидеры": return { text: leaders(await data()), menu: "dresses" };
    case "💤 Давно не выходили": return { text: idle(await data(), today), menu: "dresses" };

    case "⏰ Когда пишут": return { text: "<b>⏰ Когда пишут клиентки</b>\n\nПик: 21:00–23:00, затем 11:00–12:00 и 17:00.\nСамые активные дни: суббота, понедельник, пятница.\n\n<i>По 1 897 сообщениям в Директе.</i>", menu: "clients" };
    case "🔥 Что спрашивают": return { text: "🔥 Анализ запросов (платья, размеры, даты, бюджет) появится после выгрузки истории Директа и WhatsApp.", menu: "clients" };

    case "👥 Кто имеет доступ": {
      const p = await getPeople(st);
      return { text: ["<b>👥 Доступ к боту</b>", ""].concat(p.map((x) => `• ${x.name}${x.role === "owner" ? " (владелец)" : ""}`)).join("\n"), menu: "settings" };
    }
    case "➕ Добавить человека": {
      const code = randomBytes(4).toString("hex").toUpperCase();
      await st.setJSON(`invite/${code}`, { by: String(chatId), until: Date.now() + 30 * 60000 });
      return { text: `Код приглашения: <code>${code}</code>\n\nПусть человек откроет бота, нажмёт Start и отправит этот код. Код действует 30 минут и только один раз.`, menu: "settings" };
    }
  }
  // old text commands still work
  const low = t.toLowerCase();
  if (/^\/today\b|^сегодня/.test(low)) return { text: todayText(await data(), today), menu: "main" };
  if (/^\/week\b|^недел/.test(low)) return { text: weekText(await data(), today), menu: "main" };
  const m = low.match(/^(?:\/free|свободн\S*)\s*(.*)$/);
  if (m) { const iso = m[1] ? parseDate(m[1], today) : nextWeekday(today, 6); return { text: iso ? freeText(await data(), iso) : "Не поняла дату.", menu: "dresses" }; }
  if (/^\/stories\b/.test(low)) return { text: planText(await makePlan(context)), menu: "stories" };
  return { text: "Выберите раздел в меню 👇", menu: "main" };
}

// A stranger who sends a valid one-time invite code joins.
export async function tryInvite(st, chatId, firstName, text) {
  const code = (text || "").trim().toUpperCase();
  if (!/^[0-9A-F]{8}$/.test(code)) return false;
  const inv = await st.get(`invite/${code}`, { type: "json" });
  if (!inv || inv.until < Date.now()) return false;
  await st.delete(`invite/${code}`);
  const people = await getPeople(st);
  people.push({ chat_id: String(chatId), name: firstName || "Без имени", role: "member", addedBy: inv.by, at: new Date().toISOString() });
  await st.setJSON("people", people);
  await send(inv.by, `✅ ${firstName || "Новый человек"} получил(а) доступ к боту.`);
  return true;
}

// exposed for tests
export const _screens = { adsStatus, adsWeek, adsList, instagram, competitors, money, funnel, leaders, idle };
