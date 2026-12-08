// Story results engine — the goal is MESSAGES, not views.
//
// For every story the system posts:
//   +1 h, +3 h, +22 h  Instagram numbers: reach, replies (messages written straight from the story), shares,
//                      profile visits, follows, taps forward / back / exits.
//   next morning       messages it brought: replies to the story + NEW conversations in the 3 hours after it,
//                      compared with what is normal for that weekday and hour (same window, previous 8 weeks).
//
// What is learned (all "shrunk" towards the average so one lucky story never decides):
//   per post, per dress, per format (photo / video), per weekday-hour → messages per story.
// What changes automatically:
//   during the day  — after +1 h: a story that is clearly weak (few viewers, many exits, no replies) makes the
//                     remaining stories of the day switch to the stronger format, when a strong alternative exists;
//                     a story with 2+ replies in its first hour marks its dress "hot" (it gets priority tomorrow);
//   every morning   — tomorrow's posts and hours are ranked by messages per story; how many stories a day
//                     (3–5) follows whether the last story of the day still brings messages.
// Everything is reported at 09:00 in Telegram, with what was changed and why.
import { graph } from "./meta.mjs";
import { botStore, addDays, human } from "./telegram.mjs";

const SNAPS = [["m1", 60], ["m3", 180], ["final", 22 * 60]];   // minutes after posting
const WINDOW_MIN = 180;                                          // a story "owns" new conversations for 3 hours
const PRIOR = 3;                                                 // stories of evidence before a post/hour counts fully
const num = (x) => Number(x) || 0;

// ---------- Instagram numbers for one story ----------
export async function storyInsights(storyId) {
  const out = {};
  const basic = await graph(`${storyId}/insights`, { metric: "reach,replies,shares,total_interactions,follows,profile_visits" }).catch(() => null)
    || await graph(`${storyId}/insights`, { metric: "reach,replies,shares,total_interactions" }).catch(() => ({ data: [] }));
  for (const m of basic.data || []) out[m.name] = num(m.values && m.values[0] && m.values[0].value) || num(m.total_value && m.total_value.value);
  try {
    const nav = await graph(`${storyId}/insights`, { metric: "navigation", breakdown: "story_navigation_action_type" });
    for (const r of ((nav.data && nav.data[0] && nav.data[0].total_value && nav.data[0].total_value.breakdowns && nav.data[0].total_value.breakdowns[0]) || {}).results || [])
      out[String(r.dimension_values[0]).toLowerCase()] = num(r.value);        // tap_forward, tap_back, tap_exit, swipe_forward
  } catch {}
  return out;
}

// collect snapshots for stories posted in the last 24 h (called from the 5-minute story tick; cheap: only when due)
export async function collectSnapshots(st, plan, now = new Date()) {
  let changed = false;
  for (const s of plan.slots) {
    if (s.state !== "published" || !s.storyId || !s.publishedAt) continue;
    const age = (now - new Date(s.publishedAt)) / 60000;
    for (const [k, min] of SNAPS) {
      if (s[k] || age < min || age > 24 * 60) continue;
      try { s[k] = { ...(await storyInsights(s.storyId)), at: now.toISOString() }; changed = true; } catch {}
    }
  }
  return changed;
}

// ---------- messages a story brought ----------
// starts: sorted list of conversation starts (minutes since 1970), from DM stats.
export function countIn(starts, from, to) { let n = 0; for (const t of starts) { if (t >= from && t < to) n++; else if (t >= to) break; } return n; }
export function baseline(starts, fromMin, weeks = 8) {
  let sum = 0, k = 0;
  for (let w = 1; w <= weeks; w++) {
    const f = fromMin - w * 7 * 1440;
    if (starts.length && f < starts[0]) break;                     // no DM data that far back yet
    sum += countIn(starts, f, f + WINDOW_MIN); k++;
  }
  return k ? sum / k : null;
}
export function storyMessages(s, starts, storyReplies = {}) {
  const t0 = Math.round(new Date(s.publishedAt).getTime() / 60000);
  const replies = Math.max(num(storyReplies[s.storyId]), num((s.final || s.m3 || s.m1 || {}).replies));
  const after = countIn(starts, t0, t0 + WINDOW_MIN), base = baseline(starts, t0);
  const uplift = base == null ? 0 : Math.max(0, after - base);
  return { replies, after, base: base == null ? null : Number(base.toFixed(1)), msgs: Number((replies + uplift).toFixed(1)) };
}

