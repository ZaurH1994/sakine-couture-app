// Meta Marketing API write calls: pause/activate, budgets, campaign + ads from existing Instagram posts.
// Setup verified against Meta docs (Dec 2026): objective OUTCOME_ENGAGEMENT, ad set destination INSTAGRAM_DIRECT,
// optimization CONVERSATIONS, billing IMPRESSIONS; creative = existing post + "Send message" (INSTAGRAM_MESSAGE).
import { graph, IG_USER_ID, PAGE_ID } from "./meta.mjs";
import { AD_ACCOUNT, log, saveSettings, getSettings, monthSpend, plannedDaily, isBlockedCreate } from "./ads.mjs";
import { bakuToday } from "./telegram.mjs";
import { zernioOn, zernioCreateAd } from "./zernio.mjs";
import { loadCandidates, scorePost, demandMap } from "./stories.mjs";

const BAKU_REGION = "146"; // Meta location key used by the account's earlier Baku campaigns
const TARGETING = {
  geo_locations: { regions: [{ key: BAKU_REGION }], location_types: ["home", "recent"] },
  genders: [2], age_min: 18, age_max: 65, age_range: [20, 40],        // with Advantage+ audience: suggestions, location is strict
  publisher_platforms: ["instagram"], instagram_positions: ["stream", "story", "reels"], device_platforms: ["mobile"],
  targeting_automation: { advantage_audience: 1 },
};
const J = (o) => JSON.stringify(o);

async function createAd(adsetId, post) {
  // until Meta verification: through Zernio (its approved app); the ad comes back paused and is switched on by the manager
  if (zernioOn()) { const id = await zernioCreateAd(adsetId, post); await graph(id, { status: "ACTIVE" }, "POST"); return id; }
  const cr = await graph(`${AD_ACCOUNT}/adcreatives`, {
    name: `Sakine · ${post.name || post.id}`,
    object_id: PAGE_ID, instagram_user_id: IG_USER_ID, source_instagram_media_id: post.id,
    call_to_action: J({ type: "INSTAGRAM_MESSAGE", value: { link: "https://www.instagram.com" } }),
  }, "POST");
  const ad = await graph(`${AD_ACCOUNT}/ads`, {
    name: post.name || `Пост ${post.id.slice(-4)}`, adset_id: adsetId, creative: J({ creative_id: cr.id }), status: "ACTIVE",
  }, "POST");
  return ad.id;
}

export const writer = {
  async setStatus(id, status) { await graph(id, { status }, "POST"); },
  // daily_budget is in cents for USD
  async setDailyBudget(adsetId, usd) { await graph(adsetId, { daily_budget: String(Math.max(100, Math.round(usd * 100))) }, "POST"); },
  createAd,
  // Meta-enforced cap: the campaign can never spend more than (spent so far + what is left this month)
  // audience change: the full targeting object as read from the ad set, with the new values
  async setTargeting(adsetId, targeting) { await graph(adsetId, { targeting: J(targeting) }, "POST"); },
  async setSpendCap(campaignId, usdTotal) { await graph(campaignId, { spend_cap: String(Math.max(10000, Math.ceil(usdTotal * 100))) }, "POST"); },
};

// Pause every campaign that is not the managed one (the old "Insta Trafik" etc.).
export async function pauseOldCampaigns(st) {
  const S = await getSettings(st);
  const j = await graph(`${AD_ACCOUNT}/campaigns`, { fields: "id,name,status", limit: 100 });
  const paused = [];
  for (const c of j.data || []) {
    if (c.id === S.campaignId || c.status !== "ACTIVE") continue;
    await graph(c.id, { status: "PAUSED" }, "POST");
    paused.push(c.name);
    await log(st, `Старая кампания «${c.name}» остановлена`);
  }
  return { ok: true, paused };
}

// Posts that may be used as ads (no copyrighted music etc.).
async function eligiblePosts() {
  const j = await graph(`${IG_USER_ID}/media`, { fields: "id,boost_eligibility_info", limit: 100 });
  const ok = new Set();
  for (const m of j.data || []) { const e = m.boost_eligibility_info; if (!e || e.eligible_to_boost !== false) ok.add(m.id); }
  return ok;
}

