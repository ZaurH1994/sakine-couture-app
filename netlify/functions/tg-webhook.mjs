// /api/tg/webhook — Telegram calls this for every message to the bot.
// Only the paired owner's chat gets answers; everything else is ignored.
import { json } from "../lib/common.mjs";
import {
  botStore, webhookSecret, send, bakuToday, nextWeekday, parseDate,
  loadLatest, todayText, freeText, weekText, HELP,
} from "../lib/telegram.mjs";

export async function handleText(text, context) {
  const t = (text || "").trim();
  const low = t.toLowerCase().replace(/@\w+/, "");
  const today = bakuToday();
  if (/^\/?(start|help|помощь)\b/.test(low)) return HELP;
  if (/^\/ads\b|^реклама/.test(low))
    return "Реклама: сейчас только просмотр. Отчёты и предложения появятся здесь после подключения ключа Meta к сайту.";
  const known = /^\/(today|week|free)\b|^(сегодня|недел|свободн)/.test(low);
  if (!known) return "Не поняла 🙂\n\n" + HELP;
  const doc = await loadLatest(context);
  if (!doc) return "В облаке пока нет данных приложения.";
  if (/^\/today\b|^сегодня/.test(low)) return todayText(doc, today);
  if (/^\/week\b|^недел/.test(low)) return weekText(doc, today);
  const m = low.match(/^(?:\/free|свободн\S*)\s*(.*)$/);
  if (m) {
    const iso = m[1] ? parseDate(m[1], today) : nextWeekday(today, 6);
    if (!iso) return "Не поняла дату. Пример: /free 2026-12-20 или «свободно 20.12».";
    return freeText(doc, iso);
  }
  return "Не поняла 🙂\n\n" + HELP;
}

export default async (req, context) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (req.headers.get("x-telegram-bot-api-secret-token") !== webhookSecret()) return json({ error: "forbidden" }, 403);
  let u;
  try { u = await req.json(); } catch { return json({ ok: true }); }
  const owner = await botStore(context).get("owner", { type: "json" });
  const msg = u.message || u.edited_message;
  const chatId = msg && msg.chat && msg.chat.id;
  if (!owner || !chatId || String(chatId) !== String(owner.chat_id)) return json({ ok: true }); // silent for strangers
  try {
    await send(chatId, await handleText(msg.text, context));
  } catch (e) {
    try { await send(chatId, "Ошибка: " + String(e.message).slice(0, 200)); } catch {}
  }
  return json({ ok: true });
};

export const config = { path: "/api/tg/webhook" };
