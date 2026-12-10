// Morning business report at 05:00 UTC = 09:00 Baku, to everyone with access.
// Also learns from yesterday's stories and makes today's story plan (one message instead of two).
import { botStore, send, bakuToday, addDays, getPeople } from "../lib/telegram.mjs";
import { graph, IG_USER_ID } from "../lib/meta.mjs";
import { learnFromStories, makePlan, yesterdayStories, loadCandidates } from "../lib/stories.mjs";
import { kpis, kpiText, periodText } from "../lib/kpi.mjs";
import { movedAway } from "../lib/common.mjs";

const AD_ACCOUNT = "act_595503193240347";
const MSG = "onsite_conversion.messaging_conversation_started_7d";
const num = (x) => parseFloat(x) || 0;
const bakuMidnight = (iso) => Math.floor(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), -4) / 1000);

export async function morningReport(context) {
  const st = botStore(context), today = bakuToday(), y = addDays(today, -1), L = ["☀️ <b>Утренний отчёт</b>", ""];
  try { await learnFromStories(context); } catch {}
  try {
    const k = await kpis(context, today);
    L.push(kpiText(k));
    const wdNow = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10))).getUTCDay();
    if (wdNow === 1) L.push(periodText(k, "week"));                 // Mondays: the past week in absolute numbers
    if (today.slice(8) === "01") L.push(periodText(k, "month"));     // 1st: the past month in absolute numbers
    L.push("");
    // daily record of the 4 KPIs (for the trend and, later, the website dashboard) — never overwritten
    const hist = (await st.get("kpi/daily", { type: "json" })) || {};
    if (!hist[today]) { hist[today] = k; await st.setJSON("kpi/daily", hist); }
    // volume first: messages make bookings. Fewer messages than the old average 2 days in a row → say so and why
    const prev = hist[addDays(today, -1)], y2 = prev && prev.perDay ? prev.perDay.y : null, y1 = k.perDay.y, base = k.perDay.base;
    if (y1 != null && y2 != null && y1 < base && y2 < base) {
      const S = (await st.get("ads/settings", { type: "json" })) || {};
      const budget = S.lastDaily || 0, spentY = k.spend.y || 0;
      const why = budget && spentY < 0.8 * budget
        ? `Meta потратила меньше бюджета ($${spentY.toFixed(2)} из $${budget.toFixed(2)}) — недоставка, система добавит недостающее в следующие дни`
        : `бюджет потрачен ($${spentY.toFixed(2)}), значит объявления приносят меньше сообщений — система проверит объявления и время показа`;
      L.push(`⚠️ <b>Мало сообщений 2 дня подряд:</b> ${y2} и ${y1} (обычно было ${base.toFixed(1)} в день). Причина: ${why}.`, "");
    }
  } catch (e) { L.push("🎯 KPI: нет данных (" + String(e.message).slice(0, 60) + ")", ""); }
  try {
    const j = await graph(`${IG_USER_ID}/insights`, { metric: "reach,profile_views,accounts_engaged", metric_type: "total_value", period: "day", since: bakuMidnight(y), until: bakuMidnight(today) });
    const v = Object.fromEntries((j.data || []).map((m) => [m.name, (m.total_value || {}).value || 0]));
    let fol = "";
    try {
      const f = await graph(`${IG_USER_ID}/insights`, { metric: "follower_count", period: "day", since: bakuMidnight(y), until: bakuMidnight(today) });
      const val = f.data && f.data[0] && f.data[0].values && f.data[0].values.slice(-1)[0];
      if (val) fol = ` · новых подписчиков ${val.value}`;
    } catch {}
    L.push(`📱 <b>Instagram вчера:</b> охват ${v.reach}, заходы в профиль ${v.profile_views}${fol}`);
  } catch { L.push("📱 Instagram: нет данных"); }
  try {
    const s = await st.get("dm/stats", { type: "json" });
    if (s) {
      const sp = s.medianReplyMin == null ? "—" : s.medianReplyMin < 60 ? `${Math.round(s.medianReplyMin)} мин` : `${(s.medianReplyMin / 60).toFixed(1)} ч`;
      L.push(`💬 <b>Директ:</b> новых за 7 дней ${s.newWeek}, ждут ответа ${s.unanswered}${s.unanswered ? " ⚠️" : ""}, обычный ответ через ${sp}`);
    }
  } catch {}
  try {
    const rv = await st.get("stories/review", { type: "json" });
    if (rv && rv.date === y) L.push("", rv.text, "");
    else { const ys = await yesterdayStories(context); if (ys && ys.count) L.push(`📸 <b>Сторис вчера:</b> ${ys.count}, охват ${ys.reach}${ys.best ? `, лучшая в ${ys.best}` : ""}`); }
  } catch {}
  // today's ads: which dresses, how much each, and why
  try {
    const S = (await st.get("ads/settings", { type: "json" })) || {};
    if (S.todayPlan && S.todayPlan.length && S.lastRun === today) {
      L.push(`📣 <b>Реклама сегодня</b> (бюджет $${(S.lastDaily || 0).toFixed(2)}):`);
      for (const x of S.todayPlan) L.push(`• «${x.name}»${x.budget != null ? ` — $${x.budget.toFixed(2)}` : ""} — ${x.why}`);
      if (S.todayPlanNote) L.push(`  ${S.todayPlanNote}`);
      if (S.pace) {
        const pc = Math.round(100 * S.pace.forecast / S.pace.cap);
        L.push(`📅 Месяц: потрачено $${S.pace.spent.toFixed(2)} из $${S.pace.cap} · прогноз к концу месяца $${S.pace.forecast.toFixed(0)} (${pc}%)`
          + ` · Meta тратит ${Math.round(S.pace.delivery * 100)}% выделенного${S.pace.delivery < 0.95 ? " — бюджет поднят, чтобы потратить план" : ""}`);
        if (pc < 95) L.push(`⚠️ Прогноз: к концу месяца останется ≈$${(S.pace.cap - S.pace.forecast).toFixed(0)}. Система поднимает дневной бюджет постепенно (до +30% в день), без «слива» в последний день.`);
      }
    } else if (S.paused) L.push("📣 Реклама на паузе.");
  } catch {}
  try {
    const a = await graph(`${AD_ACCOUNT}/insights`, { fields: "spend,actions", date_preset: "yesterday" });
    const r = (a.data && a.data[0]) || {};
    const conv = num(((r.actions || []).find((x) => x.action_type === MSG) || {}).value);
    L.push(num(r.spend) ? `📣 <b>Реклама вчера:</b> $${num(r.spend).toFixed(2)}, переписок ${conv}${conv ? `, $${(num(r.spend) / conv).toFixed(2)} за переписку` : ""}` : "📣 Реклама вчера не работала");
  } catch {}
  try {
    const plan = await makePlan(context);
    const t = plan.slots.filter((s) => s.media).map((s) => s.time);
    L.push("", `📋 <b>Сторис сегодня:</b> ${t.length}${t.length ? " — " + t.join(" · ") : ""}${plan.paused ? " (пауза)" : ""}`);
  } catch (e) { L.push("", "⚠️ План сторис не составлен: " + String(e.message).slice(0, 120)); }
  try {
    const tags = (await st.get("tags", { type: "json" })) || {};
    const left = (await loadCandidates(today)).filter((p) => !tags[p.id]).length;
    if (left) L.push(`🏷 Постов без отметки платья: ${left} — ⚙️ Настройки → 🏷 Отметить платья`);
  } catch {}
  return L.join("\n");
}

export default async (req, context) => {
  if (await movedAway(context)) return new Response("moved to the ZeStudio server");
  const people = await getPeople(botStore(context));
  if (!people.length) return new Response("no owner yet");
  const text = await morningReport(context);
  for (const p of people) { try { await send(p.chat_id, text); } catch {} }
  return new Response("sent");
};

export const config = { schedule: "0 5 * * *" };
