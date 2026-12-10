// Automatic ad management for Sakiné Couture (Meta Marketing API).
// Principles agreed with the owner:
// - one Instagram "messages to Direct" campaign, managed fully automatically (no questions to the owner);
// - hard monthly limit (default $260), changeable by the owner in Telegram; spending paced towards strong days;
// - winners stay as long as they win; clear losers are paused and replaced by the next most-requested posts;
// - new posts and posts the owner asks for are tested with ~15% of the budget and kept only if they win;
// - seasonal stop/resume (Ramadan, Məhərrəmlik) only on the owner's choice in Telegram.
import { graph, IG_USER_ID, PAGE_ID } from "./meta.mjs";
import { botStore, bakuToday, addDays, getPeople, send, tg, human } from "./telegram.mjs";
import { manageSlots, slotsText, budgetShares } from "./slots.mjs";

export const AD_ACCOUNT = "act_595503193240347";
export const MSG = "onsite_conversion.messaging_conversation_started_7d";
export const DEFAULT_CAP = 260;
const MIN_DAILY = 3, SPLIT_MIN = 5;   // two ad sets need at least $5/day together (Meta minimum per ad set)
// Spend weights by weekday (Sun..Sat), from when clients write most (Fri, Sat, Mon).
const WEIGHT = { 0: 1.25, 1: 1.25, 2: 0.85, 3: 0.85, 4: 1.0, 5: 1.25, 6: 1.25 };   // strong: Fri, Sat, Sun, Mon
const num = (x) => parseFloat(x) || 0;
const wd = (iso) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10))).getUTCDay();
export const isBlockedCreate = (e) => /development mode|does not have the capability|must be in public/i.test(String(e && e.message));
export const conv = (row) => num(((row && row.actions) || []).find((a) => a.action_type === MSG)?.value);

// ---------- settings & log ----------
export async function getSettings(st) {
  return { monthlyCap: DEFAULT_CAP, ...((await st.get("ads/settings", { type: "json" })) || {}) };
}
export async function saveSettings(st, patch) {
  const s = { ...(await getSettings(st)), ...patch };
  await st.setJSON("ads/settings", s);
  return s;
}
export async function log(st, text) {
  const L = (await st.get("ads/log", { type: "json" })) || [];
  L.push({ at: new Date().toISOString(), day: bakuToday(), text });
  await st.setJSON("ads/log", L.slice(-200));
}

