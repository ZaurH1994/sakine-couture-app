// The 4 KPIs of the marketing system, always shown against the baseline (Aug–Sep 2026, before the new system):
//   1. Cost per conversation ($)          — Meta: spend ÷ conversations started from ads        (lower is better)
//   2. Conversations a day                — Meta: conversations started from ads per day          (higher is better)
//   3. Bookings and revenue (₼)           — the app: bookings by pickup date, price               (higher is better)
//   4. Return on ads (₼ revenue per 1 ₼)  — revenue ÷ ad spend (1.70 ₼ per $); all clients come from Instagram
// Periods: yesterday · last 7 days (today included) · this month so far.
import { graph } from "./meta.mjs";
import { AD_ACCOUNT, conv } from "./ads.mjs";
import { addDays, loadLatest } from "./telegram.mjs";
import { BASELINE, NEW_SINCE, BASELINE_SEP_CONVERSATIONS, BASELINE_ROLES, BASELINE_VIEWS, BASELINE_PROFILE } from "./history.mjs";
import { IG_USER_ID } from "./meta.mjs";
import { botStore } from "./telegram.mjs";

const AZN = 1.7;
const num = (x) => parseFloat(x) || 0;
const B = {
  cpc: BASELINE.spendUsd / BASELINE.conversations,
  perDay: BASELINE.conversations / BASELINE.days,
  bookingsMonth: BASELINE.bookings, revenueMonth: BASELINE.revenueAzn,
  roas: BASELINE.revenueAzn / BASELINE.spendAzn,
  conversion: 100 * BASELINE.bookings / BASELINE_SEP_CONVERSATIONS,          // bookings per 100 conversations
  bookingsWeek: BASELINE.bookings * 7 / 30, revenueWeek: BASELINE.revenueAzn * 7 / 30,
  costPerBooking: BASELINE.spendAzn / BASELINE.bookings,
};
export const baselineKpi = B;
const BR = Object.fromEntries(Object.entries(BASELINE_ROLES).map(([k, v]) => [k, { cpc: v.spendUsd / v.conversations, perDay: v.conversations / v.days, spendPerDay: v.spendUsd / v.days }]));

// results split by role: main ad vs second ad (trial / runner-up / the owner's second post), day by day
export async function roleSplit(context, since, until) {
  const st = botStore(context);
  const roles = (await st.get("ads/roles", { type: "json" }).catch(() => null)) || {};
  // days before roles were recorded: today's roles from the ad settings
  const S = (await st.get("ads/settings", { type: "json" }).catch(() => null)) || {};
  const nowRoles = Object.fromEntries((S.slots || []).map((x) => [x.adId, x.role === "champion" ? "main" : "second"]));
  const j = await graph(`${AD_ACCOUNT}/insights`, { fields: "ad_id,spend,actions", level: "ad", time_increment: 1, limit: 500,
    time_range: JSON.stringify({ since, until }) });
  const out = { main: { spend: 0, conv: 0, days: new Set() }, second: { spend: 0, conv: 0, days: new Set() } };
  const lastRoles = roles[Object.keys(roles).sort().pop()] || nowRoles;
  for (const r of j.data || []) {
    const role = ((roles[r.date_start] || lastRoles)[r.ad_id]) || "second";
    const o = out[role]; o.spend += num(r.spend); o.conv += conv(r); if (num(r.spend) > 0) o.days.add(r.date_start);
  }
  for (const k of ["main", "second"]) { const o = out[k]; o.days = o.days.size; o.cpc = o.conv ? o.spend / o.conv : null; o.perDay = o.days ? o.conv / o.days : null; }
  return out;
}

