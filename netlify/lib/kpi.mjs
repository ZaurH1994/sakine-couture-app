// The 4 KPIs of the marketing system, always shown against the baseline (Aug–Sep 2026, before the new system):
//   1. Cost per conversation ($)          — Meta: spend ÷ conversations started from ads        (lower is better)
//   2. Conversations a day                — Meta: conversations started from ads per day          (higher is better)
//   3. Bookings and revenue (₼)           — the app: bookings by pickup date, price               (higher is better)
//   4. Return on ads (₼ revenue per 1 ₼)  — revenue ÷ ad spend (1.70 ₼ per $); all clients come from Instagram
// Periods: yesterday · last 7 days (today included) · this month so far.
import { graph } from "./meta.mjs";
import { AD_ACCOUNT, conv } from "./ads.mjs";
import { addDays, loadLatest } from "./telegram.mjs";
import { BASELINE, NEW_SINCE } from "./history.mjs";

const AZN = 1.7;
const num = (x) => parseFloat(x) || 0;
const B = {
  cpc: BASELINE.spendUsd / BASELINE.conversations,
  perDay: BASELINE.conversations / BASELINE.days,
  bookingsMonth: BASELINE.bookings, revenueMonth: BASELINE.revenueAzn,
  roas: BASELINE.revenueAzn / BASELINE.spendAzn,
  costPerBooking: BASELINE.spendAzn / BASELINE.bookings,
};
export const baselineKpi = B;

async function ads(since, until) {
  const j = await graph(`${AD_ACCOUNT}/insights`, { fields: "spend,actions", time_range: JSON.stringify({ since, until }) });
  const r = (j.data && j.data[0]) || {};
  return { spend: num(r.spend), conv: conv(r) };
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
  const [ay, aw, am, doc] = await Promise.all([ads(y, y), ads(w0, today), ads(m0, today), loadLatest(context).catch(() => null)]);
  const rec = doc && doc.records;
  const bm = bookingsIn(rec, m0, today);
  const md = days(m0, today);
  return {
    cpc: { y: ay.conv ? ay.spend / ay.conv : null, w: aw.conv ? aw.spend / aw.conv : null, m: am.conv ? am.spend / am.conv : null, base: B.cpc },
    perDay: { y: ay.conv, w: aw.conv / days(w0, today), m: am.conv / md, base: B.perDay },
    bookings: { m: bm.n, revenue: bm.revenue, pace: bm.n * 30 / md, since: m0, days: md, base: B.bookingsMonth, baseRevenue: B.revenueMonth },
    roas: { m: am.spend ? bm.revenue / (am.spend * AZN) : null, base: B.roas,
      costPerBooking: bm.n ? am.spend * AZN / bm.n : null, baseCostPerBooking: B.costPerBooking },
    spend: { y: ay.spend, w: aw.spend, m: am.spend },
  };
}

const pct = (now, base, lowerIsBetter) => {
  if (now == null || !base) return "";
  const d = (now - base) / base, good = lowerIsBetter ? d < 0 : d > 0;
  return ` ${good ? "🟢" : "🔴"} ${d > 0 ? "+" : ""}${Math.round(d * 100)}%`;
};
const usd = (x) => (x == null ? "—" : "$" + x.toFixed(2));
export function kpiText(k) {
  return [
    `🎯 <b>KPI</b> (сравнение с ${BASELINE.label}, когда реклама шла по-старому)`,
    `1️⃣ Цена переписки: вчера ${usd(k.cpc.y)} · 7 дн ${usd(k.cpc.w)} · месяц <b>${usd(k.cpc.m)}</b> — было ${usd(k.cpc.base)}${pct(k.cpc.m, k.cpc.base, true)}`,
    `2️⃣ Переписок в день: вчера ${k.perDay.y} · 7 дн ${k.perDay.w.toFixed(1)} · месяц <b>${k.perDay.m.toFixed(1)}</b> — было ${k.perDay.base.toFixed(1)}${pct(k.perDay.m, k.perDay.base, false)}`,
    `3️⃣ Новые брони с ${k.bookings.since.slice(8)}.${k.bookings.since.slice(5, 7)}: <b>${k.bookings.m}</b> на ${k.bookings.revenue} ₼ ${k.bookings.days >= 7 ? `(темп ≈ ${k.bookings.pace.toFixed(0)} за 30 дней)` : "(темп и сравнение — с 7-го дня)"} — было ${k.bookings.base} на ${k.bookings.baseRevenue} ₼ в месяц${k.bookings.days >= 7 ? pct(k.bookings.pace, k.bookings.base, false) : ""}`,
    `4️⃣ Отдача рекламы: <b>${k.roas.m == null ? "—" : k.roas.m.toFixed(1) + " ₼"}</b> выручки на 1 ₼ рекламы — было ${k.roas.base.toFixed(1)} ₼${k.bookings.days >= 7 ? pct(k.roas.m, k.roas.base, false) : " (сравнение с 7-го дня)"}`
      + `${k.roas.costPerBooking != null ? ` · реклама на бронь ${k.roas.costPerBooking.toFixed(0)} ₼ (было ${k.roas.baseCostPerBooking.toFixed(0)} ₼)` : ""}`,
  ].join("\n");
}
