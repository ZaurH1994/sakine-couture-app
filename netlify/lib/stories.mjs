import { createHmac } from "node:crypto";
// Automatic Instagram Stories from existing posts and reels.
// Plan once a day (5 slots), preview in Telegram 15 min before each slot with a Reject button,
// publish automatically unless rejected.
import { graph, IG_USER_ID } from "./meta.mjs";
import { botStore, send, tg, bakuToday, addDays, getPeople } from "./telegram.mjs";
import { loadLatest } from "./telegram.mjs";
import { collectSnapshots, intradayDecision, storyInsights, storyMessages, addResult, msgRate, reviewText, weekdayOf } from "./story-outcomes.mjs";

export const SLOTS_PER_DAY = 5;
const NOTICE_MIN = 15;           // the file is prepared 15 min before (Instagram needs time for videos)
const TELL_MIN = 5;              // the Telegram message comes 5 min before
const REPEAT_DAYS = 14;
const EARLIEST = 10, LATEST = 23;          // Baku hours allowed
const MIN_GAP_H = 2;
// Measured 8 Dec 2026 from 1,897 client DMs (Baku hours) — seed until story data accumulates.
const DM_HOURS = { 11: 131, 12: 115, 17: 123, 21: 140, 22: 157, 23: 134 };

// ---------- time helpers ----------
const BAKU_OFFSET_H = 4; // Azerbaijan has no daylight saving time
export const bakuHourNow = (d = new Date()) => (d.getUTCHours() + BAKU_OFFSET_H) % 24 + d.getUTCMinutes() / 60;
export function slotToUtc(iso, hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  const [y, mo, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h - BAKU_OFFSET_H, m));
}
function pacificToBakuShift(date = new Date()) {
  const p = new Date(date.toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
  const b = new Date(date.toLocaleString("en-US", { timeZone: "Asia/Baku" }));
  return Math.round((b - p) / 3600000);
}
function seeded(seedStr) { // small deterministic PRNG per day
  let h = 2166136261;
  for (const c of seedStr) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909)) >>> 0) / 4294967296;
}

// ---------- 1) choose the hours ----------
// Each weekday has its own hours: the DM pattern of THAT weekday and the reach of stories posted on THAT weekday,
// both pulled towards the all-days pattern until that weekday has enough data of its own.
export function weekdayDm(dmAll = {}, dmWd = {}, prior = 40) {
  const totA = Object.values(dmAll).reduce((a, b) => a + b, 0), totW = Object.values(dmWd).reduce((a, b) => a + b, 0);
  if (!totA) return dmWd;
  const out = {};
  for (let h = 0; h < 24; h++) out[h] = ((dmWd[h] || 0) + prior * (dmAll[h] || 0) / totA) / (totW + prior);
  return out;
}
export function weekdayReach(all = {}, wd = {}, prior = 3) {
  const out = {};
  for (const h of new Set([...Object.keys(all), ...Object.keys(wd)])) {
    const a = all[h] || { sum: 0, n: 0 }, w = wd[h] || { sum: 0, n: 0 }, avgA = a.n ? a.sum / a.n : 0;
    out[h] = { sum: w.sum + prior * avgA, n: w.n + prior };
  }
  return out;
}
export function scoreHours({ online = {}, dm = DM_HOURS, storyReach = {} }) {
  const norm = (o) => { const m = Math.max(1e-9, ...Object.values(o)); return (h) => (o[h] || 0) / m; };
  const on = norm(online), dmN = norm(dm);
  const hasStory = Object.keys(storyReach).length >= 5;
  const sr = norm(Object.fromEntries(Object.entries(storyReach).map(([h, v]) => [h, v.sum / Math.max(1, v.n)])));
  const s = {};
  for (let h = EARLIEST; h <= LATEST; h++) s[h] = hasStory ? 0.4 * on(h) + 0.3 * dmN(h) + 0.3 * sr(h) : 0.6 * on(h) + 0.4 * dmN(h);
  return s;
}
export function pickSlots(scores, n = SLOTS_PER_DAY) {
  const hours = Object.keys(scores).map(Number).sort((a, b) => scores[b] - scores[a]);
  let gap = MIN_GAP_H, chosen = [];
  while (gap >= 1 && chosen.length < n) {
    chosen = [];
    for (const h of hours) if (chosen.every((c) => Math.abs(c - h) >= gap)) chosen.push(h);
    chosen = chosen.slice(0, n);
    if (chosen.length < n) gap -= 1; else break;
  }
  return chosen.sort((a, b) => a - b).map((h) => `${String(h).padStart(2, "0")}:${h === LATEST ? "15" : "00"}`);
}