// ---------- budget pacing ----------
export function monthEnd(iso) {
  const [y, m] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
// Today's budget = what is left this month, shared over the remaining days by weekday weight.
export function plannedDaily(cap, spent, today, blocked = () => false, weights = WEIGHT) {
  const left = Math.max(0, cap - spent), W = (d) => weights[wd(d)] ?? WEIGHT[wd(d)];
  let sum = 0;
  for (let d = today; d <= monthEnd(today); d = addDays(d, 1)) if (!blocked(d)) sum += W(d);
  if (!sum || blocked(today)) return 0;
  let daily = (left * W(today)) / sum;
  if (daily < MIN_DAILY) daily = left >= MIN_DAILY ? MIN_DAILY : 0;
  return Math.floor(daily * 100) / 100;
}
// Month-end forecast: plays the remaining days with the same rules (weekday plan, Meta's real delivery rate,
// +30% / −25% steps, never more than half of what is left in one day) — so a shortfall is seen early, not on the 31st.
export function forecastMonth({ cap, spent, today, last = 0, delivery = 1, weights = WEIGHT, blocked = () => false }) {
  let sp = spent, prev = last;
  for (let d = today; d <= monthEnd(today); d = addDays(d, 1)) {
    if (blocked(d)) continue;
    let b = plannedDaily(cap, sp, d, blocked, weights);
    if (!(b > 0)) continue;
    if (delivery < 1) b /= delivery;
    if (prev > 0) b = Math.min(prev * 1.3, Math.max(prev * 0.75, b));
    const left = Math.max(0, cap - sp);
    b = Math.min(b, d === monthEnd(d) ? left : left / 2);
    prev = b; sp += Math.min(b * delivery, cap - sp);
  }
  return Math.min(cap, sp);
}
export async function monthSpend() {
  const j = await graph(`${AD_ACCOUNT}/insights`, { fields: "spend", date_preset: "this_month" });
  return num(j.data && j.data[0] && j.data[0].spend);
}

// ---------- seasons ----------
// ads/season = { events: [{ name, start, end, source }] } — kept current by a monthly check of official dates.
export async function seasonState(st) {
  const s = (await st.get("ads/season", { type: "json" })) || { events: [] };
  const sched = (await st.get("ads/season-schedule", { type: "json" })) || {}; // { pauseOn, resumeOn, event, asked: {} }
  return { ...s, sched };
}
const inPause = (sched, d) => sched.pauseOn && d >= sched.pauseOn && (!sched.resumeOn || d < sched.resumeOn);

export async function seasonPrompts(context) {
  const st = botStore(context), today = bakuToday(), S = await seasonState(st), sched = S.sched, people = await getPeople(st);
  sched.asked = sched.asked || {};
  for (const ev of S.events || []) {
    const id = `${ev.name}-${ev.start}`;
    const toStart = (Date.parse(ev.start) - Date.parse(today)) / 86400000;
    const toEnd = (Date.parse(ev.end) - Date.parse(today)) / 86400000;
    if (toStart <= 21 && toStart >= 0 && !sched.asked[id + ":stop"]) {
      const opts = [-7, -3, -1, 0].map((k) => addDays(ev.start, k)).filter((d) => d >= today);
      const kb = [opts.map((d) => ({ text: human(d), callback_data: `season:pause:${d}:${id}` })), [{ text: "Не останавливать", callback_data: `season:skip:${id}` }]];
      for (const p of people) { try { await send(p.chat_id, `🌙 <b>${ev.name}</b> — с ${human(ev.start)} по ${human(ev.end)}.\nСвадеб в это время почти нет. С какого дня остановить рекламу?`, { reply_markup: { inline_keyboard: kb } }); } catch {} }
      sched.asked[id + ":stop"] = today;
    }
    if (inPause(sched, today) && sched.event === id && toEnd <= 14 && toEnd >= -14 && !sched.asked[id + ":resume"]) {
      const opts = [0, 3, 7, 14].map((k) => addDays(ev.end, k - 14)).concat([ev.end, addDays(ev.end, 3)]).filter((d) => d >= today);
      const uniq = [...new Set([today, ...opts])].slice(0, 5);
      const kb = [uniq.slice(0, 3).map((d) => ({ text: d === today ? "Сегодня" : human(d), callback_data: `season:resume:${d}:${id}` })),
        uniq.slice(3).map((d) => ({ text: human(d), callback_data: `season:resume:${d}:${id}` }))].filter((r) => r.length);
      for (const p of people) { try { await send(p.chat_id, `🌙 <b>${ev.name}</b> заканчивается ${human(ev.end)}. Когда возобновить рекламу?`, { reply_markup: { inline_keyboard: kb } }); } catch {} }
      sched.asked[id + ":resume"] = today;
    }
  }
  await st.setJSON("ads/season-schedule", sched);
}
export async function seasonAnswer(context, data) {
  const st = botStore(context), m = /^season:(pause|resume|skip):(?:(\d{4}-\d{2}-\d{2}):)?(.+)$/.exec(data || "");
  if (!m) return "";
  const sched = (await st.get("ads/season-schedule", { type: "json" })) || { asked: {} };
  const [, kind, date, id] = m;
  if (kind === "skip") { await log(st, `Сезонная пауза (${id}) отменена владельцем`); return "Реклама не будет остановлена"; }
  if (kind === "pause") { sched.pauseOn = date; sched.resumeOn = null; sched.event = id; await log(st, `Пауза рекламы назначена с ${date}`); }
  if (kind === "resume") { sched.resumeOn = date; await log(st, `Возобновление рекламы назначено на ${date}`); }
  await st.setJSON("ads/season-schedule", sched);
  return kind === "pause" ? `Остановлю с ${human(date)}` : `Возобновлю ${human(date)}`;
}

// ---------- learning from results ----------
// Everything is "shrunk" towards the average: a weekday or hour needs real evidence before it moves the budget,
// so a few lucky or unlucky days never swing spending. Recomputed every morning from the last 90 days.
const PRIOR = 15;            // conversations of evidence needed before a day/hour counts as much as the average
const shrunk = (spend, c, avgCpc) => (c + PRIOR) / (spend + PRIOR * avgCpc);   // conversations per $, pulled to average
export function learnWeights(daily) {             // daily: [{ date, spend, conv }]
  const tot = daily.reduce((a, r) => ({ s: a.s + r.spend, c: a.c + r.conv }), { s: 0, c: 0 });
  if (tot.c < 30) return { weights: { ...WEIGHT }, cpc: tot.c ? tot.s / tot.c : null, learned: false };
  const avg = tot.s / tot.c, by = {};
  for (const r of daily) { const k = wd(r.date); by[k] = by[k] || { s: 0, c: 0 }; by[k].s += r.spend; by[k].c += r.conv; }
  const weights = {};
  for (let k = 0; k < 7; k++) {
    const b = by[k] || { s: 0, c: 0 }, eff = shrunk(b.s, b.c, avg) * avg;        // 1.0 = average day
    weights[k] = Math.round(Math.min(1.4, Math.max(0.6, 0.5 * WEIGHT[k] + 0.5 * eff)) * 100) / 100;  // half data, half DM habits
  }
  return { weights, cpc: avg, learned: true };
}
// Hours where a conversation costs far more than average (with enough evidence) — the ads rest then,
// and Meta spends the same day budget in the better hours instead.
export function learnHours(hourly, avgCpc) {     // hourly: [{ hour, spend, conv }]
  const tot = hourly.reduce((a, r) => ({ s: a.s + r.spend, c: a.c + r.conv }), { s: 0, c: 0 });
  if (tot.c < 60 || !avgCpc) return [];
  const weak = hourly.filter((r) => r.spend >= 4 * avgCpc && shrunk(r.spend, r.conv, avgCpc) * avgCpc < 0.6).map((r) => r.hour);
  return weak.slice(0, 6).sort((a, b) => a - b);  // never rest more than 6 hours a day
}
// Recent trend: last 3 days clearly cheaper than usual → spend a bit more today; clearly dearer → a bit less.
export function trendFactor(recent, avgCpc) {
  if (!avgCpc || recent.conv < 3) return 1;
  const c = recent.spend / recent.conv;
  if (c < avgCpc * 0.85) return 1.15;
  if (c > avgCpc * 1.4) return 0.85;
  return 1;
}
export async function learn(today) {
  const range = (since, until) => JSON.stringify({ since, until });
  const [d, h] = await Promise.all([
    graph(`${AD_ACCOUNT}/insights`, { fields: "spend,actions", time_range: range(addDays(today, -90), addDays(today, -1)), time_increment: 1, limit: 100 }),
    graph(`${AD_ACCOUNT}/insights`, { fields: "spend,actions", time_range: range(addDays(today, -90), addDays(today, -1)), breakdowns: "hourly_stats_aggregated_by_advertiser_time_zone", limit: 30 }),
  ]);
  const daily = (d.data || []).map((r) => ({ date: r.date_start, spend: num(r.spend), conv: conv(r) })).filter((r) => r.spend > 0);
  const hourly = (h.data || []).map((r) => ({ hour: +String(r.hourly_stats_aggregated_by_advertiser_time_zone).slice(0, 2), spend: num(r.spend), conv: conv(r) }));
  const L = learnWeights(daily);
  const r3 = daily.filter((r) => r.date >= addDays(today, -3)).reduce((a, r) => ({ spend: a.spend + r.spend, conv: a.conv + r.conv }), { spend: 0, conv: 0 });
  return { ...L, weakHours: learnHours(hourly, L.cpc), trend: trendFactor(r3, L.cpc), recent: r3 };
}

// ---------- audience review (every 3 days) ----------
// Looks at cost per message by age group and by where the ad is shown (feed / stories / reels).
// Changes at most ONE thing per review, only on clear evidence; after a change it waits 7 days,
// because every change makes Meta re-learn. Gender (women) and city (Baku) never change.
const POS = { feed: "stream", instagram_stories: "story", instagram_reels: "reels" };
const POS_RU = { stream: "лента", story: "сторис", reels: "рилс" };
const AGE_BUCKETS = { "18-24": [18, 24], "25-34": [25, 34], "35-44": [35, 44], "45-54": [45, 54] };
const AGE_MIN = [18, 25], AGE_MAX = [33, 50], RETRY_DAYS = 30;
const strong = (r, avg) => r.spend >= 8 * avg;                       // enough money behind a group to judge it
export function audienceDecision(t, ages, places, avg, S = {}, today = "") {
  if (!avg) return null;
  const eff = (r) => shrunk(r.spend, r.conv, avg) * avg;              // 1.0 = average; 0.65 = messages ~50% dearer
  const [lo, hi] = (t.age_range && t.age_range.length === 2) ? t.age_range : [t.age_min || 18, t.age_max || 65];
  const pos = (t.instagram_positions || ["stream", "story", "reels"]).slice();
  // 1) a place that clearly loses → stop showing there (keep at least two places)
  const bad = places.filter((r) => POS[r.pos] && pos.includes(POS[r.pos]) && strong(r, avg) && eff(r) < 0.65).sort((a, b) => eff(a) - eff(b))[0];
  if (bad && pos.length > 2) return { kind: "place-off", targeting: { ...t, instagram_positions: pos.filter((x) => x !== POS[bad.pos]) }, place: POS[bad.pos],
    text: `Реклама больше не показывается в «${POS_RU[POS[bad.pos]]}»: там переписка $${(bad.spend / Math.max(1, bad.conv)).toFixed(2)} при среднем $${avg.toFixed(2)}` };
  // 2) age edges: a clearly weak edge group → narrow by 3 years; a clearly strong edge group → widen by 3 years
  const edge = (pred) => ages.find((r) => AGE_BUCKETS[r.age] && pred(AGE_BUCKETS[r.age]) && strong(r, avg));
  const young = edge(([a, b]) => a <= lo && b >= lo), old = edge(([a, b]) => a <= hi && b >= hi);
  const setAge = (nlo, nhi, text) => ({ kind: "age", targeting: { ...t, age_range: [nlo, nhi] }, text: `Возраст: ${lo}–${hi} → ${nlo}–${nhi}. ${text}` });
  const cost = (r) => `$${(r.spend / Math.max(1, r.conv)).toFixed(2)}`;
  if (young && eff(young) < 0.7 && lo + 3 <= AGE_MIN[1]) return setAge(lo + 3, hi, `${young.age}: переписка ${cost(young)} — дороже среднего $${avg.toFixed(2)}`);
  if (old && eff(old) < 0.7 && hi - 3 >= AGE_MAX[0]) return setAge(lo, hi - 3, `${old.age}: переписка ${cost(old)} — дороже среднего $${avg.toFixed(2)}`);
  if (young && eff(young) > 1.25 && lo - 3 >= AGE_MIN[0]) return setAge(lo - 3, hi, `${young.age}: переписка ${cost(young)} — дешевле среднего, расширяю`);
  if (old && eff(old) > 1.25 && hi + 3 <= AGE_MAX[1]) return setAge(lo, hi + 3, `${old.age}: переписка ${cost(old)} — дешевле среднего, расширяю`);
  // 3) a place switched off a month ago gets another chance (people and prices change)
  const off = Object.entries(S.placesOff || {}).find(([, d]) => d <= addDays(today, -RETRY_DAYS));
  if (off && !pos.includes(off[0])) return { kind: "place-on", targeting: { ...t, instagram_positions: [...pos, off[0]] }, place: off[0],
    text: `Снова пробую показ в «${POS_RU[off[0]]}» (прошёл месяц после отключения)` };
  return null;
}
export async function audienceReview(st, S, creator, today, { dry = false } = {}) {
  const wait = S.audChangedOn ? 7 : 3;
  if (S.audReviewedOn && S.audReviewedOn > addDays(today, -3)) return null;
  if (S.audChangedOn && S.audChangedOn > addDays(today, -wait)) return null;
  const since = [addDays(today, -30), S.audChangedOn || ""].sort().pop();      // only results of the current audience
  const range = JSON.stringify({ since, until: addDays(today, -1) });
  const q = (breakdowns) => graph(`${S.campaignId}/insights`, { fields: "spend,actions", time_range: range, breakdowns, limit: 50 }).then((j) => j.data || []);
  const [ageRows, placeRows, ad] = await Promise.all([q("age"), q("publisher_platform,platform_position"), graph(S.adsetId, { fields: "targeting" })]);
  const ages = ageRows.map((r) => ({ age: r.age, spend: num(r.spend), conv: conv(r) }));
  const places = placeRows.map((r) => ({ pos: r.platform_position, spend: num(r.spend), conv: conv(r) }));
  const tot = ages.reduce((a, r) => ({ s: a.s + r.spend, c: a.c + r.conv }), { s: 0, c: 0 });
  const patch = { audReviewedOn: today };
  const d = tot.c >= 20 ? audienceDecision(ad.targeting || {}, ages, places, tot.s / tot.c, S, today) : null;
  if (d && !dry) {
    await creator.setTargeting(S.adsetId, d.targeting);
    if (S.adset2Id) { const t2 = await graph(S.adset2Id, { fields: "targeting" }); await creator.setTargeting(S.adset2Id, { ...t2.targeting, age_range: d.targeting.age_range, instagram_positions: d.targeting.instagram_positions }); }
    patch.audChangedOn = today;
    const off = { ...(S.placesOff || {}) };
    if (d.kind === "place-off") off[d.place] = today;
    if (d.kind === "place-on") delete off[d.place];
    patch.placesOff = off;
  }
  if (!dry) await saveSettings(st, patch);
  return d ? d.text : null;
}

// ---------- reading performance ----------
export async function adsPerformance(campaignId, since, until) {
  const j = await graph(`${campaignId}/insights`, {
    fields: "ad_id,ad_name,adset_id,spend,impressions,reach,frequency,actions", level: "ad",
    time_range: JSON.stringify({ since, until }), limit: 100,
  });
  return (j.data || []).map((r) => ({ id: r.ad_id, name: r.ad_name, adset: r.adset_id, spend: num(r.spend), conv: conv(r), freq: num(r.frequency), reach: num(r.reach) }));
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };

// ---------- the daily manager ----------
// creator: { createAd(adsetId, post) -> adId, setStatus(id, status), setDailyBudget(adsetId, usd) } — Meta write calls.
export async function manage(context, creator, { dry = false } = {}) {
  const st = botStore(context), today = bakuToday(), S = await getSettings(st), changes = [];
  if (!S.campaignId || !S.adsetId) return { skipped: "no campaign yet" };
  const season = (await st.get("ads/season-schedule", { type: "json" })) || {};
  const blocked = (d) => inPause(season, d);
  const manual = !!S.paused;

  // 1) on/off: owner's pause, seasonal pause, monthly limit reached
  const spent = await monthSpend();
  const shouldRun = !manual && !blocked(today) && spent < S.monthlyCap - 0.5;
  const camp = await graph(S.campaignId, { fields: "status" });
  if (shouldRun && camp.status !== "ACTIVE") { if (!dry) await creator.setStatus(S.campaignId, "ACTIVE"); changes.push("Кампания включена"); }
  if (!shouldRun && camp.status === "ACTIVE") {
    if (!dry) await creator.setStatus(S.campaignId, "PAUSED");
    changes.push(manual ? "Кампания на паузе (владелец)" : blocked(today) ? "Кампания на сезонной паузе" : `Месячный лимит $${S.monthlyCap} исчерпан — пауза до 1-го числа`);
  }

  // Meta-enforced cap = what this campaign has spent in total + what is left this month
  if (!dry && creator.setSpendCap) {
    try {
      const cl = await graph(`${S.campaignId}/insights`, { fields: "spend", date_preset: "maximum" });
      const life = num(cl.data && cl.data[0] && cl.data[0].spend);
      await creator.setSpendCap(S.campaignId, life + Math.max(0, S.monthlyCap - spent));
    } catch (e) { changes.push("⚠️ лимит в Meta не обновлён: " + String(e.message).slice(0, 80)); }
  }

  // 2) budget for today
  let L = S.learn && S.learn.day === today ? S.learn : null;
  if (!L) { try { L = { ...(await learn(today)), day: today }; } catch { L = { weights: { ...WEIGHT }, weakHours: [], trend: 1, learned: false, day: today }; } }
  let daily = shouldRun ? plannedDaily(S.monthlyCap, spent, today, blocked, L.weights) : 0;
  // How much of the budget Meta actually spends (last 7 days: real spend ÷ budget set). If Meta spends only 80% of what
  // it is given, the budget is set 1/0.8 higher so the money planned for the day is really spent - otherwise money would
  // be left at the end of the month. Between 60% and 110%; needs 3+ days of history.
  const budgetLog = { ...(S.budgetLog || {}) };
  let delivery = 1, pace = null;
  try {
    const j = await graph(`${AD_ACCOUNT}/insights`, { fields: "spend", time_increment: 1, limit: 31,
      time_range: JSON.stringify({ since: addDays(today, -7), until: addDays(today, -1) }) });
    let got = 0, set = 0, n = 0;
    for (const r of j.data || []) { const b = budgetLog[r.date_start]; if (b > 0) { got += num(r.spend); set += b; n++; } }
    if (n >= 3 && set > 0) delivery = Math.min(1.1, Math.max(0.6, got / set));
    // forecast: spent so far + what is left, as Meta is likely to deliver it
    const left = Math.max(0, S.monthlyCap - spent);
    pace = { delivery: Number(delivery.toFixed(2)), forecast: Number(forecastMonth({ cap: S.monthlyCap, spent, today, last: S.lastDaily || 0, delivery, weights: L.weights, blocked }).toFixed(2)),
      cap: S.monthlyCap, spent: Number(spent.toFixed(2)) };
  } catch {}
  if (daily > 0) {
    daily *= L.trend || 1;                                                      // lean into a good streak, ease off a bad one
    if (delivery < 1) daily /= delivery;                                        // Meta under-spends → ask for more so the plan is met
    if (S.lastDaily > 0) daily = Math.min(S.lastDaily * 1.3, Math.max(S.lastDaily * 0.75, daily));  // big jumps restart Meta's learning
    const left = Math.max(0, S.monthlyCap - spent);
    daily = Math.floor(Math.min(daily, today === monthEnd(today) ? left : left / 2) * 100) / 100;  // at most half of what is left (except the last day)
    if (daily < MIN_DAILY) daily = left >= MIN_DAILY ? MIN_DAILY : 0;
  }
  if (daily > 0) budgetLog[today] = daily;
  S.budgetLog = Object.fromEntries(Object.keys(budgetLog).sort().slice(-40).map((d) => [d, budgetLog[d]]));
  S.pace = pace;
  // 3) the two ad places: owner's chosen posts, or the proven post + a challenger (see slots.mjs)
  try { changes.push(...(await manageSlots(context, S, creator, { today, shouldRun, avg: L.cpc || 1.5, dry }))); }
  catch (e) { changes.push("⚠️ объявления не проверены: " + String(e.message).slice(0, 100)); }

  // budget: one ad set gets all of it; with two ad sets the money follows results (cheaper messages → bigger share)
  const sets = (S.adsetsInUse && S.adsetsInUse.length ? S.adsetsInUse : [S.adsetId]);
  const split = sets.length > 1 && daily >= SPLIT_MIN;
  let perSet = { [sets[0]]: Math.max(MIN_DAILY, daily) };
  if (split) {
    try {
      const { shares, equal } = await budgetShares(S, today, L.cpc || 1.5);
      perSet = Object.fromEntries(sets.map((id) => [id, Math.max(1.5, Math.round(daily * (shares[id] ?? 0.5) * 100) / 100)]));
      const names = (id) => (S.slots || []).filter((x) => (x.adset || S.adsetId) === id).map((x) => `«${x.name}»`).join(", ");
      const txt = sets.map((id) => `${names(id)} $${perSet[id].toFixed(2)}`).join(" · ") + (equal ? ` (${equal})` : " (по результатам)");
      if (txt !== S.lastSplitText) { changes.push(`💰 Бюджет: ${txt}`); S.lastSplitText = txt; }
    } catch { perSet = Object.fromEntries(sets.map((id) => [id, Math.round(daily / 2 * 100) / 100])); }
  }
  const mainBudget = perSet[sets[0]];
  // today's plan per dress: budget and the reason (shown at 09:00)
  try {
    const why = (s) => s.source === "owner" ? `выбор владелицы до ${human(s.until)}`
      : s.role === "champion" ? "главное: самые дешёвые переписки"
      : s.role === "runnerup" ? `второе по результатам (бывшее главное), до ${human(s.until)}` : `проба с ${human(s.started)}: проверяем, не лучше ли главного`;
    const shared = sets.length === 1;
    S.todayPlan = (S.slots || []).map((s) => ({ name: s.name, role: s.role, source: s.source, why: why(s),
      budget: shared ? null : perSet[s.adset || S.adsetId] }));
    S.todayPlanNote = shared ? `оба объявления в общем бюджете $${perSet[sets[0]].toFixed(2)} — Meta делит его сама` : (S.lastSplitText || "").replace(/^.*\(/, "(");
  } catch {}
  if (shouldRun && daily > 0 && !dry) {
    for (const id of split ? sets : [sets[0]]) await creator.setDailyBudget(id, perSet[id]);
    for (const id of [S.adsetId, S.adset2Id].filter(Boolean)) {
      const want = (split ? sets : [sets[0]]).includes(id) ? "ACTIVE" : "PAUSED";
      try { const a = await graph(id, { fields: "status" }); if (a.status !== want) await creator.setStatus(id, want); } catch {}
    }
  }
  S.adsetsInUse = split ? sets : [sets[0]];

  // 3b) every 3 days: audience check (age, places) — one careful change at most
  if (shouldRun) { try { const t = await audienceReview(st, S, creator, today, { dry }); if (t) changes.push("👥 " + t); } catch (e) { changes.push("⚠️ аудитория не проверена: " + String(e.message).slice(0, 80)); } }

  if (!dry) {
    try {
      const roles = (await st.get("ads/roles", { type: "json" })) || {};
      roles[today] = Object.fromEntries((S.slots || []).map((s) => [s.adId, s.role === "champion" ? "main" : "second"]));
      const keep = Object.keys(roles).sort().slice(-180); await st.setJSON("ads/roles", Object.fromEntries(keep.map((k) => [k, roles[k]])));
    } catch {}
    await saveSettings(st, { slots: S.slots || [], activeAds: S.activeAds || [], adPosts: S.adPosts || {}, adsetsInUse: S.adsetsInUse, adset2Id: S.adset2Id || null,
      pending: S.pending || null, queue: S.queue || [], tried: S.tried || {}, extendedOn: S.extendedOn || null, remindedFor: S.remindedFor || null,
      equalUntil: S.equalUntil || null, budgetLog: S.budgetLog || {}, pace: S.pace || null, todayPlan: S.todayPlan || [], todayPlanNote: S.todayPlanNote || "", noMove: S.noMove || {}, lastRun: today, lastDaily: daily, learn: L, brake: null, lastSplitText: S.lastSplitText || null, perSet: split ? perSet : null });
    for (const c of changes) await log(st, c);
  }
  return { spent, daily, perAdset: mainBudget, perSet, adsets: S.adsetsInUse, slots: S.slots, changes, learn: L };
}

// ---------- hourly guard ----------
// 1) never cross the monthly limit;
// 2) rest during learned weak hours (Meta then spends the day budget in the better hours);
// 3) brake: if today money is going out with no conversations at all, stop for the rest of the day.
export async function guard(context, creator, { now = new Date() } = {}) {
  const st = botStore(context), S = await getSettings(st), today = bakuToday();
  if (!S.campaignId) return "no campaign";
  const spent = await monthSpend();
  if (spent >= S.monthlyCap - 0.5) {
    const c = await graph(S.campaignId, { fields: "status" });
    if (c.status === "ACTIVE") { await creator.setStatus(S.campaignId, "PAUSED"); await log(st, `Лимит $${S.monthlyCap} достигнут ($${spent.toFixed(2)}) — пауза до 1-го числа`); }
    return "paused at limit";
  }
  // payment or account problem (card declined, account disabled): ads stop by themselves — tell the owner once a day
  try {
    const acc = await graph(AD_ACCOUNT, { fields: "account_status,disable_reason" });
    if (acc.account_status !== 1 && S.accountAlertOn !== today) {
      for (const p of await getPeople(st)) { try { await send(p.chat_id, `⚠️ Рекламный аккаунт Meta не работает (статус ${acc.account_status}${acc.disable_reason ? ", причина " + acc.disable_reason : ""}). Чаще всего это оплата: проверьте карту в Meta → Платежи. Реклама сейчас не показывается.`); } catch {} }
      await saveSettings(st, { accountAlertOn: today });
      await log(st, "Рекламный аккаунт не активен — отправлено предупреждение");
    }
  } catch {}
  if (S.paused || !S.adsetId) return `ok $${spent.toFixed(2)} / $${S.monthlyCap}`;
  // trial clearly better than the main ad already today? switch now (the full decision runs, at most once a day)
  try {
    const ch = (S.slots || []).find((x) => x.source === "auto" && x.role === "challenger"), cm = (S.slots || []).find((x) => x.source === "auto" && x.role === "champion");
    if (ch && cm && S.switchCheckedOn !== today && ch.started <= addDays(today, -1)) {
      const q = (id) => graph(`${id}/insights`, { fields: "spend,actions", time_range: JSON.stringify({ since: ch.started, until: today }) }).then((j) => (j.data && j.data[0]) || {});
      const [a, b] = await Promise.all([q(ch.adId), q(cm.adId)]);
      const avg = (S.learn && S.learn.cpc) || 1.5, { eff } = await import("./slots.mjs");
      if (conv(a) >= 5 && eff(num(a.spend), conv(a), avg) > 1.05 * eff(num(b.spend), conv(b), avg)) {
        await saveSettings(st, { switchCheckedOn: today });
        const r = await manage(context, creator);
        for (const p of await getPeople(st)) { try { await send(p.chat_id, "📣 <b>Реклама</b>\n" + (r.changes || []).filter((c) => /🏆|💰/.test(c)).join("\n")); } catch {} }
      }
    }
  } catch {}
  const hour = (now.getUTCHours() + 4) % 24, L = S.learn || {}, avg = L.cpc || 2;
  let want = "ACTIVE", why = "";
  if ((L.weakHours || []).includes(hour)) { want = "PAUSED"; why = "слабый час"; }
  if (S.brake === today) { want = "PAUSED"; why = "тормоз"; }
  else {
    const t = await graph(`${S.campaignId}/insights`, { fields: "spend,actions", date_preset: "today" }).then((j) => (j.data && j.data[0]) || {}).catch(() => ({}));
    if (num(t.spend) >= Math.max(4, 3 * avg) && conv(t) === 0) {
      want = "PAUSED"; why = "тормоз";
      await saveSettings(st, { brake: today });
      await log(st, `Сегодня $${num(t.spend).toFixed(2)} без единой переписки — реклама остановлена до утра`);
    }
  }
  for (const id of (S.adsetsInUse && S.adsetsInUse.length ? S.adsetsInUse : [S.adsetId])) {
    const a = await graph(id, { fields: "status" });
    if (a.status !== want) await creator.setStatus(id, want);
  }
  return `ok $${spent.toFixed(2)} / $${S.monthlyCap} · ${hour}:00 ${want}${why ? " (" + why + ")" : ""}`;
}

// ---------- report for Telegram ----------
export async function report(context) {
  const st = botStore(context), S = await getSettings(st), today = bakuToday();
  const ins = async (preset) => { const j = await graph(`${AD_ACCOUNT}/insights`, { fields: "spend,reach,frequency,actions", date_preset: preset }); return (j.data && j.data[0]) || {}; };
  // "7 days" = today and the 6 days before it (Meta's own "last_7d" leaves today out)
  const range = (since, until) => graph(`${AD_ACCOUNT}/insights`, { fields: "spend,reach,frequency,actions", time_range: JSON.stringify({ since, until }) }).then((j) => (j.data && j.data[0]) || {});
  const [t, w, pw, m] = await Promise.all([ins("today"), range(addDays(today, -6), today),
    range(addDays(today, -13), addDays(today, -7)),
    ins("this_month")]);
  const cw = conv(w), cpw = conv(pw), cpc = cw ? num(w.spend) / cw : null, cpcPrev = cpw ? num(pw.spend) / cpw : null;
  const arrow = cpc != null && cpcPrev != null ? (cpc < cpcPrev ? " ▼ лучше" : cpc > cpcPrev ? " ▲ дороже" : "") : "";
  const L = ["<b>📈 Отчёт по рекламе</b>", ""];
  L.push(`💵 Потрачено: сегодня $${num(t.spend).toFixed(2)} · 7 дней $${num(w.spend).toFixed(2)} · месяц <b>$${num(m.spend).toFixed(2)}</b> из $${S.monthlyCap}`);
  L.push(`💬 Переписок за 7 дней: <b>${cw}</b>${cpc != null ? ` · <b>$${cpc.toFixed(2)}</b> за переписку${arrow}` : ""}`);
  L.push(`👀 Охват 7 дней: ${num(w.reach)} · частота ${num(w.frequency).toFixed(1)}`);
  if (S.campaignId) {
    try {
      const perf = await adsPerformance(S.campaignId, addDays(today, -6), today);
      const best = perf.filter((p) => p.conv).sort((a, b) => a.spend / a.conv - b.spend / b.conv)[0];
      if (best) L.push(`🏆 Лучшее объявление: «${best.name}» — $${(best.spend / best.conv).toFixed(2)} за переписку`);
    } catch {}
  }
  try {
    const { loadLatest } = await import("./telegram.mjs");
    const doc = await loadLatest(context);
    const mo = today.slice(0, 7);
    const b = ((doc && doc.records.bookings) || []).filter((x) => x.status !== "cancelled" && (x.dateOut || "").startsWith(mo)).length;
    if (b) L.push(`👗 Броней в этом месяце: ${b} · реклама на бронь ≈ $${(num(m.spend) / b).toFixed(2)}`);
  } catch {}
  L.push("", slotsText(S));
  const logs = ((await st.get("ads/log", { type: "json" })) || []).filter((x) => x.day >= addDays(today, -7)).slice(-5);
  if (logs.length) L.push("", "<b>Что система изменила за неделю:</b>", ...logs.map((x) => `• ${x.text}`));
  const lr = S.learn;
  if (lr && lr.learned) {
    const RU = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"], order = [1, 2, 3, 4, 5, 6, 0];
    L.push("", "<b>🧠 Что система выучила:</b>");
    L.push("Сила дней: " + order.map((k) => `${RU[k]} ${Math.round(lr.weights[k] * 100)}%`).join(" · "));
    if ((lr.weakHours || []).length) L.push("Отдыхает в слабые часы: " + lr.weakHours.map((h) => String(h).padStart(2, "0") + ":00").join(", "));
    if (lr.trend > 1) L.push("Последние 3 дня переписки дешевле обычного — бюджет немного увеличен");
    if (lr.trend < 1) L.push("Последние 3 дня переписки дороже обычного — бюджет немного снижен");
  }
  if (S.audReviewedOn) L.push(`👥 Аудитория проверена ${human(S.audReviewedOn)}${S.audChangedOn ? ` · последнее изменение ${human(S.audChangedOn)}` : " · изменений не требовалось"}`);
  if (S.brake === today) L.push("🛑 Сегодня деньги шли без переписок — реклама остановлена до утра.");
  if (S.paused) L.push("", "⏸ Реклама на паузе (вручную).");
  return L.join("\n");
}
