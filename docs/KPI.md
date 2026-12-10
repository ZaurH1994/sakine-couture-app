# Sakiné Couture — marketing KPIs (fixed 9 Dec 2026)

These 4 KPIs are the critical measures of the marketing system. Their definitions do not change; new
financial and technical KPIs will be added next to them later. They will also go on the website dashboard.

| # | KPI | Definition | Source | Better | Baseline (Aug–Sep 2026, old way) |
|---|---|---|---|---|---|
| 1 | Cost per conversation | ad spend ÷ conversations started from ads | Meta | lower | **$1.66** ($320.79 / 193) |
| 2 | Conversations a day | conversations started from ads ÷ whole days with ads | Meta | higher | **6.0** (193 / 32 days — ads ran on 32 of the 61 days); shown with spend per day (before $10.02) |
| 3 | Bookings per 100 conversations (daily, rolling 7 days and month) | bookings made ÷ conversations from ads × 100 — do the messages turn into rentals? | app + Meta | higher | **9.3** (10 / 107, September) |
| 4 | Return on ads | revenue ÷ ad spend in ₼ (1 $ = 1.70 ₼); all clients come from Instagram | app + Meta | higher | **4.7 ₼ per 1 ₼** (1630 / 343.55) |

Diagnostics under KPI 1 (why the price is what it is): **price per 1000 views** (before $1.50, lower is better) and
**messages per 1000 views** (before 0.91, higher is better). Cost per message = price per 1000 views ÷ messages per 1000 views.

| 5 | Profile visits per 1000 views (+ visits a day) | Instagram account: profile visits ÷ views × 1000 | Instagram | higher | **50.3** per 1000 · 325 a day (Aug–Sep, 60 days) |
| 6 | New followers a day (+ unfollows, net growth) | Instagram account: follows / unfollows | Instagram | higher | **+7.8** a day, net **+5.7** |

KPI 5-6 are account-wide (organic + ads). In Aug–Sep the ads were set to bring **profile visits**; now they are set to bring
**messages** - so fewer profile visits and followers from ads is expected and is not the goal; the KPIs show the trade-off.

Split by role (KPI 1 and 2, last 7 whole days): the **main** ad vs the **second** ad (trial / runner-up / the owner's
second post), using the role each ad had on each day (`ads/roles`). Baseline Aug–Sep — main = the ad with the biggest
spend that day: $1.61 and 5.75 a day; second = the other ads: $2.75 and 0.75 a day (12 days with 2+ ads).

Absolute numbers (bookings, revenue) only for whole periods — never daily:
- every Monday: last week (Mon–Sun) vs baseline week (2.3 bookings / 380 ₼);
- on the 1st: last month vs baseline month (10 bookings / 1630 ₼).
Bookings count on the day they are **made** (date in the booking id); entries typed in later for past rentals are left out.

Rules
- **Messages always next to their price:** every cost-per-message figure is shown together with the number of messages and the average before (6.0 a day with ads), for the total and for the main / second ad.
- "Per day" figures use whole days only (today is still running).
- Periods: yesterday · last 7 days (today included) · month so far — never before 8 Dec 2026 (start of the new system).
- KPI 3 and 4 are compared from day 7, so a few days cannot give a false −100 %; a partial week/month is not compared.
- Every comparison shows the change against the baseline in % (🟢 better / 🔴 worse).
- Where: Telegram morning report (09:00) and 📊 Статистика → 🎯 KPI; one record per day is kept in the bot store
  (`kpi/daily`) for the trend and the future dashboard.
- Code: `netlify/lib/kpi.mjs`; baseline and frozen history: `netlify/lib/history.mjs`.

Decision rules that use these numbers (ads)
- Each ad is judged on its level (cost per message) **and its direction** (last 3 days vs the 4 before).
  A clearly improving ad gets more money and, on trial, more time — a trend never outweighs a clear level gap.
- 50/50 windows for a clean comparison: a new pair (3 days), too little evidence, or a re-test when the main ad got
  >30 % dearer than its record. Otherwise 25–75 % by results.
- Finding better posts: every post is first tested for free as a story; messages per story, DM demand and organic
  reactions rank the untested posts for the ad trial slot. A trial ends as soon as the evidence is enough (from day 3:
  8+ conversations or the cost of ~8), else at day 7 (up to 14). A tried post is not retried for 60 days.
- Old campaigns stay paused and are never deleted (history is the basis of every decision).