// One-time creation: campaign (paused), main ad set, test ad set, 4 ads from the most requested / strongest posts.
export async function setupCampaign(context, st) {
  const S = await getSettings(st);
  if (S.campaignId) return { ok: true, already: true, campaignId: S.campaignId };
  const CAMPAIGN_NAME = "Sakiné · Директ · Баку (авто)";
  const today = bakuToday();
  const ig = await graph(`${AD_ACCOUNT}/connected_instagram_accounts`, { fields: "id,username" });
  if (!(ig.data || []).some((a) => a.id === IG_USER_ID)) throw new Error("Instagram @sakine_couture is not connected to the ad account");
  const spent = await monthSpend();
  const left = Math.max(0, S.monthlyCap - spent);
  // reuse a campaign left from an interrupted setup instead of creating a duplicate
  const existing = ((await graph(`${AD_ACCOUNT}/campaigns`, { fields: "id,name,status", limit: 100 })).data || [])
    .find((c) => c.name === CAMPAIGN_NAME && c.status !== "DELETED");
  const camp = existing || await graph(`${AD_ACCOUNT}/campaigns`, {
    name: CAMPAIGN_NAME, objective: "OUTCOME_ENGAGEMENT", special_ad_categories: "[]",
    buying_type: "AUCTION", status: "PAUSED", is_adset_budget_sharing_enabled: "false",
    spend_cap: String(Math.max(10000, Math.ceil(left * 100))),
  }, "POST");
  // reuse an ad set from an interrupted setup too
  const oldSets = ((await graph(`${camp.id}/adsets`, { fields: "id,name", limit: 50 })).data || []);
  const daily = Math.max(3, plannedDaily(S.monthlyCap, spent, today));
  const mk = (name, usd) => graph(`${AD_ACCOUNT}/adsets`, {
    name, campaign_id: camp.id, status: "ACTIVE", optimization_goal: "CONVERSATIONS", billing_event: "IMPRESSIONS",
    destination_type: "INSTAGRAM_DIRECT", bid_strategy: "LOWEST_COST_WITHOUT_CAP", daily_budget: String(Math.round(usd * 100)),
    promoted_object: J({ page_id: PAGE_ID }), targeting: J(TARGETING),
  }, "POST");
  // one ad set: Meta needs > $2/day per ad set, so new posts are tested inside it (Meta shares the budget by results)
  const main = oldSets.find((a) => a.name === "Основная — женщины Баку") || await mk("Основная — женщины Баку", daily);
  // pick the 4 starting ads: most requested in DMs first, then organic strength
  const tags = (await st.get("tags", { type: "json" })) || {};
  const demand = demandMap((await st.get("dm/stats", { type: "json" })) || {}, tags);
  const okSet = await eligiblePosts();
  const posts = (await loadCandidates(today)).filter((p) => okSet.has(p.id));
  const orgMax = Math.max(1, ...posts.map(scorePost));
  const ranked = posts.sort((a, b) => (0.6 * (demand[b.id] || 0) + 0.4 * scorePost(b) / orgMax) - (0.6 * (demand[a.id] || 0) + 0.4 * scorePost(a) / orgMax));
  const activeAds = [], adPosts = {}, errors = [];
  for (const p of ranked) {
    if (activeAds.length >= 4) break;
    try { const id = await createAd(main.id, { id: p.id, name: `Пост ${p.ts.slice(0, 10)}` }); activeAds.push(id); adPosts[id] = p.id; }
    catch (e) {
      errors.push(String(e.message).slice(0, 160));
      if (isBlockedCreate(e)) break; // app not Live yet: the owner adds the starting ads by hand, the system adopts them
    }
  }
  await saveSettings(st, { campaignId: camp.id, adsetId: main.id, testAdsetId: main.id, activeAds, adPosts, startedAt: today, campaignSpentBase: 0,
    creationBlocked: errors.some((x) => /development mode|capability|must be in public/i.test(x)) });
  await log(st, `Создана новая кампания: ${activeAds.length} объявления, бюджет на сегодня $${daily.toFixed(2)} (кампания пока на паузе)`);
  return { ok: true, campaignId: camp.id, ads: activeAds.length, daily, errors };
}
export { saveSettings };
