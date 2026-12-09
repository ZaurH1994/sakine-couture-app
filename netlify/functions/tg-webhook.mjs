// /api/tg/webhook — Telegram calls this for every message / button press.
// Only people on the access list get answers; a stranger can only join with a one-time invite code.
import { json } from "../lib/common.mjs";
import { botStore, webhookSecret, send, tg } from "../lib/telegram.mjs";
import { route, MENUS, isAllowed, tryInvite, handleTag, capAnswer, adPauseAnswer } from "../lib/menu.mjs";
import { seasonAnswer } from "../lib/ads.mjs";
import { reject, sharedByHand } from "../lib/stories.mjs";
import { ownerCallback } from "../lib/slots.mjs";

export default async (req, context) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (req.headers.get("x-telegram-bot-api-secret-token") !== webhookSecret()) return json({ error: "forbidden" }, 403);
  let u;
  try { u = await req.json(); } catch { return json({ ok: true }); }
  const st = botStore(context);

  if (u.callback_query) {
    const q = u.callback_query, chat = q.message && q.message.chat && q.message.chat.id;
    let text = "";
    if (chat && (await isAllowed(st, chat))) {
      const d = q.data || "";
      if (d.startsWith("tag:")) text = await handleTag(context, chat, q.message.message_id, d);
      if (d.startsWith("adpause:")) text = await adPauseAnswer(context, chat, q.message.message_id, d);
      if (d.startsWith("cap:")) text = await capAnswer(context, d);
      if (/^(pk|du|pm|pr|pc|oe):/.test(d)) text = await ownerCallback(context, chat, q.message.message_id, d);
      if (d.startsWith("season:")) {
        text = await seasonAnswer(context, d);
        try { await tg("editMessageReplyMarkup", { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }); } catch {}
        if (text) { try { await send(chat, "✅ " + text); } catch {} }
      }
      const sh = /^shr:(\d{4}-\d{2}-\d{2}):(\d+)$/.exec(d);
      if (sh) text = await sharedByHand(context, sh[1], Number(sh[2]));
      const m = /^rej:(\d{4}-\d{2}-\d{2}):(\d+)$/.exec(q.data || "");
      if (m) {
        text = await reject(context, m[1], Number(m[2]));
        if (text === "Отклонено") {
          try { await tg("editMessageCaption", { chat_id: chat, message_id: q.message.message_id, caption: "❌ Отклонено" }); } catch {}
        }
      }
    }
    try { await tg("answerCallbackQuery", { callback_query_id: q.id, text }); } catch {}
    return json({ ok: true });
  }

  const msg = u.message || u.edited_message;
  const chatId = msg && msg.chat && msg.chat.id;
  if (!chatId || (msg.chat.type && msg.chat.type !== "private")) return json({ ok: true });
  if (!(await isAllowed(st, chatId))) {
    if (await tryInvite(st, chatId, msg.chat.first_name, msg.text)) {
      await send(chatId, "Добро пожаловать! Доступ открыт. Главное меню 👇", MENUS.main);
    }
    return json({ ok: true }); // silent for strangers
  }
  try {
    const r = await route(msg.text, context, chatId);
    await send(chatId, r.text, MENUS[r.menu || "main"]);
  } catch (e) {
    try { await send(chatId, "⚠️ " + String(e.message).slice(0, 200), MENUS.main); } catch {}
  }
  return json({ ok: true });
};

export const config = { path: "/api/tg/webhook" };
