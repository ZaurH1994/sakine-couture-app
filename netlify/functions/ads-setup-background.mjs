// Background version of the one-time ad setup (Netlify allows background functions up to 15 minutes;
// creating creatives and ads takes longer than a normal request may last).
// Call: POST /.netlify/functions/ads-setup-background with the write key. Result -> Blobs "ads/setup-result" + Telegram.
import { checkKey } from "../lib/common.mjs";
import { botStore, send, getPeople } from "../lib/telegram.mjs";
import { setupCampaign } from "../lib/ads-write.mjs";
import { manage } from "../lib/ads.mjs";
import { writer } from "../lib/ads-write.mjs";

export default async (req, context) => {
  if (checkKey(req, "write")) return;
  const st = botStore(context);
  let result;
  try {
    result = await setupCampaign(context, st);
    if (result.ok && result.ads > 0) result.firstRun = await manage(context, writer);
  } catch (e) { result = { ok: false, error: String(e.message).slice(0, 400) }; }
  await st.setJSON("ads/setup-result", { at: new Date().toISOString(), ...result });
  const text = result.ok && !result.ads
    ? "📣 Кампания готова. Пока Meta-приложение не опубликовано, первые объявления добавляются вручную в Ads Manager — система подхватит их и дальше управляет сама."
    : result.ok && result.ads
    ? `📣 Реклама создана: ${result.ads} объявления. Meta проверяет их (обычно несколько часов), после этого они начнут показываться. Отчёт: 📣 Реклама → 📈 Отчёт.`
    : `⚠️ Реклама не создана: ${result.error || (result.errors || []).join("; ") || "нет объявлений"}`;
  for (const p of await getPeople(st)) { try { await send(p.chat_id, text); } catch {} }
};
