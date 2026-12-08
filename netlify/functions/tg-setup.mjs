// /api/tg/setup — one-time setup, protected by the sync write key.
// 1) pairs the owner: the single private chat that has written to the bot
// 2) registers the webhook with a secret, sets the command menu
// 3) sends a test message.  ?reset=1 forgets the owner (to switch Telegram accounts).
import { json, checkKey } from "../lib/common.mjs";
import { botStore, webhookSecret, tg, send, HELP } from "../lib/telegram.mjs";

export default async (req, context) => {
  const denied = checkKey(req, "write");
  if (denied) return denied;
  const st = botStore(context);
  const url = new URL(req.url);
  try {
    if (url.searchParams.get("reset") === "1") await st.delete("owner");
    let owner = await st.get("owner", { type: "json" });
    if (!owner) {
      await tg("deleteWebhook", { drop_pending_updates: false });
      const ups = await tg("getUpdates", { limit: 100, timeout: 0 });
      const chats = new Map();
      for (const u of ups) {
        const m = u.message || u.edited_message;
        if (m && m.chat && m.chat.type === "private") chats.set(String(m.chat.id), m.chat.first_name || "");
      }
      if (chats.size === 0) return json({ ok: false, step: "pair", detail: "No messages yet: open the bot in Telegram, press Start and write any message, then run setup again." }, 409);
      if (chats.size > 1) return json({ ok: false, step: "pair", detail: `${chats.size} different people wrote to the bot; refusing to guess the owner.` }, 409);
      const [chat_id, first_name] = [...chats.entries()][0];
      owner = { chat_id, first_name, pairedAt: new Date().toISOString() };
      await st.setJSON("owner", owner);
    }
    const hook = `${url.origin}/api/tg/webhook`;
    await tg("setWebhook", { url: hook, secret_token: webhookSecret(), allowed_updates: ["message", "edited_message", "callback_query"], drop_pending_updates: true });
    await tg("setMyCommands", { commands: [
      { command: "today", description: "Что сегодня" },
      { command: "free", description: "Свободные платья (дата по желанию)" },
      { command: "week", description: "Итоги недели" },
      { command: "ads", description: "Реклама" },
      { command: "stories", description: "План сторис на сегодня" },
      { command: "stories_off", description: "Пауза автосторис" },
      { command: "stories_on", description: "Включить автосторис" },
      { command: "help", description: "Помощь" },
    ] });
    const me = await tg("getMe", {});
    await send(owner.chat_id, `Здравствуйте${owner.first_name ? ", " + owner.first_name : ""}! Бот подключён и отвечает только вам.\n\n${HELP}`);
    return json({ ok: true, bot: me.username, paired: true, webhook: hook });
  } catch (e) {
    return json({ ok: false, error: String(e.message).replace(/bot\d+:[\w-]+/g, "bot***") }, 500);
  }
};

export const config = { path: "/api/tg/setup" };
