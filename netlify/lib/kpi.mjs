// The 4 KPIs of the marketing system, always shown against the baseline (Aug–Sep 2026, before the new system):
//   1. Cost per conversation ($)          — Meta: spend ÷ conversations started from ads        (lower is better)
//   2. Conversations a day                — Meta: conversations started from ads per day          (higher is better)
//   3. Bookings and revenue (₼)           — the app: bookings by pickup date, price               (higher is better)
//   4. Return on ads (₼ revenue per 1 ₼)  — revenue ÷ ad spend (1.70 ₼ per $); all clients come from Instagram
// Periods: yesterday · last 7 days (today included) · this month so far.
import { graph } from "./meta.mjs";
import { AD_ACCOUNT, conv } from "./ads.mjs";
import { addDays, loadLatest } from "./telegram.mjs";
import { BASELINE, NEW_SINCE, BASELINE_SEP_CONVERSATIONS } from "./history.mjs";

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
    perDay: { y: ay.conv, w: aw.conv / days(w0, today), m: am.conv / md, base: B.perDay },
    bookings: { m: bm.n, revenue: bm.revenue, pace: bm.n * 30 / md, since: m0, days: md, base: B.bookingsMonth, baseRevenue: B.revenueMonth },
    roas: { m: am.spend ? bm.revenue / (am.spend * AZN) : null, base: B.roas,
      costPerBooking: bm.n ? am.spend * AZN / bm.n : null, baseCostPerBooking: B.costPerBooking },
    spend: { y: ay.spend, w: aw.spend, m: am.spend },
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
export function kpiText(k) {
  return [
    `🎯 <b>KPI</b> (сравнение с ${BASELINE.label}, когда реклама шла по-старому)`,
    `1️⃣ Цена переписки: вчера ${usd(k.cpc.y)} · 7 дн ${usd(k.cpc.w)} · месяц <b>${usd(k.cpc.m)}</b> — было ${usd(k.cpc.base)}${pct(k.cpc.m, k.cpc.base, true)}`,
    `2️⃣ Переписок в день: вчера ${k.perDay.y} · 7 дн ${k.perDay.w.toFixed(1)} · месяц <b>${k.perDay.m.toFixed(1)}</b> — было ${k.perDay.base.toFixed(1)}${pct(k.perDay.m, k.perDay.base, false)}`,
    `3️⃣ Брони на 100 переписок: 7 дн ${k.conversion.w == null ? "—" : k.conversion.w.toFixed(1)} · месяц <b>${k.conversion.m == null ? "—" : k.conversion.m.toFixed(1)}</b> — было ${k.conversion.base.toFixed(1)}${k.conversion.wDays >= 7 ? pct(k.conversion.m, k.conversion.base, false) : " (сравнение с 7-го дня)"}`,
    `4️⃣ Отдача рекламы: <b>${k.roas.m == null ? "—" : k.roas.m.toFixed(1) + " ₼"}</b> выручки на 1 ₼ рекламы — было ${k.roas.base.toFixed(1)} ₼${k.bookings.days >= 7 ? pct(k.roas.m, k.roas.base, false) : " (сравнение с 7-го дня)"}`
      + `${k.roas.costPerBooking != null ? ` · реклама на бронь ${k.roas.costPerBooking.toFixed(0)} ₼ (было ${k.roas.baseCostPerBooking.toFixed(0)} ₼)` : ""}`,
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