// ---------- 2) choose the posts: self-learning, aimed at bookings ----------
// Stories per day (Sun..Sat): more on the busiest DM days (Fri, Sat, Mon), 3–5 always.
const BASE_COUNT = { 0: 5, 1: 5, 2: 3, 3: 3, 4: 4, 5: 5, 6: 5 };   // strong: Fri, Sat, Sun, Mon
export function storiesCount(iso, adj = 0) {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.max(3, Math.min(5, BASE_COUNT[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] + adj));
}
export function scorePost(m) {
  const i = m.ins || {};
  return (i.reach || 0) + 3 * (i.saved || 0) + 3 * (i.shares || 0) + (i.total_interactions || 0);
}
// Score each post: how strong it is organically, how it did as a story, how much money its dress makes,
// plus a small "try me" bonus for posts rarely shown, so the system keeps discovering what works.
export function rankCandidates(cands, { learn = {}, tags = {}, dressValue = {}, demand = {}, msgLearn = null, hot = {}, tiers = {}, today = "" } = {}) {
  const media = learn.media || {};
  const byMsg = msgLearn && msgLearn.all && msgLearn.all.n >= 10;     // enough stories measured by messages
  const org = cands.map(scorePost), orgMax = Math.max(1, ...org);
  const perf = cands.map((c) => { const L = media[c.id]; return L && L.n ? (L.reach + 5 * L.int) / L.n : null; });
  const perfMax = Math.max(1, ...perf.filter((x) => x != null));
  const shows = Object.values(media).reduce((s, x) => s + x.n, 0);
  const dressOf = (c) => (tags[c.id] && tags[c.id] !== "none" ? tags[c.id] : null);
  return cands.map((c, i) => {
    const dress = tags[c.id] && tags[c.id] !== "none" ? tags[c.id] : null;
    const o = org[i] / orgMax;
    let p = perf[i] != null ? perf[i] / perfMax : o;            // not yet shown as a story: assume its organic strength
    if (byMsg) {                                                     // the goal is messages: rank by messages per story
      const avg = msgLearn.all.msgs / msgLearn.all.n || 1e-9;
      const mr = Math.max(msgRate(msgLearn, "media", c.id), dressOf(c) ? msgRate(msgLearn, "dress", dressOf(c)) : 0);
      p = Math.min(1, 0.5 * mr / avg);                               // 1.0 = twice the average story
    }
    const v = dress ? (dressValue[dress] != null ? dressValue[dress] : 0.5) : 0.4;
    const q = Math.max(demand[c.id] || 0, dress ? demand[dress] || 0 : 0); // what clients ask for in DMs
    const n = (media[c.id] || {}).n || 0;
    const explore = 0.15 * Math.sqrt(Math.log(shows + 2) / (n + 1));
    const isHot = (dress && hot[dress]) || hot[c.id] ? 0.15 : 0;     // 2+ replies in a story's first hour yesterday
    const tier = tiers[c.id];                                        // passed a step-up test in the last 14 days → stays strong
    const stepUp = tier && tier.result === "pass" && (!today || tier.date >= addDays(today, -14)) ? 0.15 : 0;
    return { ...c, dress, score: (byMsg ? 0.15 * o + 0.45 * p + 0.2 * v + 0.2 * q : 0.25 * o + 0.3 * p + 0.25 * v + 0.2 * q) + explore + isHot + stepUp };
  }).sort((a, b) => b.score - a.score);
}
// Rules: same post not within 14 days; same dress max once a day and 3 times a week; no format over 60% of the day.
export function pickPosts(ranked, { history = [], bad = [], today, n = 5 }) {
  const recent = new Set(history.filter((h) => h.date >= addDays(today, -REPEAT_DAYS)).map((h) => h.mediaId));
  const week = {}; history.filter((h) => h.date >= addDays(today, -6) && h.dressId).forEach((h) => { week[h.dressId] = (week[h.dressId] || 0) + 1; });
  const badSet = new Set(bad), out = [], dressToday = new Set(), maxKind = Math.ceil(n * 0.6);
  for (const relax of [false, true]) {               // relax = allow an older repeat if the account runs short
    for (const c of ranked) {
      if (out.length >= n) break;
      if (out.includes(c) || badSet.has(c.id) || (!relax && recent.has(c.id))) continue;
      if (c.dress && (dressToday.has(c.dress) || (week[c.dress] || 0) >= 3)) continue;
      if (out.filter((x) => x.kind === c.kind).length >= maxKind) continue;
      out.push(c); if (c.dress) dressToday.add(c.dress);
    }
  }
  for (const c of ranked) { if (out.length >= n) break; if (!out.includes(c) && !badSet.has(c.id)) out.push(c); }
  const v = out.filter((c) => c.kind === "VIDEO"), p = out.filter((c) => c.kind !== "VIDEO"), mixed = [];
  while (v.length || p.length) { if (p.length) mixed.push(p.shift()); if (v.length) mixed.push(v.shift()); }
  return { chosen: mixed.slice(0, n), backups: ranked.filter((c) => !out.includes(c) && !badSet.has(c.id)).slice(0, 6) };
}
// DM demand per post and per dress (30 days), scaled 0..1.
export function demandMap(stats, tags = {}) {
  const raw = {};
  for (const [post, n] of Object.entries((stats && stats.asked) || {})) {
    raw[post] = (raw[post] || 0) + n;
    const d = tags[post]; if (d && d !== "none") raw[d] = (raw[d] || 0) + n;
  }
  const mx = Math.max(1, ...Object.values(raw)), out = {};
  for (const [k, v] of Object.entries(raw)) out[k] = v / mx;
  return out;
}
// Money per dress from the app (last 180 days): revenue + 40 ₼ per rental, scaled 0..1.
export function dressValues(records, today) {
  if (!records) return {};
  const from = addDays(today, -180), agg = {};
  (records.bookings || []).filter((b) => b.status !== "cancelled" && b.dateOut >= from)
    .forEach((b) => { agg[b.dressId] = (agg[b.dressId] || 0) + (parseFloat(b.price) || 0) + 40; });
  const mx = Math.max(1, ...Object.values(agg)), out = {};
  for (const d of records.dresses || []) out[d.id] = (agg[d.id] || 0) / mx;
  return out;
}