async function ads(since, until) {
  const j = await graph(`${AD_ACCOUNT}/insights`, { fields: "spend,impressions,actions", time_range: JSON.stringify({ since, until }) });
  const r = (j.data && j.data[0]) || {};
  return { spend: num(r.spend), conv: conv(r), views: num(r.impressions) };
}
// Instagram account (organic + ads): profile visits, views, new followers and unfollows for whole Baku days [since, until]
const bakuMidnight = (iso) => Math.floor(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), -4) / 1000);
export async function profileStats(since, until) {
  const range = { period: "day", metric_type: "total_value", since: bakuMidnight(since), until: bakuMidnight(addDays(until, 1)) };
  const [a, f] = await Promise.all([
    graph(`${IG_USER_ID}/insights`, { ...range, metric: "profile_views,views" }),
    graph(`${IG_USER_ID}/insights`, { ...range, metric: "follows_and_unfollows", breakdown: "follow_type" }),
  ]);
  const v = Object.fromEntries((a.data || []).map((m) => [m.name, num(m.total_value && m.total_value.value)]));
  const res = (((f.data || [])[0] || {}).total_value || {}).breakdowns?.[0]?.results || [];
  const by = Object.fromEntries(res.map((r) => [r.dimension_values[0], num(r.value)]));
  return { profileViews: v.profile_views || 0, views: v.views || 0, follows: by.FOLLOWER || 0, unfollows: by.NON_FOLLOWER || 0 };
}
// a booking counts on the day it was MADE (the app's ids start with the creation time); entries typed in afterwards
// for rentals that had already happened are left out
export const madeOn = (b) => { const t = parseInt(String(b.id || "").slice(0, 8), 36); return t > 1.6e12 ? new Date(t + 4 * 3600000).toISOString().slice(0, 10) : null; };
export function bookingsIn(records, since, until) {
  const b = ((records && records.bookings) || []).filter((x) => { const d = madeOn(x);
    return x.status !== "cancelled" && d && d >= since && d <= until && (x.dateOut || d) >= d; });
  return { n: b.length, revenue: b.reduce((s, x) => s + num(x.price), 0) };
}
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;

