// Daily ad management at 04:40 UTC = 08:40 Baku (before the morning report):
// seasonal questions, on/off, today's budget, keep winners / pause losers, tests, fill free places.
import { manage, seasonPrompts } from "../lib/ads.mjs";
import { writer } from "../lib/ads-write.mjs";

export default async (req, context) => {
  try { await seasonPrompts(context); } catch {}
  try { const r = await manage(context, writer); return new Response(JSON.stringify(r)); }
  catch (e) { return new Response("error: " + e.message); }
};

export const config = { schedule: "40 4 * * *" };
