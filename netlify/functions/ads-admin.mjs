// /api/ads/admin?action=status|dry|run|setup|pause-old   (write key)
// /api/ads/season  GET = stored holiday dates, POST {"events":[{name,start,end,source}]} (write key)
import { json, checkKey } from "../lib/common.mjs";
import { botStore } from "../lib/telegram.mjs";
import { getSettings, saveSettings, manage, log } from "../lib/ads.mjs";
import { writer, setupCampaign, pauseOldCampaigns } from "../lib/ads-write.mjs";
import { zernioOn } from "../lib/zernio.mjs";

export default async (req, context) => {
  const denied = checkKey(req, "write");
  if (denied) return denied;
  const st = botStore(context), url = new URL(req.url);
  try {
    if (url.pathname.endsWith("/season")) {
      if (req.method === "POST") {
        const body = await req.json();
        const ok = Array.isArray(body.events) && body.events.every((e) => e.name && /^\d{4}-\d{2}-\d{2}$/.test(e.start) && /^\d{4}-\d{2}-\d{2}$/.test(e.end) && e.end >= e.start);
        if (!ok) return json({ error: "bad_events" }, 400);
        await st.setJSON("ads/season", { events: body.events, updatedAt: new Date().toISOString() });
        await log(st, `Даты праздников обновлены: ${body.events.map((e) => `${e.name} ${e.start}–${e.end}`).join("; ")}`);
        return json({ ok: true });
      }
      return json((await st.get("ads/season", { type: "json" })) || { events: [] });
    }
    const action = url.searchParams.get("action") || "status";
    if (action === "status") return json({ ...(await getSettings(st)), zernioConnected: zernioOn() });
    if (action === "dry") return json(await manage(context, writer, { dry: true }));
    if (action === "run") return json(await manage(context, writer));
    if (action === "live") return json(await saveSettings(st, { appLive: url.searchParams.get("on") !== "0" }));
    if (action === "pause-old") return json(await pauseOldCampaigns(st));
    if (action === "setup") return json(await setupCampaign(context, st));
    return json({ error: "unknown_action" }, 400);
  } catch (e) {
    return json({ ok: false, error: String(e.message).slice(0, 400) }, 500);
  }
};

export const config = { path: ["/api/ads/admin", "/api/ads/season"] };