// ---------- data from Instagram ----------
export async function loadCandidates(today) {
  const fields = "id,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,caption,children{id,media_type,media_url},insights.metric(reach,saved,shares,total_interactions)";
  const j = await graph(`${IG_USER_ID}/media`, { fields, limit: 100 });
  const day = Number(today.slice(8, 10));
  return (j.data || []).flatMap((m) => {
    const ins = Object.fromEntries(((m.insights && m.insights.data) || []).map((x) => [x.name, (x.values && x.values[0] && x.values[0].value) || 0]));
    const base = { id: m.id, permalink: m.permalink, ts: m.timestamp, caption: m.caption || "", ins };
    if (m.media_type === "VIDEO") return [{ ...base, kind: "VIDEO", url: m.media_url, thumb: m.thumbnail_url }];
    if (m.media_type === "IMAGE") return [{ ...base, kind: "IMAGE", url: m.media_url, thumb: m.media_url }];
    const kids = ((m.children && m.children.data) || []).filter((k) => k.media_type === "IMAGE");
    if (!kids.length) return [];
    const k = kids[day % kids.length]; // rotate carousel photos day by day
    return [{ ...base, kind: "IMAGE", url: k.media_url, thumb: k.media_url, child: k.id }];
  });
}
export async function onlineFollowers() {
  try {
    const now = Math.floor(Date.now() / 1000);
    const j = await graph(`${IG_USER_ID}/insights`, { metric: "online_followers", period: "lifetime", since: now - 3 * 86400, until: now });
    const shift = pacificToBakuShift(), out = {};
    for (const v of (j.data && j.data[0] && j.data[0].values) || [])
      for (const [h, n] of Object.entries(v.value || {})) { const b = (Number(h) + shift + 24) % 24; out[b] = (out[b] || 0) + n; }
    return out;
  } catch { return {}; }
}
// ---------- plan, tick, reject ----------
// ---------- the week: best posts into the strongest day-hours ----------
// Day strength = when clients write in DMs on that weekday (half) + the usual story count of that day (half), 1.0 = average.
export function dayWeights(dmStats = {}, msgLearn = {}) {
  const base = Object.fromEntries(Object.entries(BASE_COUNT).map(([w, n]) => [w, n]));
  const meanB = Object.values(base).reduce((a, b) => a + b, 0) / 7;
  const tot = {}; for (const [w, o] of Object.entries((dmStats && dmStats.wdh) || {})) tot[w] = Object.values(o).reduce((a, b) => a + b, 0);
  const meanD = Object.values(tot).reduce((a, b) => a + b, 0) / 7;
  const out = {};
  for (let w = 0; w < 7; w++) out[w] = meanD > 0 ? 0.5 * (tot[w] || 0) / meanD + 0.5 * base[w] / meanB : base[w] / meanB;
  return out;
}
// Rank matching: every slot of the next 7 days gets a strength (day strength × hour strength); the strongest slot
// gets the best post, the next strongest the next best, and so on — so a top dress is not "spent" on a weak Tuesday
// morning and a weak post never takes a Saturday evening. One slot a day (the middle one) is kept for a post that
// has never been shown as a story, so the system keeps discovering. Rules: a post once in 14 days, a dress once a day
// and at most 3 times in 7 days, one format at most 60% of a day.
// Rising interest: a post (or its dress) that clients ask about clearly more in the last 7 days than before
// (2+ questions and at least twice the earlier daily rate), or that got 2+ story replies in its first hour yesterday.
export function risingPosts(dmStats = {}, tags = {}, hot = {}) {
  const a30 = (dmStats && dmStats.asked) || {}, a7 = (dmStats && dmStats.asked7) || {};
  const byKey = (src) => { const o = {}; for (const [p, n] of Object.entries(src)) { o[p] = (o[p] || 0) + n; const d = tags[p]; if (d && d !== "none") o["d:" + d] = (o["d:" + d] || 0) + n; } return o; };
  const A30 = byKey(a30), A7 = byKey(a7), out = new Set();
  for (const [k, n7] of Object.entries(A7)) { const before = Math.max(0, (A30[k] || 0) - n7) / 23; if (n7 >= 2 && n7 / 7 >= 2 * before) out.add(k); }
  for (const k of Object.keys(hot)) out.add(k.startsWith("d:") ? k : (tags[k] ? "d:" + tags[k] : k));
  return out;
}
export function assignWeek(days, ranked, { history = [], bad = [], today, shown = {}, rising = new Set(), tiers = {} }) {
  const badSet = new Set(bad), recent = new Set(history.filter((h) => h.date >= addDays(today, -REPEAT_DAYS)).map((h) => h.mediaId));
  const dressWeek = {}; history.filter((h) => h.date >= addDays(today, -6) && h.dressId).forEach((h) => { dressWeek[h.dressId] = (dressWeek[h.dressId] || 0) + 1; });
  const slots = [];
  for (const d of days) {
    const ss = d.slots.map((x) => ({ date: d.date, time: x.time, strength: d.weight * (0.5 + 0.5 * x.s), n: d.slots.length }));
    if (ss.length >= 3) { const mid = [...ss].sort((a, b) => a.strength - b.strength)[Math.floor(ss.length / 2)]; mid.explore = true; }
    // the 2nd-strongest slot of each day is a "step-up test" for a post whose interest is rising (if there is one)
    if (ss.length >= 3) { const sec = [...ss].sort((a, b) => b.strength - a.strength)[1]; if (!sec.explore) sec.promo = true; }
    slots.push(...ss);
  }
  const usedPost = new Set(), dayDress = {}, dayKind = {};
  const fits = (c, sl, relax) => !usedPost.has(c.id) && !badSet.has(c.id) && (relax || !recent.has(c.id))
    && !(c.dress && ((dayDress[sl.date] || new Set()).has(c.dress) || (dressWeek[c.dress] || 0) >= 3))
    && ((dayKind[sl.date + c.kind] || 0) < Math.ceil(sl.n * 0.6));
  const take = (c, sl) => {
    sl.post = c; usedPost.add(c.id);
    if (c.dress) { (dayDress[sl.date] = dayDress[sl.date] || new Set()).add(c.dress); dressWeek[c.dress] = (dressWeek[c.dress] || 0) + 1; }
    dayKind[sl.date + c.kind] = (dayKind[sl.date + c.kind] || 0) + 1;
  };
  // step-up tests first: a rising post that would otherwise sit in a weaker slot gets a strong one, once per 7 days
  const isRising = (c) => rising.has(c.id) || (c.dress && rising.has("d:" + c.dress));
  const testedRecently = (c) => tiers[c.id] && tiers[c.id].date >= addDays(today, -7);
  const risers = ranked.filter((c) => isRising(c) && !testedRecently(c));
  for (const sl of slots.filter((x) => x.promo).sort((a, b) => a.date.localeCompare(b.date))) {
    const c = risers.find((x) => fits(x, sl, false));
    if (c) { take(c, sl); sl.test = "step-up"; } else sl.promo = false;
  }
  const order = [...slots].filter((x) => !x.explore && !x.post).sort((a, b) => b.strength - a.strength);
  for (const relax of [false, true]) for (const sl of order) if (!sl.post) { const c = ranked.find((x) => fits(x, sl, relax)); if (c) take(c, sl); }
  const fresh = ranked.filter((c) => !shown[c.id]);                   // never shown as a story yet
  for (const sl of slots.filter((x) => x.explore)) {
    const c = fresh.find((x) => fits(x, sl, false)) || ranked.find((x) => fits(x, sl, false)) || ranked.find((x) => fits(x, sl, true));
    if (c) take(c, sl);
  }
  return slots;
}
export async function makePlan(context, { force = false } = {}) {
  const st = botStore(context), today = bakuToday(), key = `stories/plan/${today}`;
  const existing = await st.get(key, { type: "json" });
  if (existing && !force) return existing;
  const get = async (k, d) => (await st.get(k, { type: "json" })) || d;
  const [settings, history, bad, storyReach, learn, tags, reachWd, dmStats] = await Promise.all([
    get("stories/settings", {}), get("stories/history", []), get("stories/bad", []),
    get("stories/hour-reach", {}), get("stories/learn", {}), get("tags", {}), get("stories/hour-reach-wd", {}), get("dm/stats", {})]);
  const [msgLearn, hotAll] = await Promise.all([get("stories/msg-learn", {}), get("stories/hot", {})]);
  const hot = Object.fromEntries(Object.entries(hotAll).filter(([, d]) => d >= addDays(today, -1)));
  const wdOf = (d) => new Date(Date.UTC(...d.split("-").map((x, i) => (i === 1 ? x - 1 : +x)))).getUTCDay();
  const dmAll = dmStats.wdh ? Object.values(dmStats.wdh).reduce((acc, o) => { for (const [h, c] of Object.entries(o)) acc[h] = (acc[h] || 0) + c; return acc; }, {}) : null;
  const [online, latest] = await Promise.all([onlineFollowers(), loadLatest(context).catch(() => null)]);
  // hour scores of one weekday: followers online + clients writing on THAT weekday + story results on THAT weekday
  const hourScores = (wd) => {
    const dm = dmAll ? weekdayDm(dmAll, dmStats.wdh[wd] || {}) : DM_HOURS;
    let reach = weekdayReach(storyReach, reachWd[wd] || {});
    if (msgLearn.all && msgLearn.all.n >= 20) {                   // enough data: hours scored by MESSAGES per story on this weekday
      const byH = {}, allH = {};
      for (const [k, x] of Object.entries(msgLearn.wdh || {})) {
        const [w, h] = k.split(":").map(Number);
        if (w === wd) byH[h] = { sum: x.msgs * 100, n: x.n };
        allH[h] = { sum: (allH[h] ? allH[h].sum : 0) + x.msgs * 100, n: (allH[h] ? allH[h].n : 0) + x.n };
      }
      reach = weekdayReach(allH, byH);
    }
    return scoreHours({ online, dm, storyReach: reach });
  };
  // the next 7 days: how many stories, at which hours, how strong each day and hour is
  const dayW = dayWeights(dmStats, msgLearn);
  const days = [];
  for (let k = 0; k < 7; k++) {
    const date = addDays(today, k), wd = wdOf(date), sc = hourScores(wd), n = storiesCount(date, settings.countAdj || 0);
    const mx = Math.max(1e-9, ...Object.values(sc));
    days.push({ date, wd, weight: dayW[wd], slots: pickSlots(sc, n).map((time) => ({ time, s: (sc[+time.slice(0, 2)] || 0) / mx })) });
  }
  const ranked = rankCandidates(await loadCandidates(today), { learn, tags, dressValue: dressValues(latest && latest.records, today), demand: demandMap(dmStats, tags), msgLearn, hot, tiers: await get("stories/tiers", {}), today });
  const tiers = await get("stories/tiers", {});
  const week = assignWeek(days, ranked, { history, bad, today, shown: { ...(learn.media || {}), ...(msgLearn.media || {}) },
    rising: risingPosts(dmStats, tags, hot), tiers });
  const mine = week.filter((x) => x.date === today).sort((x, y) => x.time.localeCompare(y.time));
  const used = new Set(mine.map((x) => x.post && x.post.id));
  const backups = ranked.filter((c) => !used.has(c.id) && !new Set(bad).has(c.id)).slice(0, 6);
  const plan = {
    date: today, createdAt: new Date().toISOString(), paused: !!settings.paused,
    slots: mine.map((x) => ({ time: x.time, media: slim(x.post) || null, state: x.post ? "planned" : "empty", strength: Number(x.strength.toFixed(2)), explore: !!x.explore, test: x.test || null })),
    week: week.map((x) => ({ date: x.date, time: x.time, post: x.post && x.post.id, strength: Number(x.strength.toFixed(2)), explore: !!x.explore })),
    backups: backups.map(slim),
  };
  await st.setJSON(key, plan);
  return plan;
}

