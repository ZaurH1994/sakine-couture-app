// Daily ad management at 04:40 UTC = 08:40 Baku (before the morning report):
// seasonal questions, on/off, today's budget, keep winners / pause losers, tests, fill free places.
import { manage, seasonPrompts } from "../lib/ads.mjs";
import { writer } from "../lib/ads-write.mjs";
import { botStore, getPeople, send } from "../lib/telegram.mjs";
import { movedAway } from "../lib/common.mjs";

export default async (req, context) => {
  if (await movedAway(context)) return new Response("moved to the ZeStudio server");
  try { await seasonPrompts(context); } catch {}
  try {
    const r = await manage(context, writer);
    // anything that failed or needs attention goes to Telegram immediately
    const urgent = (r.changes || []).filter((c) => /^(⚠️|⛔)/.test(c));
    if (urgent.length) for (const p of await getPeople(botStore(context))) { try { await send(p.chat_id, "📣 <b>Реклама — внимание</b>\n" + urgent.join("\n")); } catch {} }
    return new Response(JSON.stringify(r));
  }
  catch (e) { return new Response("error: " + e.message); }
};

export const config = { schedule: "40 4 * * *" };
