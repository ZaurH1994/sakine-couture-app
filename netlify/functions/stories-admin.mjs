// /api/stories/admin?action=plan|replan|status  (write key) — manual control and checks.
import { json, checkKey } from "../lib/common.mjs";
import { botStore, send } from "../lib/telegram.mjs";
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
      const owner = await st.get("owner", { type: "json" });
      if (owner) await send(owner.chat_id, planText(plan) + "\n\nЗа 15 минут до каждой пришлю превью с кнопкой ❌.");
      return json({ ok: true, slots: plan.slots.map((s) => ({ time: s.time, kind: s.media && s.media.kind, state: s.state })) });
    }
    const plan = await st.get(`stories/plan/${bakuToday()}`, { type: "json" });
    const settings = (await st.get("stories/settings", { type: "json" })) || {};
    return json({ ok: true, paused: !!settings.paused, plan: plan && plan.slots.map((s) => ({ time: s.time, state: s.state, error: s.error })) });
  } catch (e) {
    return json({ ok: false, error: String(e.message).slice(0, 300) }, 500);
  }
};

export const config = { path: "/api/stories/admin" };