function slim(m) { return m && { id: m.id, kind: m.kind, url: m.url, thumb: m.thumb, permalink: m.permalink, dress: m.dress || null, child: m.child || null }; }

// Reels go to Instagram through our own address (/sv/…): Instagram refuses to re-download its own reel files
// for a story (error 2207076), but accepts the same video from a normal web address.
export function storyVideoUrl(id) {
  // on the ZeStudio server: STORY_VIDEO_BASE = https://panel-sakine.zestudio.az/api/public (the API forwards /api/public/sv/…)
  const base = process.env.STORY_VIDEO_BASE || process.env.URL || "https://theleylicouture.netlify.app";
  const sig = createHmac("sha256", process.env.SAKINE_SYNC_WRITE_KEY || "").update("story-video:" + id).digest("hex").slice(0, 32);
  return `${base}/sv/${id}?s=${sig}`;
}
async function createContainer(m) {
  const p = { media_type: "STORIES" };
  if (m.kind === "VIDEO") p.video_url = storyVideoUrl(m.id);
  else {
    // a fresh link at posting time (links saved in the morning plan can expire by the evening)
    let url = m.url;
    try { const f = await graph(m.child || m.id, { fields: "media_url" }); if (f.media_url) url = f.media_url; } catch {}
    p.image_url = url;
  }
  const j = await graph(`${IG_USER_ID}/media`, p, "POST");
  return j.id;
}
async function preview(chat, slot, date, i) {
  const caption = `📲 Сторис в ${slot.time}${slot.media.kind === "VIDEO" ? " (видео)" : ""}\nЕсли не нужно — нажмите ❌. Без ответа опубликую автоматически.`
    + (slot.media.permalink ? `\n\n🔗 Чтобы сторис вела на пост: «Открыть пост» → в Instagram ✈️ → «Добавить в историю» → опубликовать. Я замечу это сама и копию не опубликую.` : "");
  const rows = [[{ text: "❌ Отклонить", callback_data: `rej:${date}:${i}` }]];
  if (slot.media.permalink) rows.push([{ text: "📲 Открыть пост", url: slot.media.permalink }, { text: "✅ Я поделилась", callback_data: `shr:${date}:${i}` }]);
  const reply_markup = { inline_keyboard: rows };
  try {
    const r = await tg("sendPhoto", { chat_id: chat, photo: slot.media.thumb || slot.media.url, caption, reply_markup });
    return r.message_id;
  } catch {
    const r = await send(chat, caption + `\n${slot.media.permalink || ""}`, { reply_markup });
    return r.message_id;
  }
}
async function setCaption(chat, msgId, text) {
  try { await tg("editMessageCaption", { chat_id: chat, message_id: msgId, caption: text }); }
  catch { try { await tg("editMessageText", { chat_id: chat, message_id: msgId, text }); } catch {} }
}

