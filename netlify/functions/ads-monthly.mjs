// /api/ads/monthly  GET (sync key) — actual Meta ad spend per month in USD since the app started (Aug 2026).
// The phone app turns this into automatic expense lines "Реклама Meta (авто)" at 1.70 ₼ per $.
import { json, checkKey } from "../lib/common.mjs";
import { graph } from "../lib/meta.mjs";
import { AD_ACCOUNT } from "../lib/ads.mjs";
import { bakuToday } from "../lib/telegram.mjs";
import { FROZEN_MONTHS } from "../lib/history.mjs";

const SINCE = "2026-08-01";

export default async (req) => {
  const denied = checkKey(req, "write");
  if (denied) return denied;
  try {
    const j = await graph(`${AD_ACCOUNT}/insights`, {
      fields: "spend", time_increment: "monthly", limit: 100,
      time_range: JSON.stringify({ since: SINCE, until: bakuToday() }),
    });
    const by = {};
    for (const r of j.data || []) by[r.date_start.slice(0, 7)] = Math.round((parseFloat(r.spend) || 0) * 100) / 100;
    // closed months: never lower than what was recorded before the old campaigns were deleted
    for (const [m, v] of Object.entries(FROZEN_MONTHS)) if (v > 0 && (by[m] || 0) < v) by[m] = v;
    const months = Object.keys(by).sort().map((month) => ({ month, usd: by[month] }));
    return json({ ok: true, months, at: new Date().toISOString() });
  } catch (e) {
    return json({ ok: false, error: String(e.message).slice(0, 200) }, 502);
  }
};

export const config = { path: "/api/ads/monthly" };
