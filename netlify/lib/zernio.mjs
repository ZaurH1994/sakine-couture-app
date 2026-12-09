// Zernio — used ONLY to create new ads from existing Instagram posts/reels, until Meta verifies the business.
// Why: Meta refuses ad creation from our own app while it is in development mode ("Ads creative post was created by
// an app that is in development mode"). Zernio uses its own approved Meta app. Everything else (pause/start, budgets,
// the 2-ad rule, the brake, the audience check, reports) stays direct with Meta.
// Cost: 1 connected account (Meta Ads) = free tier; first 500 active ads free. Key: Netlify env ZERNIO_API_KEY.
// Tested 9 Dec 2026: an Instagram Direct ("Send message") ad from an existing reel, created paused in our ad set.
import { env } from "./common.mjs";
import { AD_ACCOUNT } from "./ads.mjs";

const API = "https://zernio.com/api/v1";
let accountIdCache = null;

export const zernioOn = () => !!env("ZERNIO_API_KEY");

async function z(path, { method = "GET", body } = {}) {
  const r = await fetch(API + path, {
    method,
    headers: { authorization: `Bearer ${env("ZERNIO_API_KEY")}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const hint = (j.details && j.details.hint) || j.error || `HTTP ${r.status}`;
    const e = new Error(`Zernio: ${hint}`.slice(0, 300)); e.code = j.code; throw e;
  }
  return j;
}

// the connected Meta Ads account inside Zernio
async function metaAdsAccount() {
  if (accountIdCache) return accountIdCache;
  const j = await z("/accounts");
  const a = (j.accounts || j.data || []).find((x) => x.platform === "metaads" && x.enabled !== false);
  if (!a) throw new Error("Zernio: Meta Ads is not connected");
  return (accountIdCache = a._id || a.id);
}

// Create an Instagram Direct ("Send message") ad from an existing post or reel inside OUR ad set.
// Created paused; the ad manager switches it on itself, so the 2-ad rule and budgets stay in one place.
export async function zernioCreateAd(adsetId, post) {
  const body = {
    accountId: await metaAdsAccount(), adAccountId: AD_ACCOUNT, destination: "instagram_direct",
    adSetId: adsetId, existingPostId: post.id, name: post.name || `Пост ${String(post.id).slice(-4)}`,
  };
  // 1) Meta checks the whole ad first and creates nothing ("validate only"); a post Meta would refuse never goes live
  const v = await z("/ads/messaging", { method: "POST", body: { ...body, validateOnly: true } });
  if (!v.validateOnly || (v.results || []).some((r) => r.status !== "validated" && r.status !== "skipped")) throw new Error("Zernio: Meta не подтвердила объявление при проверке");
  // 2) only then the real ad, paused; the manager switches it on
  const j = await z("/ads/messaging", { method: "POST", body: { ...body, status: "PAUSED" } });
  const ad = j.ad || (j.ads && j.ads[0]);
  if (!ad || !ad.platformAdId) throw new Error("Zernio: no ad id returned");
  return ad.platformAdId;
}