export async function kpis(context, today) {
  // periods never reach back before the new system started, so old days without ads do not blur the comparison
  const clip = (d) => (d < NEW_SINCE ? NEW_SINCE : d);
  const y = addDays(today, -1), w0 = clip(addDays(today, -6)), m0 = clip(today.slice(0, 8) + "01");
  // "per day" figures use whole days only (today is still running)
  const full = (a) => (a <= y ? a : null);
  const [ay, aw, am, doc, rs, amc, awc] = await Promise.all([ads(y, y), ads(w0, today), ads(m0, today), loadLatest(context).catch(() => null),
    full(w0) ? roleSplit(context, w0, y).catch(() => null) : null,
    full(m0) ? ads(m0, y) : { spend: 0, conv: 0 }, full(w0) ? ads(w0, y) : { spend: 0, conv: 0 }]);
  const mdFull = full(m0) ? days(m0, y) : 0, wdFull = full(w0) ? days(w0, y) : 0;
  const [py, pm] = await Promise.all([profileStats(y, y).catch(() => null), full(m0) ? profileStats(m0, y).catch(() => null) : null]);
  const rec = doc && doc.records;
  const bm = bookingsIn(rec, m0, today), bw = bookingsIn(rec, w0, today);
  // the previous full week (Mon–Sun) and the previous month, for the weekly / monthly absolute comparison
  const wd = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10))).getUTCDay();
  const lastMon = addDays(today, -((wd + 6) % 7) - 7), lastSun = addDays(lastMon, 6);
  const pm0 = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 2, 1)).toISOString().slice(0, 10);
  const pm1 = addDays(today.slice(0, 8) + "01", -1);
  const [aLW, aPM] = await Promise.all([ads(clip(lastMon), lastSun).catch(() => ({ spend: 0, conv: 0 })), ads(clip(pm0), pm1).catch(() => ({ spend: 0, conv: 0 }))]);
  const bLW = bookingsIn(rec, clip(lastMon), lastSun), bPM = bookingsIn(rec, clip(pm0), pm1);
  const md = days(m0, today);
  return {
    cpc: { y: ay.conv ? ay.spend / ay.conv : null, w: aw.conv ? aw.spend / aw.conv : null, m: am.conv ? am.spend / am.conv : null, base: B.cpc },
    perDay: { y: ay.conv, w: wdFull ? awc.conv / wdFull : null, m: mdFull ? amc.conv / mdFull : null, base: B.perDay,
      spendPerDay: mdFull ? amc.spend / mdFull : null },
    bookings: { m: bm.n, revenue: bm.revenue, pace: bm.n * 30 / md, since: m0, days: md, base: B.bookingsMonth, baseRevenue: B.revenueMonth },
    roas: { m: am.spend ? bm.revenue / (am.spend * AZN) : null, base: B.roas,
      costPerBooking: bm.n ? am.spend * AZN / bm.n : null, baseCostPerBooking: B.costPerBooking },
    spend: { y: ay.spend, w: aw.spend, m: am.spend },
    profile: (() => {
      const B = BASELINE_PROFILE, per = (p) => (p && p.views ? 1000 * p.profileViews / p.views : null);
      return { y: py, m: pm, mDays: mdFull, perK: { y: per(py), m: per(pm), base: 1000 * B.profileViews / B.views },
        visitsPerDay: { m: pm && mdFull ? pm.profileViews / mdFull : null, base: B.profileViews / B.days },
        followsPerDay: { m: pm && mdFull ? pm.follows / mdFull : null, base: B.follows / B.days },
        netPerDay: { m: pm && mdFull ? (pm.follows - pm.unfollows) / mdFull : null, base: (B.follows - B.unfollows) / B.days } };
    })(),
    // the two parts of the cost per message: price of 1000 views × how many of 1000 viewers write
    views: {
      cpm: { y: ay.views ? 1000 * ay.spend / ay.views : null, m: am.views ? 1000 * am.spend / am.views : null, base: 1000 * BASELINE.spendUsd / BASELINE_VIEWS.impressions },
      rate: { y: ay.views ? 1000 * ay.conv / ay.views : null, m: am.views ? 1000 * am.conv / am.views : null, base: 1000 * BASELINE.conversations / BASELINE_VIEWS.impressions },
    },
    counts: { w: awc.conv, wDays: wdFull || 0 },
    roles: rs ? { main: { ...rs.main, base: BR.main }, second: { ...rs.second, base: BR.second } } : null,
    // KPI 3 (daily): bookings per 100 conversations — do the messages turn into rentals? (7 days and month, rolling)
    conversion: { w: aw.conv ? 100 * bw.n / aw.conv : null, m: am.conv ? 100 * bm.n / am.conv : null, base: B.conversion, wDays: days(w0, today) },
    week: { from: lastMon, to: lastSun, n: bLW.n, revenue: bLW.revenue, spend: aLW.spend, conv: aLW.conv, partial: lastMon < NEW_SINCE,
      base: B.bookingsWeek, baseRevenue: B.revenueWeek },
    month: { from: pm0, to: pm1, n: bPM.n, revenue: bPM.revenue, spend: aPM.spend, conv: aPM.conv, partial: pm0 < NEW_SINCE,
      base: B.bookingsMonth, baseRevenue: B.revenueMonth },
  };
}