// ---------- learning ----------
const shrink = (sum, n, avg) => (sum + PRIOR * avg) / (n + PRIOR);
export function addResult(L, s, res, weekday) {
  L.media = L.media || {}; L.dress = L.dress || {}; L.kind = L.kind || {}; L.wdh = L.wdh || {}; L.all = L.all || { n: 0, msgs: 0, reach: 0 };
  const reach = num((s.final || s.m3 || {}).reach);
  const add = (bucket, id) => { const x = bucket[id] || { n: 0, msgs: 0, reach: 0 }; x.n++; x.msgs += res.msgs; x.reach += reach; bucket[id] = x; };
  add(L.media, s.media.id); if (s.media.dress) add(L.dress, s.media.dress); add(L.kind, s.media.kind || "IMAGE");
  add(L.wdh, `${weekday}:${s.time.slice(0, 2)}`);
  L.all.n++; L.all.msgs += res.msgs; L.all.reach += reach;
}
// messages per story, pulled to the average until there is evidence
export function msgRate(L, bucket, id) {
  const avg = L.all && L.all.n ? L.all.msgs / L.all.n : 0, x = (L[bucket] || {})[id];
  return x ? shrink(x.msgs, x.n, avg) : avg;
}

// ---------- during the day: react to a clearly weak or a hot story ----------
export function intradayDecision(plan, i, L, backups = []) {
  const s = plan.slots[i], m = s.m1; if (!m) return null;
  const reaches = plan.slots.filter((x) => x.m1).map((x) => num(x.m1.reach));
  const typical = L.all && L.all.n ? L.all.reach / L.all.n * 0.6 : null;          // a story's 1 h reach is ~60% of its final
  const exitRate = num(m.reach) ? num(m.tap_exit) / num(m.reach) : 0;
  const weak = typical != null && num(m.reach) < 0.5 * typical && !num(m.replies) && exitRate > 0.25;
  const hot = num(m.replies) >= 2;
  const out = { hot: hot ? (s.media.dress || s.media.id) : null, swaps: [] };
  if (weak) {
    const other = (s.media.kind === "VIDEO") ? "IMAGE" : "VIDEO";
    if (msgRate(L, "kind", other) > msgRate(L, "kind", s.media.kind)) {
      for (let j = i + 1; j < plan.slots.length; j++) {
        const later = plan.slots[j];
        if (later.state !== "planned" || !later.media || later.media.kind !== s.media.kind) continue;
        const k = backups.findIndex((b) => b.kind === other);
        if (k < 0) break;
        out.swaps.push({ slot: j, from: later.media, to: backups.splice(k, 1)[0] });
      }
    }
  }
  return (out.hot || out.swaps.length) ? out : null;
}

// ---------- the 09:00 review of yesterday ----------
export function reviewText(plan, results, L, changes = []) {
  const pub = plan.slots.filter((s) => s.state === "published");
  const L1 = ["📸 <b>Сторис вчера</b>"];
  if (!pub.length) return [...L1, "Не было опубликованных сторис."].join("\n");
  let total = 0;
  pub.forEach((s, k) => {
    const r = results[k] || {}, f = s.final || s.m3 || s.m1 || {};
    total += r.msgs || 0;
    const exit = num(f.reach) ? Math.round(100 * num(f.tap_exit) / num(f.reach)) : null;
    L1.push(`${(r.msgs || 0) >= 1 ? "🟢" : (r.replies || r.after) ? "🟡" : "⚪️"} ${s.time} ${s.media.kind === "VIDEO" ? "видео" : "фото"}${s.media.permalink ? ` <a href="${s.media.permalink}">пост</a>` : ""}: охват ${num(f.reach)}`
      + `${exit != null ? `, ушли ${exit}%` : ""}, ответы ${r.replies || 0}, новых переписок за 3 ч ${r.after || 0}${r.base != null ? ` (обычно ${r.base})` : ""}`);
  });
  const avg = L.all && L.all.n ? L.all.msgs / L.all.n : null;
  L1.push(`Итого сторис принесли ≈ <b>${total.toFixed(1)}</b> переписок${avg != null ? ` · в среднем ${avg.toFixed(2)} на сторис` : ""}`);
  const kv = ["IMAGE", "VIDEO"].map((k) => [k, (L.kind || {})[k]]).filter(([, x]) => x && x.n >= 3);
  if (kv.length === 2) L1.push(`Фото: ${msgRate(L, "kind", "IMAGE").toFixed(2)} · видео: ${msgRate(L, "kind", "VIDEO").toFixed(2)} переписки на сторис`);
  if (changes.length) L1.push("", "<b>Что система изменила:</b>", ...changes.map((c) => "• " + c));
  return L1.join("\n");
}

export const _test = { shrink };
export { WINDOW_MIN };
export function fmtDay(d) { return human(d); }
export function weekdayOf(iso) { return new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10))).getUTCDay(); }
export function daysAgo(iso, n) { return addDays(iso, -n); }