export async function tick(context, now = new Date()) {
  const st = botStore(context), today = bakuToday(now), key = `stories/plan/${today}`;
  const people = await getPeople(st);
  const settings = (await st.get("stories/settings", { type: "json" })) || {};
  if (!people.length || settings.paused) return "paused or no owner";
  let plan = await st.get(key, { type: "json" });
  if (!plan) plan = await makePlan(context);
  let changed = false;
  for (let i = 0; i < plan.slots.length; i++) {
    const s = plan.slots[i]; if (!s.media) continue;
    const at = slotToUtc(plan.date, s.time), mins = (at - now) / 60000;
    if (s.state === "planned" && mins <= NOTICE_MIN && mins > -30) {
      // prepare the story (the planned post only — never a different one); two attempts, then report the reason
      for (let tries = 0; tries < 2 && s.state === "planned"; tries++) {
        try { s.container = await createContainer(s.media); s.state = "notified"; }
        catch (e) { s.errors = [...(s.errors || []), String(e.message).slice(0, 150)]; }
      }
      if (s.state === "planned") {
        s.state = "failed"; s.error = (s.errors || []).at(-1);
        for (const p of people) { try { await send(p.chat_id, `⚠️ Сторис в ${s.time} не подготовлена. Ответ Instagram: ${s.error}`); } catch {} }
      }
      changed = true;
    } else if (s.state === "notified" && !s.msgs && mins <= TELL_MIN + 1) {
      s.notifiedAt = now.toISOString(); s.msgs = [];
      for (const p of people) { try { s.msgs.push({ chat: p.chat_id, id: await preview(p.chat_id, s, plan.date, i) }); } catch {} }
      changed = true;
    } else if (s.state === "notified") {
      // Instagram processes the file between the preview and the posting time. Check every tick;
      // if it refuses the file, upload the same post once more, otherwise report Instagram's exact answer.
      try {
        // did someone share the post itself to the story (clickable to the post)? then no copy is published
        if (!s.shared && s.notifiedAt) {
          const live = await graph(`${IG_USER_ID}/stories`, { fields: "id,timestamp" }).catch(() => ({ data: [] }));
          const own = (live.data || []).find((x) => new Date(x.timestamp) >= new Date(s.notifiedAt)
            && !plan.slots.some((o) => o.storyId === x.id));
          if (own) { s.shared = true; s.storyId = own.id; }
        }
        if (s.shared) {
          s.state = "published"; s.publishedAt = s.publishedAt || new Date().toISOString(); s.byHand = true;
          if (s.storyId) {
            const history = (await st.get("stories/history", { type: "json" })) || [];
            history.push({ mediaId: s.media.id, dressId: s.media.dress || null, date: plan.date, time: s.time, storyId: s.storyId, shared: true });
            await st.setJSON("stories/history", history.slice(-300));
          }
          for (const m of s.msgs || []) await setCaption(m.chat, m.id, `✅ В ${s.time}: поделились самим постом (сторис ведёт на пост) — копию не публикую`);
          changed = true; continue;
        }
        const c = await graph(s.container, { fields: "status_code,status" });
        if (c.status_code === "FINISHED" && mins <= 0) {
          const pub = await graph(`${IG_USER_ID}/media_publish`, { creation_id: s.container }, "POST");
          s.state = "published"; s.storyId = pub.id; s.publishedAt = new Date().toISOString();
          const history = (await st.get("stories/history", { type: "json" })) || [];
          history.push({ mediaId: s.media.id, dressId: s.media.dress || null, date: plan.date, time: s.time, storyId: pub.id });
          await st.setJSON("stories/history", history.slice(-300));
          for (const m of s.msgs || []) await setCaption(m.chat, m.id, `✅ Опубликовано в ${s.time}`);
        } else if (c.status_code === "ERROR" || c.status_code === "EXPIRED" || mins < -45) {
          const why = c.status || c.status_code || "timeout";
          s.errors = [...(s.errors || []), `${s.media.kind}: ${String(why).slice(0, 120)}`];
          // try the same post once more (a new upload); never swap in different content
          let ok = false;
          if (mins > -30 && (s.tries || 0) < 1) {
            try { s.container = await createContainer(s.media); s.tries = (s.tries || 0) + 1; ok = true; } catch (e) { s.errors.push(String(e.message).slice(0, 120)); }
          }
          if (!ok) {
            s.state = "failed"; s.error = String(why).slice(0, 200);
            const bad = (await st.get("stories/bad", { type: "json" })) || [];
            bad.push(s.media.id); await st.setJSON("stories/bad", [...new Set(bad)]);
            for (const m of s.msgs || []) await setCaption(m.chat, m.id, `⚠️ Сторис в ${s.time} не опубликована. Ответ Instagram: ${String(why).slice(0, 120)}`);
            if (!(s.msgs || []).length) for (const p of people) { try { await send(p.chat_id, `⚠️ Сторис в ${s.time} не опубликована. Ответ Instagram: ${String(why).slice(0, 120)}`); } catch {} }
          }
        }
      } catch (e) { s.error = String(e.message).slice(0, 200); }
      changed = true;
    }
  }
  // results: Instagram numbers at +1 h / +3 h / +22 h (today's and yesterday's stories)
  if (await collectSnapshots(st, plan, now)) changed = true;
  const yKey = `stories/plan/${addDays(today, -1)}`, yPlan = await st.get(yKey, { type: "json" });
  if (yPlan && await collectSnapshots(st, yPlan, now)) await st.setJSON(yKey, yPlan);
  // react during the day: a clearly weak story → later stories switch to the stronger format; 2+ replies → "hot" dress
  const ML = (await st.get("stories/msg-learn", { type: "json" })) || {};
  for (let i = 0; i < plan.slots.length; i++) {
    const s = plan.slots[i];
    if (!s.m1 || s.reacted) continue;
    s.reacted = true; changed = true;
    const d = intradayDecision(plan, i, ML, plan.backups || []);
    if (!d) continue;
    plan.changes = plan.changes || [];
    if (d.hot) {
      const hot = (await st.get("stories/hot", { type: "json" })) || {};
      hot[d.hot] = today; await st.setJSON("stories/hot", hot);
      plan.changes.push(`🔥 Сторис ${s.time}: ${s.m1.replies} ответа за первый час — это платье получит приоритет завтра`);
    }
    for (const w of d.swaps) {
      plan.slots[w.slot].media = w.to;
      plan.changes.push(`🔁 Сторис ${s.time} слабая (мало просмотров, много уходов) — в ${plan.slots[w.slot].time} вместо ${w.from.kind === "VIDEO" ? "видео" : "фото"} будет ${w.to.kind === "VIDEO" ? "видео" : "фото"}: этот формат приносит больше переписок`);
    }
  }
  if (changed) await st.setJSON(key, plan);
  return plan.slots.map((s) => `${s.time}:${s.state}`).join(" ");
}

