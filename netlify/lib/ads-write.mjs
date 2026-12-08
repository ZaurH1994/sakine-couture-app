// Meta Marketing API write calls (pause/activate, budgets, campaign + ads).
import { graph } from "./meta.mjs";
import { AD_ACCOUNT, log, saveSettings, getSettings } from "./ads.mjs";

export const writer = {
  async setStatus(id, status) { await graph(id, { status }, "POST"); },
  // daily_budget is in the account currency's minor unit (cents for USD)
  async setDailyBudget(adsetId, usd) { await graph(adsetId, { daily_budget: String(Math.round(usd * 100)) }, "POST"); },
  async createAd() { throw new Error("ad creation not configured yet"); },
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

export async function setupCampaign() {
  throw new Error("campaign setup not configured yet");
}
export { saveSettings };
