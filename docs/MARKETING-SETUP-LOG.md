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
- [ ] Meta app created (Dashboard screenshot)
- [ ] System user + read-only token, entered through a secure form (never in chat)
- [ ] Instagram "Allow access to messages" = ON
- [ ] Instagram "Download your information" export requested (JSON, all time)
- [ ] Live API tests T1–T10
