// Daily morning summary to the owner in Telegram.
// Netlify runs scheduled functions only on the published (production) site.
// "0 5 * * *" = 05:00 UTC = 09:00 Baku.
import { botStore, send, bakuToday, loadLatest, todayText, getPeople } from "../lib/telegram.mjs";

export default async (req, context) => {
  const people = await getPeople(botStore(context));
  if (!people.length) return new Response("no owner yet");
  const doc = await loadLatest(context);
  const text = doc ? "Доброе утро! ☀️\n\n" + todayText(doc, bakuToday()) : "Доброе утро! В облаке пока нет данных приложения.";
  for (const p of people) { try { await send(p.chat_id, text); } catch {} }
  return new Response("sent");
};

export const config = { schedule: "0 5 * * *" };
