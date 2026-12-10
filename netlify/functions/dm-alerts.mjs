// Every 15 minutes: remind the team in Telegram about clients waiting for a reply (after 1 h, 3 h, 6 h, 1, 2, 3 days).
import { replyAlerts } from "../lib/dm.mjs";
import { botStore, send, getPeople } from "../lib/telegram.mjs";
import { movedAway } from "../lib/common.mjs";

export default async (req, context) => {
  if (await movedAway(context)) return new Response("moved to the ZeStudio server");
  const people = await getPeople(botStore(context));
  if (!people.length) return new Response("no owner");
  const sendAll = async (text) => { for (const p of people) { try { await send(p.chat_id, text); } catch {} } };
  return new Response(await replyAlerts(context, sendAll).catch((e) => "error: " + e.message));
};

export const config = { schedule: "*/15 * * * *" };
