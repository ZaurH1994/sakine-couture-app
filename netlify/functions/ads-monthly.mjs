// /api/ads/monthly  GET (sync key) — actual Meta ad spend per month in USD since the app started (Aug 2026).
// The phone app turns this into automatic expense lines "Реклама Meta (авто)" at 1.70 ₼ per $.
import { json, checkKey } from "../lib/common.mjs";
import { graph } from "../lib/meta.mjs";
import { AD_ACCOUNT } from "../lib/ads.mjs";
import { bakuToday } from "../lib/telegram.mjs";

const SINCE = "2026-08-01";

export default async (req) => {
  const denied = checkKey(req, "write");
  if (denied) return denied;
  try {
    const j = await graph(`${AD_ACCOUNT}/insights`, {
      fields: "spend", time_increment: "monthly", limit: 100,
      time_range: JSON.stringify({ since: SINCE, until: bakuToday() }),
    });
    const months = (j.data || []).map((r) => ({ month: r.date_start.slice(0, 7), usd: Math.round((parseFloat(r.spend) || 0) * 100) / 100 }));
    return json({ ok: true, months, at: new Date().toISOString() });
  } catch (e) {
    return json({ ok: false, error: String(e.message).slice(0, 200) }, 502);
  }
};

export const config = { path: "/api/ads/monthly" };
