// /api/stories/admin?action=plan|replan|status  (write key) — manual control and checks.
import { json, checkKey } from "../lib/common.mjs";
import { botStore, send, getPeople } from "../lib/telegram.mjs";
import { makePlan, planText } from "../lib/stories.mjs";
import { bakuToday } from "../lib/telegram.mjs";

export default async (req, context) => {
  const denied = checkKey(req, "write");
  if (denied) return denied;
  const action = new URL(req.url).searchParams.get("action") || "status";
  const st = botStore(context);
  try {
    if (action === "plan" || action === "replan") {
      const plan = await makePlan(context, { force: action === "replan" });
      for (const p of await getPeople(st)) { try { await send(p.chat_id, planText(plan) + "\n\nЗа 15 минут до каждой пришлю превью с кнопкой ❌."); } catch {} }
      return json({ ok: true, slots: plan.slots.map((s) => ({ time: s.time, kind: s.media && s.media.kind, state: s.state })) });
    }
    // posts wrongly marked "refused" while reels were sent the old way (8 Dec 2026) can be cleared
    if (action === "clear-bad") { const before = (await st.get("stories/bad", { type: "json" })) || []; await st.setJSON("stories/bad", []); return json({ ok: true, cleared: before.length }); }
    const plan = await st.get(`stories/plan/${bakuToday()}`, { type: "json" });
    const settings = (await st.get("stories/settings", { type: "json" })) || {};
    return json({ ok: true, paused: !!settings.paused, plan: plan && plan.slots.map((s) => ({ time: s.time, state: s.state, kind: s.media && s.media.kind, media: s.media && s.media.id, permalink: s.media && s.media.permalink, container: s.container, error: s.error, errors: s.errors })) });
  } catch (e) {
    return json({ ok: false, error: String(e.message).slice(0, 300) }, 500);
  }
};

export const config = { path: "/api/stories/admin" };
