// Button menu for the Sakiné Telegram bot (reply keyboards with icons, sub-menus, "back").
// Several people can use the bot (owner + people the owner invites with a one-time code).
import { randomBytes } from "node:crypto";
import { botStore, send, tg, bakuToday, addDays, human, loadLatest } from "./telegram.mjs";
import { graph, IG_USER_ID } from "./meta.mjs";
import { makePlan, planText, loadCandidates } from "./stories.mjs";
import { dmTexts } from "./dm.mjs";
import { report as adsReport, getSettings, saveSettings, log as adsLog, adsPerformance } from "./ads.mjs";
import { writer } from "./ads-write.mjs";

const COMPETITORS = ["by_gunayrajabli", "gmoon_couture", "gozalincouture", "projectbridexvoila", "iconiccouturee"];
const BACK = "⬅️ Главное меню";

const kb = (rows) => ({ reply_markup: { keyboard: rows.map((r) => r.map((text) => ({ text }))), resize_keyboard: true, is_persistent: true } });
export const MENUS = {
  main: kb([["📣 Реклама", "📸 Сторис"], ["📊 Статистика", "💬 Клиентки"], ["⚙️ Настройки"]]),
  ads: kb([["📈 Отчёт"], ["⏸ Пауза рекламы", "▶️ Запуск рекламы"], ["💰 Лимит в месяц"], ["🎯 Объявления", "➕ Продвигать пост"], [BACK]]),
  stories: kb([["📋 План на сегодня", "📈 Итоги сторис"], ["⏸ Пауза сторис", "▶️ Включить сторис"], ["⏭ Пропустить следующую", "🕘 История"], [BACK]]),
  stats: kb([["💵 Деньги", "📱 Instagram"], ["🔁 Путь клиентки", "🏆 Конкуренты"], [BACK]]),
  clients: kb([["📥 Новые", "⏳ Без ответа"], ["⚡ Скорость ответа", "⏰ Когда пишут"], ["🔥 Что спрашивают"], [BACK]]),
  settings: kb([["👥 Кто имеет доступ", "➕ Добавить человека"], ["🏷 Отметить платья в постах"], [BACK]]),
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

// ---------- screens ----------
async function adsList(context) {
  const st = botStore(context), S = await getSettings(st), today = bakuToday();
  if (!S.campaignId) return "🎯 Новая кампания ещё не создана — она запустится после оплаты долга и пополнения карты.";
  const perf = await adsPerformance(S.campaignId, addDays(today, -7), addDays(today, -1));
  const active = new Set(S.activeAds || []), tests = new Set((S.tests || []).filter((t) => t.status === "testing").map((t) => t.adId));
  const rows = perf.filter((p) => active.has(p.id) || tests.has(p.id)).sort((a, b) => b.conv - a.conv)
    .map((p) => `• ${tests.has(p.id) ? "🧪 " : ""}${p.name}: ${p.conv} переп., $${p.spend.toFixed(2)}${p.conv ? ` ($${(p.spend / p.conv).toFixed(2)})` : ""}`);
  return ["<b>🎯 Объявления (7 дней)</b>", ""].concat(rows.length ? rows : ["Данных пока нет."], ["", "🧪 — тест на части бюджета"]).join("\n");
}
export async function setCap(context, v) {
  if (!(v >= 50 && v <= 5000)) return "Сумма должна быть от $50 до $5000.";
  const st = botStore(context);
  await saveSettings(st, { monthlyCap: v });
  await adsLog(st, `Месячный лимит изменён на $${v}`);
  try { const { manage } = await import("./ads.mjs"); await manage(context, writer); } catch {}
  return `✅ Новый лимит: <b>$${v}</b> в месяц. Бюджет на оставшиеся дни пересчитан.`;
}
async function promotePicker(context, chatId) {
  const posts = (await loadCandidates(bakuToday())).slice(0, 6);
  for (const p of posts) {
    const kb = { inline_keyboard: [[{ text: "➕ В рекламу", callback_data: `promote:${p.id}` }]] };
    const cap = `${p.kind === "VIDEO" ? "🎬 Рилс" : "📷 Пост"} от ${human(p.ts.slice(0, 10))}`;
    try { await tg("sendPhoto", { chat_id: chatId, photo: p.thumb || p.url, caption: cap, reply_markup: kb }); }
    catch { await send(chatId, `${cap}\n${p.permalink}`, { reply_markup: kb }); }
  }
}
export async function promoteAnswer(context, chatId, msgId, data) {
  const m = /^promote:(\d+)$/.exec(data || ""); if (!m) return "";
  const st = botStore(context), reqs = (await st.get("ads/requests", { type: "json" })) || [];
  if (!reqs.some((r) => r.post === m[1])) reqs.push({ post: m[1], by: String(chatId), at: new Date().toISOString() });
  await st.setJSON("ads/requests", reqs);
  try { await tg("editMessageCaption", { chat_id: chatId, message_id: msgId, caption: "✅ Добавлено: тест начнётся при ближайшей проверке рекламы" }); } catch {}
  return "Добавлено";
}
// Pause (after confirmation) or resume ads. Resume lets the manager switch on within the monthly limit.
export async function adsPause(context, paused) {
  const st = botStore(context), S = await getSettings(st);
  await saveSettings(st, { paused });
  await adsLog(st, paused ? "Реклама поставлена на паузу вручную" : "Реклама запущена вручную");
  if (paused) {
    if (S.campaignId) { try { await writer.setStatus(S.campaignId, "PAUSED"); } catch (e) { return "⚠️ " + e.message.slice(0, 200); } }
    return "⏸ Реклама на паузе. Чтобы запустить — «▶️ Запуск рекламы».";
  }
  try { const { manage } = await import("./ads.mjs"); await manage(context, writer); } catch (e) { return "⚠️ " + e.message.slice(0, 200); }
  return "▶️ Реклама запущена (в пределах месячного лимита).";
}
export async function adPauseAnswer(context, chatId, msgId, data) {
  const m = /^adpause:(yes|no)$/.exec(data || ""); if (!m) return "";
  try { await tg("editMessageReplyMarkup", { chat_id: chatId, message_id: msgId, reply_markup: { inline_keyboard: [] } }); } catch {}
  const text = m[1] === "yes" ? await adsPause(context, true) : "Отменено — реклама продолжает работать.";
  try { await send(chatId, text); } catch {}
  return m[1] === "yes" ? "Пауза" : "Отменено";
}
export async function capAnswer(context, data) {
  const m = /^cap:(\d+)$/.exec(data || ""); if (!m) return "";
  return (await setCap(context, Number(m[1]))).replace(/<[^>]+>/g, "");
}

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
// Competitive landscape: followers + weekly growth, posting pace, reels share, engagement, best recent post.
async function competitors(context) {
  const st = botStore(context), today = bakuToday(), since = addDays(today, -30);
  const fields = "followers_count,media.limit(30){timestamp,like_count,comments_count,media_product_type,permalink}";
  const summarize = (u, b) => {
    const posts = ((b.media && b.media.data) || []).filter((m) => m.timestamp.slice(0, 10) >= since);
    const inter = posts.map((m) => (m.like_count || 0) + (m.comments_count || 0));
    const best = posts.length ? posts[inter.indexOf(Math.max(...inter))] : null;
    const last = b.media && b.media.data && b.media.data[0] && b.media.data[0].timestamp.slice(0, 10);
    return { u, f: b.followers_count, perWeek: posts.length / 30 * 7, reels: posts.length ? posts.filter((m) => m.media_product_type === "REELS").length / posts.length : 0,
      eng: posts.length && b.followers_count ? inter.reduce((a, x) => a + x, 0) / posts.length / b.followers_count * 100 : 0, best, last };
  };
  const rows = await Promise.all(COMPETITORS.map(async (u) => {
    try { const j = await graph(IG_USER_ID, { fields: `business_discovery.username(${u}){${fields}}` }); return summarize(u, j.business_discovery); }
    catch { return { u, f: null }; }
  }));
  try { const own = await graph(IG_USER_ID, { fields }); rows.push({ ...summarize("sakine_couture", own), own: true }); } catch {}
  // weekly growth from stored snapshots (one per day, kept 60 days)
  const hist = (await st.get("comp/hist", { type: "json" })) || {};
  hist[today] = Object.fromEntries(rows.filter((r) => r.f).map((r) => [r.u, r.f]));
  for (const d of Object.keys(hist)) if (d < addDays(today, -60)) delete hist[d];
  await st.setJSON("comp/hist", hist);
  const weekAgo = Object.keys(hist).filter((d) => d <= addDays(today, -7)).sort().pop();
  const grow = (r) => { const old = weekAgo && hist[weekAgo][r.u]; if (!old) return ""; const d = r.f - old; return ` (${d >= 0 ? "+" : ""}${d} за нед.)`; };
  const fmt = (n) => (n || 0).toLocaleString("ru-RU");
  const block = (r) => r.f == null ? `• @${r.u}: нет данных` : [
    `${r.own ? "⭐" : "•"} <b>@${r.u}</b>: ${fmt(r.f)}${grow(r)}`,
    `   📅 ${r.perWeek.toFixed(1)} поста/нед · 🎬 ${Math.round(r.reels * 100)}% рилс · 💬 ${r.eng.toFixed(1)}% вовлеч.`,
    r.best ? `   🏆 лучший за 30 дн: <a href="${r.best.permalink}">${human(r.best.timestamp.slice(0, 10))}</a>` : `   последний пост: ${r.last ? human(r.last) : "—"}`,
  ].join("\n");
  const comp = rows.filter((r) => !r.own).sort((a, b) => (b.f || 0) - (a.f || 0)), own = rows.find((r) => r.own);
  return ["<b>🏆 Конкуренты (последние 30 дней)</b>", ""].concat(comp.map(block), own ? ["", block(own)] : [],
    ["", "<i>Вовлечённость = (лайки + комментарии) на пост ÷ подписчики. Рост — с прошлой недели (появится через 7 дней).</i>"]).join("\n");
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
function funnel(doc, today) {
  const R = doc.records;
  const allF = R.fittings || [], allB = (R.bookings || []).filter((x) => x.status !== "cancelled");
  const first = [...allF.map((x) => x.date), ...allB.map((x) => x.dateOut)].filter(Boolean).sort()[0];
  const row = (label, from) => {
    const f = allF.filter((x) => !from || x.date >= from), b = allB.filter((x) => !from || x.dateOut >= from);
    const came = f.filter((x) => x.status === "came").length, noshow = f.filter((x) => x.status === "noshow").length;
    const rev = b.reduce((s, x) => s + (parseFloat(x.price) || 0), 0);
    return `<b>${label}</b>\nПримерок ${f.length} (пришли ${came}, не пришли ${noshow}) · броней ${b.length} · ${rev} ₼`;
  };
  const per = new Map(); allB.forEach((x) => per.set(x.clientId, (per.get(x.clientId) || 0) + 1));
  const repeat = [...per.values()].filter((n) => n > 1).length;
  return [
    "<b>🔁 Путь клиентки</b>", "",
    row("Этот месяц", today.slice(0, 7) + "-01"), "",
    row("Последние 30 дней", addDays(today, -29)), "",
    row(`Всё время${first ? " (с " + human(first) + ")" : ""}`, null), "",
    `Вернулись второй раз: ${repeat} из ${(R.clients || []).length}`,
    "<i>По данным приложения (по дате примерки и выдачи).</i>",
  ].join("\n");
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

async function storyResults(st, context) {
  const learn = (await st.get("stories/learn", { type: "json" })) || { media: {}, dress: {} };
  const hr = (await st.get("stories/hour-reach", { type: "json" })) || {};
  const settings = (await st.get("stories/settings", { type: "json" })) || {};
  const shown = Object.values(learn.media || {}).reduce((s, x) => s + x.n, 0);
  if (!shown) return "<b>📈 Итоги сторис</b>\n\nДанных пока нет — итоги появятся на следующий день после первых сторис.";
  const reach = Object.values(learn.media).reduce((s, x) => s + x.reach, 0);
  const bestH = Object.entries(hr).map(([h, v]) => [h, v.sum / v.n]).sort((a, b) => b[1] - a[1])[0];
  const latest = await loadLatest(context).catch(() => null);
  const names = new Map(((latest && latest.records.dresses) || []).map((d) => [d.id, d.name]));
  const topDress = Object.entries(learn.dress || {}).map(([id, v]) => [names.get(id) || "?", v.reach / v.n]).sort((a, b) => b[1] - a[1]).slice(0, 3);
  return [
    "<b>📈 Итоги сторис</b>", "",
    `Опубликовано: ${shown} · средний охват: ${Math.round(reach / shown)}`,
    bestH ? `Лучшее время: ${String(bestH[0]).padStart(2, "0")}:00 (≈${Math.round(bestH[1])})` : null,
    topDress.length ? `Лучшие платья в сторис: ${topDress.map(([n, r]) => `${n} (≈${Math.round(r)})`).join(", ")}` : null,
    `Сторис в день сейчас: 3–5 по дням недели${settings.countAdj ? ` (поправка ${settings.countAdj > 0 ? "+" : ""}${settings.countAdj})` : ""}`,
  ].filter(Boolean).join("\n");
}

// Most requested dresses: posts clients pointed at, grouped by the dress tagged on each post.
async function askedNames(context, s) {
  const st = botStore(context);
  const tags = (await st.get("tags", { type: "json" })) || {};
  const latest = await loadLatest(context).catch(() => null);
  const names = new Map(((latest && latest.records.dresses) || []).map((d) => [d.id, d.name]));
  const agg = new Map();
  for (const [post, n] of Object.entries(s.asked || {})) {
    const t = tags[post], label = t && t !== "none" ? names.get(t) || "платье" : "неотмеченный пост";
    agg.set(label, (agg.get(label) || 0) + n);
  }
  return [...agg.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
}

// ---------- dress tagging: which dress is in which post (once per post) ----------
export async function sendNextTag(context, chatId) {
  const st = botStore(context);
  const tags = (await st.get("tags", { type: "json" })) || {};
  const later = new Set((await st.get(`tags/later/${chatId}`, { type: "json" })) || []);
  const latest = await loadLatest(context);
  const dresses = ((latest && latest.records.dresses) || []).filter((d) => d.active !== false);
  const posts = await loadCandidates(bakuToday());
  const todo = posts.filter((p) => !tags[p.id] && !later.has(p.id));
  if (!todo.length) { await send(chatId, `🏷 Все посты отмечены (${Object.keys(tags).length}). Спасибо!`, MENUS.settings); return; }
  const p = todo[0], rows = [];
  for (let i = 0; i < dresses.length; i += 2) rows.push(dresses.slice(i, i + 2).map((d) => ({ text: d.name, callback_data: `tag:${p.id}:${d.id}` })));
  rows.push([{ text: "🚫 Нет платья / несколько", callback_data: `tag:${p.id}:none` }, { text: "⏭ Позже", callback_data: `tag:${p.id}:later` }]);
  const caption = `🏷 Какое платье в этом посте? (осталось ${todo.length})`;
  try { await tg("sendPhoto", { chat_id: chatId, photo: p.thumb || p.url, caption, reply_markup: { inline_keyboard: rows } }); }
  catch { await send(chatId, `${caption}\n${p.permalink}`, { reply_markup: { inline_keyboard: rows } }); }
}
export async function handleTag(context, chatId, msgId, data) {
  const m = /^tag:(\d+):(.+)$/.exec(data || ""); if (!m) return "";
  const st = botStore(context), [, mediaId, val] = m;
  if (val === "later") {
    const later = (await st.get(`tags/later/${chatId}`, { type: "json" })) || [];
    later.push(mediaId); await st.setJSON(`tags/later/${chatId}`, later.slice(-200));
    try { await tg("editMessageCaption", { chat_id: chatId, message_id: msgId, caption: "⏭ Позже" }); } catch {}
  } else {
    const tags = (await st.get("tags", { type: "json" })) || {};
    tags[mediaId] = val; await st.setJSON("tags", tags);
    const latest = await loadLatest(context).catch(() => null);
    const name = val === "none" ? "без платья" : (((latest && latest.records.dresses) || []).find((d) => d.id === val) || {}).name || "отмечено";
    try { await tg("editMessageCaption", { chat_id: chatId, message_id: msgId, caption: `✅ ${name}` }); } catch {}
  }
  await sendNextTag(context, chatId);
  return "Сохранено";
}

// ---------- router ----------
// returns { text, menu } ; menu = key of MENUS to show
export async function route(text, context, chatId) {
  const st = botStore(context), t = (text || "").trim(), today = bakuToday();
  const data = async () => { const d = await loadLatest(context); if (!d) throw new Error("В облаке пока нет данных приложения."); return d; };
  const dm = async (f) => {
    const s = await st.get("dm/stats", { type: "json" });
    return s ? await f(s) : "Данные Директа собираются — загляните через час.";
  };
  const pending = await st.get(`await/${chatId}`, { type: "json" });
  if (pending && pending.kind === "cap" && /^\$?\s*\d{2,4}\s*\$?$/.test(t)) {
    await st.delete(`await/${chatId}`);
    return { text: await setCap(context, Number(t.replace(/\D/g, ""))), menu: "ads" };
  }
  if (pending) await st.delete(`await/${chatId}`);
  switch (t) {
    case "/start": case "/menu": case BACK: return { text: "Главное меню 👇", menu: "main" };
    case "📣 Реклама": return { text: "📣 <b>Реклама</b> — выберите раздел 👇", menu: "ads" };
    case "📸 Сторис": return { text: "📸 <b>Сторис</b> — выберите раздел 👇", menu: "stories" };
    case "📊 Статистика": return { text: "📊 <b>Статистика</b> — выберите раздел 👇", menu: "stats" };
    case "💬 Клиентки": return { text: "💬 <b>Клиентки</b> — данные Директа обновляются каждый час 👇", menu: "clients" };
    case "⚙️ Настройки": return { text: "⚙️ <b>Настройки</b> 👇", menu: "settings" };

    case "📈 Отчёт": return { text: await adsReport(context), menu: "ads" };
    case "💰 Лимит в месяц": {
      const S = await getSettings(st);
      const opts = [200, 260, 300, 350, 400].map((v) => ({ text: (v === S.monthlyCap ? "✅ " : "") + "$" + v, callback_data: `cap:${v}` }));
      await send(chatId, `💰 Лимит на месяц сейчас: <b>$${S.monthlyCap}</b>.\nРеклама никогда не потратит больше. Выберите новый или напишите сумму числом:`,
        { reply_markup: { inline_keyboard: [opts.slice(0, 3), opts.slice(3)] } });
      await st.setJSON(`await/${chatId}`, { kind: "cap" });
      return { text: "Новый лимит применяется сразу: бюджет на оставшиеся дни месяца пересчитывается.", menu: "ads" };
    }
    case "⏸ Пауза рекламы": {
      const S = await getSettings(st);
      if (S.paused) return { text: "⏸ Реклама уже на паузе. Чтобы запустить — «▶️ Запуск рекламы».", menu: "ads" };
      await send(chatId, "⏸ Поставить рекламу на паузу?\nОбъявления перестанут показываться, пока вы не нажмёте «▶️ Запуск рекламы».",
        { reply_markup: { inline_keyboard: [[{ text: "⏸ Да, пауза", callback_data: "adpause:yes" }, { text: "Отмена", callback_data: "adpause:no" }]] } });
      return { text: "Подтвердите кнопкой выше 👆", menu: "ads" };
    }
    case "⏯ Пауза / Запуск": // old button from an earlier menu
    case "▶️ Запуск рекламы": {
      const S = await getSettings(st);
      if (!S.paused && t === "▶️ Запуск рекламы") return { text: "▶️ Реклама уже работает.", menu: "ads" };
      if (!S.paused) return { text: "Кнопки обновились: «⏸ Пауза рекламы» и «▶️ Запуск рекламы» 👇", menu: "ads" };
      return { text: await adsPause(context, false), menu: "ads" };
    }
    case "🎯 Объявления": return { text: await adsList(context), menu: "ads" };
    case "➕ Продвигать пост": await promotePicker(context, chatId); return { text: "Нажмите «➕ В рекламу» под постом. Система протестирует его на части бюджета и оставит, если он приносит переписки дешевле.", menu: "ads" };

    case "📋 План на сегодня": return { text: planText(await makePlan(context)), menu: "stories" };
    case "📈 Итоги сторис": return { text: await storyResults(st, context), menu: "stories" };
    case "⏸ Пауза сторис": { const x = (await st.get("stories/settings", { type: "json" })) || {}; await st.setJSON("stories/settings", { ...x, paused: true }); return { text: "⏸ Автосторис на паузе.", menu: "stories" }; }
    case "▶️ Включить сторис": { const x = (await st.get("stories/settings", { type: "json" })) || {}; await st.setJSON("stories/settings", { ...x, paused: false }); return { text: "▶️ Автосторис включены.", menu: "stories" }; }
    case "⏭ Пропустить следующую": return { text: await skipNext(context), menu: "stories" };
    case "🕘 История": return { text: await history(st), menu: "stories" };

    case "💵 Деньги": return { text: money(await data(), today), menu: "stats" };
    case "📱 Instagram": return { text: await instagram(), menu: "stats" };
    case "🔁 Путь клиентки": return { text: funnel(await data(), today), menu: "stats" };
    case "🏆 Конкуренты": return { text: await competitors(context), menu: "stats" };

    case "📥 Новые": return { text: await dm(dmTexts.fresh), menu: "clients" };
    case "⏳ Без ответа": return { text: await dm(dmTexts.waiting), menu: "clients" };
    case "⚡ Скорость ответа": return { text: await dm(dmTexts.speed), menu: "clients" };
    case "⏰ Когда пишут": return { text: await dm(dmTexts.when), menu: "clients" };
    case "🔥 Что спрашивают": return { text: await dm(async (s) => dmTexts.asks(s, await askedNames(context, s))), menu: "clients" };

    case "👥 Кто имеет доступ": {
      const p = await getPeople(st);
      return { text: ["<b>👥 Доступ к боту</b>", ""].concat(p.map((x) => `• ${x.name}${x.role === "owner" ? " (владелец)" : ""}`)).join("\n"), menu: "settings" };
    }
    case "➕ Добавить человека": {
      const code = randomBytes(4).toString("hex").toUpperCase();
      await st.setJSON(`invite/${code}`, { by: String(chatId), until: Date.now() + 30 * 60000 });
      return { text: `Код приглашения: <code>${code}</code>\n\nПусть человек откроет бота, нажмёт Start и отправит этот код. Код действует 30 минут и только один раз.`, menu: "settings" };
    }
    case "🏷 Отметить платья в постах":
      await st.delete(`tags/later/${chatId}`);
      await sendNextTag(context, chatId);
      return { text: "Нажимайте название платья под фото. Можно остановиться в любой момент.", menu: "settings" };
  }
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