// "✅ Я поделилась": the post itself was shared to the story by hand — the automatic copy is not published
// internal log of story decisions (not shown in the morning report)
async function storyLog(st, text) {
  const L = (await st.get("stories/log", { type: "json" })) || [];
  L.push({ at: new Date().toISOString(), text }); await st.setJSON("stories/log", L.slice(-200));
}
export async function sharedByHand(context, date, i) {
  const st = botStore(context), key = `stories/plan/${date}`;
  const plan = await st.get(key, { type: "json" });
  const s = plan && plan.slots[i];
  if (!s) return "Не найдено";
  if (s.state === "published") return "Уже опубликовано";
  s.shared = true; await st.setJSON(key, plan);
  return "Спасибо! Копию не публикую";
}
export async function reject(context, date, i) {
  const st = botStore(context), key = `stories/plan/${date}`;
  const plan = await st.get(key, { type: "json" });
  const s = plan && plan.slots[i];
  if (!s) return "Не найдено";
  if (s.state === "published") return "Уже опубликовано";
  if (s.state === "rejected") return "Уже отклонено";
  s.state = "rejected"; await st.setJSON(key, plan);
  return "Отклонено";
}

// Learn from yesterday's stories (readable for 24 h): per post, per dress, per hour,
// and once a week adjust how many stories a day work best (always 3–5).
export async function learnFromStories(context) {
  const st = botStore(context), today = bakuToday(), y = addDays(today, -1);
  const plan = await st.get(`stories/plan/${y}`, { type: "json" });
  if (plan && !plan.learned) {
    const hr = (await st.get("stories/hour-reach", { type: "json" })) || {};
    const hrWd = (await st.get("stories/hour-reach-wd", { type: "json" })) || {};
    const learn = (await st.get("stories/learn", { type: "json" })) || { media: {}, dress: {} };
    const days = (await st.get("stories/days", { type: "json" })) || [];
    const reaches = [];
    for (const s of plan.slots.filter((x) => x.state === "published" && x.storyId)) {
      try {
        const j = await graph(`${s.storyId}/insights`, { metric: "reach,replies,shares,total_interactions" });
        const v = Object.fromEntries((j.data || []).map((x) => [x.name, (x.values && x.values[0] && x.values[0].value) || 0]));
        const reach = v.reach || 0, inter = (v.replies || 0) + (v.shares || 0) + (v.total_interactions || 0);
        s.result = { reach, inter }; reaches.push(reach);
        const h = Number(s.time.slice(0, 2));
        hr[h] = { sum: (hr[h] ? hr[h].sum : 0) + reach, n: (hr[h] ? hr[h].n : 0) + 1 };
        const w = new Date(Date.UTC(...y.split("-").map((x, i) => (i === 1 ? x - 1 : +x)))).getUTCDay();
        const W = (hrWd[w] = hrWd[w] || {}); W[h] = { sum: (W[h] ? W[h].sum : 0) + reach, n: (W[h] ? W[h].n : 0) + 1 };
        const add = (bucket, id) => { const L = bucket[id] || { n: 0, reach: 0, int: 0 }; L.n++; L.reach += reach; L.int += inter; bucket[id] = L; };
        add(learn.media, s.media.id); if (s.media.dress) add(learn.dress, s.media.dress);
      } catch {}
    }
    // messages each story brought (replies + new conversations in 3 h above normal) → learning by messages
    try {
      const dms = (await st.get("dm/stats", { type: "json" })) || {};
      const ML = (await st.get("stories/msg-learn", { type: "json" })) || {};
      const pubs = plan.slots.filter((x) => x.state === "published" && x.storyId);
      const results = [];
      for (const s of pubs) {
        if (!s.final) { try { s.final = { ...(await storyInsights(s.storyId)), at: new Date().toISOString() }; } catch {} }
        const r = storyMessages(s, dms.starts || [], dms.storyReplies || {});
        s.outcome = r; results.push(r);
        addResult(ML, s, r, weekdayOf(y));
      }
      if (results.length) days.push({ date: y, reaches, msgs: results.map((r) => r.msgs) });
      await st.setJSON("stories/msg-learn", ML);
      // step-up tests: passed if the story brought at least as many messages as an average story of the strong slots
      const tiers = (await st.get("stories/tiers", { type: "json" })) || {};
      const strongAvg = (() => { const xs = pubs.filter((x) => x.strength >= 1).map((x) => x.outcome && x.outcome.msgs).filter((v) => v != null);
        const all = ML.all && ML.all.n ? ML.all.msgs / ML.all.n : 0; return xs.length >= 2 ? xs.reduce((a, b) => a + b, 0) / xs.length : all; })();
      for (const s of pubs.filter((x) => x.test === "step-up" && x.outcome)) {
        const pass = s.outcome.msgs >= strongAvg && s.outcome.msgs > 0;
        tiers[s.media.id] = { date: y, result: pass ? "pass" : "fail", msgs: s.outcome.msgs, bar: Number(strongAvg.toFixed(2)) };
        await storyLog(st, pass
          ? `⬆️ Тест «сильный слот» пройден: пост в ${s.time} принёс ${s.outcome.msgs} переп. (норма сильного слота ${strongAvg.toFixed(1)}) — остаётся в сильных слотах 14 дней`
          : `↩️ Тест «сильный слот» не пройден: пост в ${s.time} — ${s.outcome.msgs} переп. (норма ${strongAvg.toFixed(1)}) — дальше по своим результатам`);
      }
      await st.setJSON("stories/tiers", tiers);
      await st.setJSON("stories/review", { date: y, text: reviewText(plan, results, ML, plan.changes || []) });
    } catch (e) { if (reaches.length) days.push({ date: y, reaches }); }
    plan.learned = true;
    await Promise.all([st.setJSON(`stories/plan/${y}`, plan), st.setJSON("stories/hour-reach", hr), st.setJSON("stories/hour-reach-wd", hrWd),
      st.setJSON("stories/learn", learn), st.setJSON("stories/days", days.slice(-60))]);
  }
  // weekly (Mondays): does the last story of the day still reach people? then keep or add; if not, post fewer
  const [yy, mm, dd] = today.split("-").map(Number);
  if (new Date(Date.UTC(yy, mm - 1, dd)).getUTCDay() === 1) {
    const days = ((await st.get("stories/days", { type: "json" })) || []).filter((d) => d.date >= addDays(today, -7) && d.reaches.length >= 3);
    if (days.length >= 3) {
      const withMsgs = days.filter((d) => d.msgs && d.msgs.length >= 3);
      const avgAll = withMsgs.length ? withMsgs.reduce((s, d) => s + d.msgs.reduce((a, b) => a + b, 0) / d.msgs.length, 0) / withMsgs.length : 0;
      // does the LAST story of the day still bring messages (compared with an average story)? else: does it still reach people?
      const ratio = withMsgs.length >= 3 && avgAll > 0
        ? withMsgs.reduce((s, d) => s + d.msgs[d.msgs.length - 1], 0) / withMsgs.length / avgAll
        : days.reduce((s, d) => s + d.reaches[d.reaches.length - 1] / Math.max(1, d.reaches[0]), 0) / days.length;
      const settings = (await st.get("stories/settings", { type: "json" })) || {};
      let adj = settings.countAdj || 0;
      if (ratio < 0.5) adj = Math.max(-2, adj - 1); else if (ratio > 0.8) adj = Math.min(2, adj + 1);
      await st.setJSON("stories/settings", { ...settings, countAdj: adj, lastRatio: Number(ratio.toFixed(2)) });
    }
  }
}

// Short summary of yesterday's stories for the morning report.
export async function yesterdayStories(context) {
  const st = botStore(context), y = addDays(bakuToday(), -1);
  const plan = await st.get(`stories/plan/${y}`, { type: "json" });
  if (!plan) return null;
  const pub = plan.slots.filter((s) => s.state === "published");
  const res = pub.filter((s) => s.result);
  const total = res.reduce((s, x) => s + x.result.reach, 0);
  const best = res.sort((a, b) => b.result.reach - a.result.reach)[0];
  return { count: pub.length, reach: total, best: best ? `${best.time} (${best.result.reach})` : null };
}

export function planText(plan) {
  const icon = { planned: "🕒", notified: "📲", published: "✅", rejected: "❌", failed: "⚠️", empty: "—" };
  const L = [`<b>Сторис на ${plan.date}</b>${plan.paused ? " (пауза)" : ""}`, ""];
  plan.slots.forEach((s) => L.push(`${icon[s.state] || "•"} ${s.time} — ${s.media ? (s.media.kind === "VIDEO" ? "видео" : "фото") : "нет поста"}${s.media && s.media.permalink ? ` <a href="${s.media.permalink}">пост</a>` : ""}`));
  return L.join("\n");
}
