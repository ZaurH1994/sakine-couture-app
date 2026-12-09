# Sakiné Couture — marketing KPIs (fixed 9 Dec 2026)

These 4 KPIs are the critical measures of the marketing system. Their definitions do not change; new
financial and technical KPIs will be added next to them later. They will also go on the website dashboard.

| # | KPI | Definition | Source | Better | Baseline (Aug–Sep 2026, old way) |
|---|---|---|---|---|---|
| 1 | Cost per conversation | ad spend ÷ conversations started from ads | Meta | lower | **$1.66** ($320.79 / 193) |
| 2 | Conversations a day | conversations started from ads ÷ days | Meta | higher | **3.2** (193 / 61 days) |
| 3 | New bookings & revenue | bookings counted on the day they are **made** (date in the booking id), price; entries typed in later for past rentals are left out | the app | higher | **10 bookings / 1630 ₼ a month** (September) |
| 4 | Return on ads | revenue ÷ ad spend in ₼ (1 $ = 1.70 ₼); all clients come from Instagram | app + Meta | higher | **4.7 ₼ per 1 ₼** (1630 / 343.55) |

Rules
- Periods: yesterday · last 7 days (today included) · month so far — never before 8 Dec 2026 (start of the new system).
- KPI 3 and 4 are compared from day 7, so a few days cannot give a false −100 %.
- Every comparison shows the change against the baseline in % (🟢 better / 🔴 worse).
- Where: Telegram morning report (09:00) and 📊 Статистика → 🎯 KPI; one record per day is kept in the bot store
  (`kpi/daily`) for the trend and the future dashboard.
- Code: `netlify/lib/kpi.mjs`; baseline and frozen history: `netlify/lib/history.mjs`.

Decision rules that use these numbers (ads)
- Each ad is judged on its level (cost per message) **and its direction** (last 3 days vs the 4 before).
  A clearly improving ad gets more money and, on trial, more time — a trend never outweighs a clear level gap.
- 50/50 windows for a clean comparison: a new pair (3 days), too little evidence, or a re-test when the main ad got
  >30 % dearer than its record. Otherwise 25–75 % by results.
- Old campaigns stay paused and are never deleted (history is the basis of every decision).
