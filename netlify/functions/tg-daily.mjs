// Daily morning summary to the owner in Telegram.
// Netlify runs scheduled functions only on the published (production) site.
// "0 5 * * *" = 05:00 UTC = 09:00 Baku.
import { botStore, send, bakuToday, loadLatest, todayText } from "../lib/telegram.mjs";

export default async (req, context) => {
  const owner = await botStore(context).get("owner", { type: "json" });
  if (!owner) return new Response("no owner yet");
  const doc = await loadLatest(context);
  const text = doc ? "Доброе утро! ☀️\n\n" + todayText(doc, bakuToday()) : "Доброе утро! В облаке пока нет данных приложения.";
  await send(owner.chat_id, text);
  return new Response("sent");
};

export const config = { schedule: "0 5 * * *" };
