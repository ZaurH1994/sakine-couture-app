// Frozen copy of the ad history (read from Meta on 9 Dec 2026). The old campaigns ("Insta Trafik", "Reklam", …)
// stay PAUSED and are NEVER deleted — the owner's rule: the whole approach is built on history. This copy is only a
// second safety net: past results per Instagram post, monthly ad spend for the app's expenses, the KPI baseline.

// past ad results per Instagram post in the old campaigns (all time until 7 Dec 2026)
export const OLD_CAMPAIGNS = new Set(["120234428087130233", "120215835742990233", "120215791883620233"]);
export const FROZEN_POSTS = {
  "18035093423390500": { spend: 86.6, conv: 124 }, "17993907647762799": { spend: 22.34, conv: 19 },
  "18038661326458342": { spend: 14.22, conv: 13 }, "18069932755800319": { spend: 9.08, conv: 7 },
  "17869592550289261": { spend: 13.72, conv: 14 }, "18247513054289533": { spend: 478.29, conv: 473 },
  "17916666009208510": { spend: 159.51, conv: 111 }, "18068666594358144": { spend: 46.94, conv: 50 },
  "17878935456622552": { spend: 59.92, conv: 28 }, "18095686448184868": { spend: 102.92, conv: 38 },
  "18109687444588689": { spend: 78.15, conv: 60 }, "18123291868846323": { spend: 19.04, conv: 9 },
};

// monthly Meta ad spend (USD) for closed months — the app's automatic ad expenses never lose them
export const FROZEN_MONTHS = { "2026-08": 118.70, "2026-09": 202.09, "2026-10": 0, "2026-11": 0 };

// KPI baseline = the months with high ad investment before the new system (Aug + Sep 2026)
export const BASELINE = {
  label: "авг–сен 2026",
  spendUsd: 320.79, conversations: 193, days: 32,      // Meta: conversations started from ads; ads ran on 32 of the
                                                         // 61 days (stopped in between) — per day = per day WITH ads
  bookings: 10, revenueAzn: 1630, spendAzn: 343.55,      // app: bookings MADE in September (date from the booking id;
                                                         // entries typed in later for past rentals are left out)
};
// cost per conversation $1.66 · 3.2 conversations a day · 10 bookings / 1630 ₼ a month · 4.7 ₼ per 1 ₼ of ads
export const NEW_SINCE = "2026-12-08";
// Views behind the baseline (Aug–Sep 2026): 213,251 views → $1.50 per 1000 views, 0.91 messages per 1000 views
export const BASELINE_VIEWS = { impressions: 213251 };
// Instagram account, 1 Aug - 29 Sep 2026 (60 days; ads then were set to bring profile visits):
// 19,504 profile visits from 387,852 views (50.3 per 1000), 465 new followers and 124 unfollows
export const BASELINE_PROFILE = { days: 60, profileViews: 19504, views: 387852, follows: 465, unfollows: 124 };                  // the new system started
// Main vs second ad before the new system (Aug–Sep, 32 days with ads; one ad on 20 days, 2–3 ads on 12 days).
// "Main" = the ad with the biggest spend that day, "second" = the other ads.
export const BASELINE_ROLES = {
  main: { spendUsd: 296.07, conversations: 184, days: 32 },     // $1.61 per conversation, 5.75 a day
  second: { spendUsd: 24.72, conversations: 9, days: 12 },      // $2.75 per conversation, 0.75 a day (days it ran)
};
// September: 10 bookings made from 107 ad conversations → 9.3 bookings per 100 conversations
export const BASELINE_SEP_CONVERSATIONS = 107;
