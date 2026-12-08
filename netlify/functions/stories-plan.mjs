// Daily story plan at 05:30 UTC = 09:30 Baku: learn from yesterday, pick today's 5 slots and posts,
// and send the plan to the owner in Telegram.
import { botStore, send, getPeople } from "../lib/telegram.mjs";
import { makePlan, learnFromStories, planText } from "../lib/stories.mjs";

export default async (req, context) => {
  const people = await getPeople(botStore(context));
  if (!people.length) return new Response("no owner");
  const all = async (t) => { for (const p of people) { try { await send(p.chat_id, t); } catch {} } };
  try { await learnFromStories(context); } catch {}
  try {
    const plan = await makePlan(context);
    await all(planText(plan) + "\n\nЗа 15 минут до каждой пришлю превью с кнопкой ❌.");
  } catch (e) {
    await all("⚠️ Не получилось составить план сторис: " + String(e.message).slice(0, 200));
  }
  return new Response("ok");
};

export const config = { schedule: "30 5 * * *" };
