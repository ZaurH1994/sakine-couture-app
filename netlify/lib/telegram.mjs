// Telegram bot helpers for Sakiné Couture.
// The bot token lives only in the Netlify environment variable TELEGRAM_BOT_TOKEN.
// The bot answers ONLY the owner's chat (paired once, stored in Netlify Blobs).
import { getStore } from "@netlify/blobs";
import { createHash } from "node:crypto";
import { deployContext, store as dataStore } from "./common.mjs";

const env = (n) => (globalThis.Netlify && Netlify.env && Netlify.env.get(n)) || process.env[n] || "";
export const botToken = () => env("TELEGRAM_BOT_TOKEN");

export function botStore(context) {
  const name = deployContext(context) === "production" ? "sakine-bot" : "sakine-bot-preview";
  return getStore({ name, consistency: "strong" });
}
// Secret Telegram sends back with every webhook call, so nobody else can call our webhook.
export const webhookSecret = () =>
  createHash("sha256").update("sakine-webhook:" + botToken()).digest("hex").slice(0, 40);

export async function tg(method, body) {
  const t = botToken();
  if (!t) throw new Error("TELEGRAM_BOT_TOKEN is not set");
  const r = await fetch(`https://api.telegram.org/bot${t}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  const j = await r.json().catch(() => ({ ok: false, description: "bad response" }));
  if (!j.ok) throw new Error(`${method}: ${j.description || r.status}`);
  return j.result;
}
export const send = (chat_id, text, extra) =>
  tg("sendMessage", { chat_id, text, parse_mode: "HTML", disable_web_page_preview: true, ...(extra || {}) });

// ---------- dates (Baku) ----------
export function bakuToday(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baku", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
export function addDays(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  const x = new Date(Date.UTC(y, m - 1, d + n));
  return x.toISOString().slice(0, 10);
}
const MON = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
const WD = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
export function human(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${d} ${MON[m - 1]}, ${WD[wd]}`;
}
export function nextWeekday(iso, wd) { // 6 = Saturday
  for (let i = 0; i < 7; i++) {
    const x = addDays(iso, i);
    const [y, m, d] = x.split("-").map(Number);
    if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() === wd) return x;
  }
  return iso;
}
const esc = (s) => String(s == null ? "" : s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const num = (x) => parseFloat(x) || 0;

// ---------- app data ----------
export async function loadLatest(context) {
  return await dataStore(context).get("latest", { type: "json" });
}
function helpers(R) {
  const dress = new Map((R.dresses || []).map((d) => [d.id, d]));
  const client = new Map((R.clients || []).map((c) => [c.id, c]));
  const name = (o) => esc((o.clientId && client.get(o.clientId) && client.get(o.clientId).name) || o.clientName || "—");
  const dname = (id) => esc((dress.get(id) || {}).name || "платье");
  return { dress, name, dname };
}
const live = (b) => b.status !== "cancelled";

export function freeOn(R, iso) {
  const busy = new Set((R.bookings || []).filter((b) => live(b) && b.dateOut <= iso && (b.dateBack || b.dateOut) >= iso).map((b) => b.dressId));
  const active = (R.dresses || []).filter((d) => d.active !== false);
  return { free: active.filter((d) => !busy.has(d.id)), total: active.length };
}

export function todayText(doc, iso) {
  const R = doc.records, h = helpers(R);
  const fit = (R.fittings || []).filter((f) => f.date === iso && f.status === "planned").sort((a, b) => (a.time || "").localeCompare(b.time || ""));
  const out = (R.bookings || []).filter((b) => live(b) && b.dateOut === iso && b.status === "reserved");
  const back = (R.bookings || []).filter((b) => live(b) && b.dateBack === iso && b.status !== "returned");
  const due = (R.bookings || []).filter((b) => (b.status === "reserved" || b.status === "out") && b.dateOut <= addDays(iso, 3) && num(b.price) - num(b.paidTotal) > 0);
  const week = (R.bookings || []).filter((b) => live(b) && b.dateOut > iso && b.dateOut <= addDays(iso, 7));
  const sat = nextWeekday(iso, 6), fs = freeOn(R, sat);
  const L = [`<b>${human(iso)}</b>`, ""];
  L.push(`<b>Примерки:</b> ${fit.length || "нет"}`);
  fit.forEach((f) => L.push(`• ${esc(f.time || "")} ${h.name(f)}${(f.dressIds || []).length ? " — " + f.dressIds.map(h.dname).join(", ") : ""}`));
  L.push(`<b>Выдачи:</b> ${out.length || "нет"}`);
  out.forEach((b) => L.push(`• ${h.name(b)} — ${h.dname(b.dressId)}`));
  L.push(`<b>Возвраты:</b> ${back.length || "нет"}`);
  back.forEach((b) => L.push(`• ${h.name(b)} — ${h.dname(b.dressId)}`));
  if (due.length) {
    L.push(`<b>Доплатить (ближайшие 3 дня):</b>`);
    due.forEach((b) => L.push(`• ${h.name(b)} — ${num(b.price) - num(b.paidTotal)} ₼ (${human(b.dateOut)})`));
  }
  L.push("", `Броней на 7 дней вперёд: ${week.length}`);
  L.push(`Свободно в субботу (${human(sat)}): ${fs.free.length} из ${fs.total}`);
  L.push("", `<i>Данные приложения от ${new Date(doc.savedAt).toLocaleString("ru-RU", { timeZone: "Asia/Baku", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</i>`);
  return L.join("\n");
}

export function freeText(doc, iso) {
  const R = doc.records, f = freeOn(R, iso);
  // most-rented first (by number of past rentals)
  const count = new Map();
  (R.bookings || []).filter(live).forEach((b) => count.set(b.dressId, (count.get(b.dressId) || 0) + 1));
  const list = f.free.sort((a, b) => (count.get(b.id) || 0) - (count.get(a.id) || 0));
  const L = [`<b>Свободно ${human(iso)}: ${list.length} из ${f.total}</b>`, ""];
  list.forEach((d) => L.push(`• ${esc(d.name)}${d.size ? " · " + esc(d.size) : ""}${d.rentPrice ? " · " + num(d.rentPrice) + " ₼" : ""}`));
  return L.join("\n");
}

export function weekText(doc, iso) {
  const R = doc.records, from = addDays(iso, -6);
  const pay = (R.payments || []).filter((p) => p.date >= from && p.date <= iso);
  const sum = pay.reduce((s, p) => s + num(p.amount), 0);
  const fits = (R.fittings || []).filter((f) => f.date >= from && f.date <= iso);
  const came = fits.filter((f) => f.status === "came").length;
  const outs = (R.bookings || []).filter((b) => live(b) && b.dateOut >= from && b.dateOut <= iso);
  const exp = (R.expenses || []).filter((e) => e.date >= from && e.date <= iso).reduce((s, e) => s + num(e.amount), 0);
  return [
    `<b>Неделя: ${human(from)} — ${human(iso)}</b>`, "",
    `Оплаты: <b>${sum} ₼</b> (${pay.length})`,
    `Расходы: ${exp} ₼`,
    `Примерки: ${fits.length}, пришли: ${came}`,
    `Выдачи: ${outs.length}`,
    "",
    "<i>Instagram и реклама появятся здесь после подключения ключа Meta к сайту.</i>",
  ].join("\n");
}

export const HELP = [
  "<b>Sakiné · помощник</b>",
  "",
  "/today — что сегодня (примерки, выдачи, возвраты, доплаты)",
  "/free — свободные платья в ближайшую субботу",
  "/free 2026-12-20 — свободные платья на дату",
  "/week — итоги недели",
  "/ads — реклама",
  "/stories — план сторис на сегодня",
  "/stories_off · /stories_on — пауза / включить автосторис",
  "",
  "Можно писать и словами: «сегодня», «свободно 20.12», «неделя».",
].join("\n");

// Accepts 2026-12-20, 20.12, 20.12.2026, 20/12
export function parseDate(s, today) {
  s = (s || "").trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/))) return s;
  if ((m = s.match(/^(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?$/))) {
    let y = m[3] ? +m[3] : +today.slice(0, 4);
    if (y < 100) y += 2000;
    const iso = `${y}-${String(+m[2]).padStart(2, "0")}-${String(+m[1]).padStart(2, "0")}`;
    if (!m[3] && iso < today) return `${y + 1}${iso.slice(4)}`;
    return iso;
  }
  return null;
}

// Everyone who may use the bot: the paired owner + people invited with a one-time code.
export async function getPeople(st) {
  let people = (await st.get("people", { type: "json" })) || [];
  const owner = await st.get("owner", { type: "json" });
  if (owner && !people.some((p) => String(p.chat_id) === String(owner.chat_id)))
    people = [{ chat_id: String(owner.chat_id), name: owner.first_name || "Владелец", role: "owner" }, ...people];
  return people;
}
