# Sakiné Couture — marketing integration log

Plain-language record of decisions and setup steps. No passwords, codes or tokens are ever written here.

## Decisions
- Instagram: **@sakine_couture** (Business account, linked to Facebook Page **Sakineatelier**).
- Business portfolio: **The Leyli Couture**. Ad account **The Leyli Couture**, owned by the portfolio.
  The ad account is paused (card has no balance on purpose) until ad settings are agreed.
- Ads: **read-only first**. Full autonomy only after the owner explicitly confirms the approach and strategy.
- Competitors: from the strategy PDF (By Gunay Rajabli, Voila Couture, Gozalin Couture, Iconic Couture,
  the Baku page with 57,000 followers). The owner will send exact @usernames later.
- Idea for later: also track other Baku rental salons (e.g. @gala_dress_baku).
- Rental data source: the Sakiné app's cloud copy (read-only analytics endpoint, without ID photos or phone numbers).

## Meta developer app — use cases selected (Dec 2026)
1. Create & manage ads with Marketing API
2. Measure ad performance data with Marketing API
3. Capture & manage ad leads with Marketing API
4. Create & manage ads with ads MCP server *(to be researched before use)*
5. Manage messaging & content on Instagram
6. Embed Facebook, Instagram and Threads content in other websites (oEmbed)
7. Manage everything on your Page
8. Connect with customers through WhatsApp *(not used yet; possible later for reminders)*

The app stays in **Development** mode (private to the owner).
Actual rights are decided by the access token: ads permissions are read-only (`ads_read`) until autonomy is approved.

## Status
- [x] Facebook login on computer restored
- [x] Page and Instagram linked in Business Suite
- [ ] Remove former collaborator from People / ad account
- [ ] Ad account verification (Meta alert)
- [x] Meta app **Sakine Couture Insights** created (Development mode), 8 use cases
- [x] System user **sakine-couture-insights-bot**, token (never expires), stored only as a network secret
      of the private cloud environment `sakine-couture-app` (never in chat or in this repo).
      The owner chose to grant all permissions; they are used only after approval of each feature.
- [ ] Instagram "Allow access to messages" = ON
- [ ] Instagram "Download your information" export requested (JSON, all time)
- [x] Live API tests (read-only), Dec 8 2026 — see below

## Live API test results (Dec 8 2026, read-only)
| Test | Result |
|---|---|
| Token identity and permissions | ✅ bot recognised, 28 permissions granted |
| Page + Instagram link | ✅ Page Sakineatelier ↔ @sakine_couture |
| Profile | ✅ 2,242 followers, 41 posts |
| Post / reel statistics | ✅ views, reach, likes, comments, saves, shares, watch time (reels), profile visits and follows (posts) |
| Account statistics (28 days) | ✅ reach, views, profile views, accounts engaged, interactions, website clicks |
| Audience | ✅ city, age, gender of followers |
| Stories | ✅ readable while live (none live at test time) |
| DMs | ✅ read access works via the Page key; at least 1,000 conversations back to Nov 2025. Only the most recent messages of each conversation are returned (Meta limit) |
| Competitor lookup | ✅ works by exact @username (tested on a public Baku rental salon) |
| Ad history | ✅ lifetime spend, reach, clicks, conversations started; 3 campaigns |
| Posting / ad changes | ⏸ not tested on purpose (read-only phase) |

## Decisions — automatic Stories (Dec 8 2026)
- Up to **5 stories per day**, reposted from existing posts and reels (photos and videos).
- Times spread over the owner's real activity windows (Baku time), recalculated from data and story performance.
  First measurement: followers online peak 18:00–23:00; clients write most at 21:00–23:00, then 11:00–12:00 and 17:00;
  busiest DM days Saturday, Monday, Friday. Starting slots: 11:30 · 17:00 · 20:00 · 21:30 · 22:30.
- Selection: best performance (reach, saves, shares) + dresses free in the coming days (from the app) + variety
  (no repeat of a post within 14 days, no same dress twice a day, alternate photo types, sometimes rediscover older posts).
- Approval: Telegram preview **15 minutes before** each story with a "Reject" button. **No action = posted automatically.**
- Telegram bot: option **A** (commands and buttons, no AI API). Can switch to free-text questions later.
- Photo stories tested OK (container created, not published). Reels need trimming to ≤60 s — to build and test.

## Decisions — WhatsApp
- Business number is on the WhatsApp Business app; no Windows companion.
- Business is not officially registered → Meta business verification not possible now.
- Owner chose: use a **third-party provider if free** (researching options).