const pct = (now, base, lowerIsBetter) => {
  if (now == null || !base) return "";
  const d = (now - base) / base, good = lowerIsBetter ? d < 0 : d > 0;
  return ` ${good ? "🟢" : "🔴"} ${d > 0 ? "+" : ""}${Math.round(d * 100)}%`;
};
const usd = (x) => (x == null ? "—" : "$" + x.toFixed(2));
const fx = (x, d) => (x == null ? "—" : x.toFixed(d));
export function kpiText(k) {
  return [
    `🎯 <b>KPI</b> (сравнение с ${BASELINE.label}, когда реклама шла по-старому)`,
    `1️⃣ Цена переписки: вчера ${usd(k.cpc.y)} · 7 дн ${usd(k.cpc.w)} · месяц <b>${usd(k.cpc.m)}</b> — было ${usd(k.cpc.base)}${pct(k.cpc.m, k.cpc.base, true)}`,
    // the number of messages next to their price, always against the average before (6.0 a day with ads)
    `   Сообщений: вчера <b>${k.perDay.y}</b> (в среднем было ${k.perDay.base.toFixed(1)})${pct(k.perDay.y, k.perDay.base, false)}`
      + ` · за ${k.counts.wDays} дн <b>${k.counts.w}</b> (было бы ${Math.round(k.perDay.base * k.counts.wDays)})${pct(k.counts.w, k.perDay.base * k.counts.wDays, false)}`,
    `   🔎 Из чего цена: 1000 показов — вчера ${usd(k.views.cpm.y)} · месяц <b>${usd(k.views.cpm.m)}</b> (было ${usd(k.views.cpm.base)})${pct(k.views.cpm.m, k.views.cpm.base, true)}`
      + ` · сообщений на 1000 показов — вчера ${k.views.rate.y == null ? "—" : k.views.rate.y.toFixed(2)} · месяц <b>${k.views.rate.m == null ? "—" : k.views.rate.m.toFixed(2)}</b> (было ${k.views.rate.base.toFixed(2)})${pct(k.views.rate.m, k.views.rate.base, false)}`,
    `2️⃣ Переписок в день: вчера ${k.perDay.y} · 7 дн ${k.perDay.w == null ? "—" : k.perDay.w.toFixed(1)} · месяц <b>${k.perDay.m == null ? "—" : k.perDay.m.toFixed(1)}</b> — было ${k.perDay.base.toFixed(1)} (в дни с рекламой)${pct(k.perDay.m, k.perDay.base, false)} · расход в день ${k.perDay.spendPerDay == null ? "—" : "$" + k.perDay.spendPerDay.toFixed(2)} — было $${(BASELINE.spendUsd / BASELINE.days).toFixed(2)}`,
    ...(k.roles ? [
      // messages per day depend on how much money the ad got that day, so the fair comparison is also shown:
      // messages per $1 (and the money per day that produced them)
      `   🏆 Главное (7 дн): ${usd(k.roles.main.cpc)} за переписку${pct(k.roles.main.cpc, k.roles.main.base.cpc, true)} · сообщений ${k.roles.main.conv} (${k.roles.main.perDay == null ? "—" : k.roles.main.perDay.toFixed(1)} в день при $${k.roles.main.days ? (k.roles.main.spend / k.roles.main.days).toFixed(2) : "0"}/день) — было ${k.roles.main.base.perDay.toFixed(1)} в день при $${k.roles.main.base.spendPerDay.toFixed(2)}/день · на $1: <b>${k.roles.main.spend ? (k.roles.main.conv / k.roles.main.spend).toFixed(1) : "—"}</b> сообщ. (было ${(1 / k.roles.main.base.cpc).toFixed(1)})${pct(k.roles.main.spend ? k.roles.main.conv / k.roles.main.spend : null, 1 / k.roles.main.base.cpc, false)}`,
      // messages per day depend on how much money the ad got that day, so the fair comparison is also shown:
      // messages per $1 (and the money per day that produced them)
      `   🥈 Второе (7 дн): ${usd(k.roles.second.cpc)} за переписку${pct(k.roles.second.cpc, k.roles.second.base.cpc, true)} · сообщений ${k.roles.second.conv} (${k.roles.second.perDay == null ? "—" : k.roles.second.perDay.toFixed(1)} в день при $${k.roles.second.days ? (k.roles.second.spend / k.roles.second.days).toFixed(2) : "0"}/день) — было ${k.roles.second.base.perDay.toFixed(1)} в день при $${k.roles.second.base.spendPerDay.toFixed(2)}/день · на $1: <b>${k.roles.second.spend ? (k.roles.second.conv / k.roles.second.spend).toFixed(1) : "—"}</b> сообщ. (было ${(1 / k.roles.second.base.cpc).toFixed(1)})${pct(k.roles.second.spend ? k.roles.second.conv / k.roles.second.spend : null, 1 / k.roles.second.base.cpc, false)}`,
    ] : []),
    `3️⃣ Брони на 100 переписок: 7 дн ${k.conversion.w == null ? "—" : k.conversion.w.toFixed(1)} · месяц <b>${k.conversion.m == null ? "—" : k.conversion.m.toFixed(1)}</b> — было ${k.conversion.base.toFixed(1)}${k.conversion.wDays >= 7 ? pct(k.conversion.m, k.conversion.base, false) : " (сравнение с 7-го дня)"}`,
    `4️⃣ Отдача рекламы: <b>${k.roas.m == null ? "—" : k.roas.m.toFixed(1) + " ₼"}</b> выручки на 1 ₼ рекламы — было ${k.roas.base.toFixed(1)} ₼${k.bookings.days >= 7 ? pct(k.roas.m, k.roas.base, false) : " (сравнение с 7-го дня)"}`
      + `${k.roas.costPerBooking != null ? ` · реклама на бронь ${k.roas.costPerBooking.toFixed(0)} ₼ (было ${k.roas.baseCostPerBooking.toFixed(0)} ₼)` : ""}`,
    `5️⃣ Визиты в профиль на 1000 показов: вчера ${fx(k.profile.perK.y, 1)} · месяц <b>${fx(k.profile.perK.m, 1)}</b> — было ${k.profile.perK.base.toFixed(1)}${pct(k.profile.perK.m, k.profile.perK.base, false)}`
      + ` · визитов в день ${fx(k.profile.visitsPerDay.m, 0)} (было ${k.profile.visitsPerDay.base.toFixed(0)})${pct(k.profile.visitsPerDay.m, k.profile.visitsPerDay.base, false)}`,
    `6️⃣ Подписчики: вчера +${k.profile.y ? k.profile.y.follows : "—"} / −${k.profile.y ? k.profile.y.unfollows : "—"} · в день <b>+${fx(k.profile.followsPerDay.m, 1)}</b> (было +${k.profile.followsPerDay.base.toFixed(1)})${pct(k.profile.followsPerDay.m, k.profile.followsPerDay.base, false)}`
      + ` · чистый рост в день ${fx(k.profile.netPerDay.m, 1)} (было ${k.profile.netPerDay.base.toFixed(1)})${pct(k.profile.netPerDay.m, k.profile.netPerDay.base, false)}`
  ].join("\n");
}
// absolute numbers only for whole periods: every Monday (last week) and on the 1st (last month)
export function periodText(k, which) {
  const p = which === "month" ? k.month : k.week, d = (x) => `${x.slice(8)}.${x.slice(5, 7)}`;
  if (p.partial) return `${which === "month" ? "📅 Месяц" : "🗓 Неделя"} ${d(p.from)}–${d(p.to)}: неполный период (новая система с ${d(NEW_SINCE)}) — сравнение со следующего`;
  return [`${which === "month" ? "📅 <b>Месяц</b>" : "🗓 <b>Неделя</b>"} ${d(p.from)}–${d(p.to)}`,
    `Брони: <b>${p.n}</b> — было ${p.base.toFixed(1)}${pct(p.n, p.base, false)} · выручка <b>${p.revenue} ₼</b> — было ${Math.round(p.baseRevenue)} ₼${pct(p.revenue, p.baseRevenue, false)}`,
    `Реклама: $${p.spend.toFixed(2)} → ${p.conv} переписок${p.spend ? ` · ${(p.revenue / (p.spend * AZN)).toFixed(1)} ₼ выручки на 1 ₼` : ""}`].join("\n");
}
