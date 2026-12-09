// Two ad places ("slots") — the hard rule agreed with the owner: never more than 2 ads running.
//
// Automatic mode (nobody chose posts):
//   slot 1 = 🏆 the proven post (cheapest message so far, judged with enough evidence);
//   slot 2 = 🆕 a challenger: the untested post with the strongest signs, tried for 7 days (up to 14 if Meta spent too
//            little to judge). If it brings messages cheaper than the proven one, it becomes the proven one.
//   Cost per message is the number-one measure. Organic reactions and DM demand only break ties between untested posts.
//
// Owner mode (the wife picks 1–2 posts in Telegram, for 5 / 10 / 14 / any number of days):
//   starts the next day at 08:40 and replaces the auto ads (picking 1 replaces the challenger, the proven one stays);
//   one day before the end she is asked: «Продлить» / «Выбрать другие» / «Хорошо»;
//   new picks while hers are running: «Заменить завтра в 08:40» or «После окончания текущих»;
//   days when ads are stopped (pause button, holiday pause, monthly limit) are added to the end of her period.
//
// After Meta verification each slot has its own ad set with half the daily money, so Meta cannot starve one ad.
// Before verification no new ads can be made: both slots live in the one ad set, chosen among the ads that exist there.
import { graph } from "./meta.mjs";
import { botStore, bakuToday, addDays, human, send, tg, getPeople, loadLatest } from "./telegram.mjs";
import { loadCandidates, demandMap } from "./stories.mjs";
import { AD_ACCOUNT, conv, getSettings, saveSettings, log } from "./ads.mjs";
import { zernioOn } from "./zernio.mjs";
import { OLD_CAMPAIGNS, FROZEN_POSTS } from "./history.mjs";
// new ads can be created: after Meta verification (appLive) or through Zernio until then
const canCreate = (S) => !!S.appLive || zernioOn();

export const SLOTS = 2;
// The app's dress names are the one agreed name: a post linked to a dress (Telegram tagging or /api/tags) is called by it.
export async function dressNamer(context) {
  const st = botStore(context);
  const [tags, doc] = await Promise.all([st.get("tags", { type: "json" }).then((t) => t || {}), loadLatest(context).catch(() => null)]);
  const names = Object.fromEntries((((doc && doc.records) || {}).dresses || []).map((d) => [d.id, d.name]));
  return (post, fallback) => { const d = tags[post]; return (d && d !== "none" && names[d]) || fallback; };
}
const CHALLENGE_DAYS = 7, CHALLENGE_MAX = 14, TRIED_COOLDOWN = 60, PRIOR = 8, RUNNER_DAYS = 7;
const num = (x) => parseFloat(x) || 0;
// conversations per $, pulled towards the average until there is evidence; 1.0 = average, 1.2 = 20% cheaper messages
export const eff = (spend, c, avg) => ((c + PRIOR) / (spend + PRIOR * avg)) * avg;
const short = (s) => String(s || "").slice(0, 40);

// ---------- what each post has done as an ad (all campaigns, last 180 days) ----------
export async function postHistory(today) {
  const [ads, ins] = await Promise.all([
    graph(`${AD_ACCOUNT}/ads`, { fields: "id,name,status,effective_status,adset_id,campaign_id,creative{effective_instagram_media_id}", limit: 200 }),
    graph(`${AD_ACCOUNT}/insights`, { fields: "ad_id,spend,actions", level: "ad", limit: 500,
      time_range: JSON.stringify({ since: addDays(today, -180), until: addDays(today, -1) }) }),
  ]);
  const postOf = {}, adsByPost = {}, byPost = {};
  for (const a of ads.data || []) {
    const p = a.creative && a.creative.effective_instagram_media_id;
    if (!p) continue;
    if (OLD_CAMPAIGNS.has(a.campaign_id)) continue;            // their results are in FROZEN_POSTS (campaigns deleted)
    postOf[a.id] = p;
    (adsByPost[p] = adsByPost[p] || []).push({ id: a.id, name: a.name, status: a.status, eff: a.effective_status, adset: a.adset_id });
  }
  for (const [p, h] of Object.entries(FROZEN_POSTS)) byPost[p] = { spend: h.spend, conv: h.conv };
  for (const r of ins.data || []) {
    const p = postOf[r.ad_id]; if (!p) continue;
    const h = (byPost[p] = byPost[p] || { spend: 0, conv: 0 });
    h.spend += num(r.spend); h.conv += conv(r);
  }
  return { byPost, adsByPost };
}
async function perfSince(adId, since, until) {
  if (since > until) return { spend: 0, conv: 0, freq: 0 };
  const j = await graph(`${adId}/insights`, { fields: "spend,actions,frequency", time_range: JSON.stringify({ since, until }) });
  const r = (j.data && j.data[0]) || {};
  return { spend: num(r.spend), conv: conv(r), freq: num(r.frequency) };
}

// ---------- splitting the day's money between the 2 ad sets: by results, not 50/50 ----------
// Each ad's cost per message over its last 7 days (pulled to the average while there is little evidence, so a new ad
// starts near an even split). Cheaper messages → bigger share. Floors keep a fair test: a challenger in its 7-day trial
// gets at least 35%, the owner's chosen post at least 30%, any ad at least 25% (and never more than 75%).
export function splitShares(rows) {          // rows: [{ key, eff, floor }]
  if (rows.length < 2) return Object.fromEntries(rows.map((r) => [r.key, 1]));
  const w = rows.map((r) => Math.pow(Math.max(0.05, r.eff), 2));
  const tot = w.reduce((a, b) => a + b, 0);
  // two ads: the first one's share is kept between its own floor and (1 − the other's floor), and at most 75%
  const [f0, f1] = [rows[0].floor || 0.25, rows[1].floor || 0.25];
  const a0 = Math.min(Math.max(w[0] / tot, f0), 1 - f1, 0.75), a1 = 1 - a0;
  const sh = [a0, Math.min(a1, 0.75)];
  return Object.fromEntries(rows.map((r, i) => [r.key, Math.round(sh[i] * 1000) / 1000]));
}
// Equal split (50/50) for a short, clean comparison — chosen by judgement:
//   a new pair of ads (either started in the last 3 days), the owner's new choice, too little evidence on both
//   (fewer than 6 conversations together in 7 days), or a re-test window set when the main ad got clearly dearer.
export function equalWindow(S, today, rows) {
  if ((S.slots || []).some((s) => s.started && s.started > addDays(today, -3))) return "новая пара объявлений — 3 дня поровну";
  if (S.equalUntil && S.equalUntil >= today) return "перепроверка: главное объявление подорожало — поровну до " + S.equalUntil;
  if (rows.reduce((a, r) => a + (r.conv || 0), 0) < 6) return "пока мало переписок — поровну, чтобы честно сравнить";
  return null;
}
// Growth: not only where an ad stands, but where it is heading. Messages per $ in the last 3 days compared with the
// 4 days before (both pulled to the average while evidence is thin). 1.0 = steady, 1.3 = clearly improving.
export function growthOf(recent, before, avg) {
  if (recent.spend + before.spend < 2 * avg) return 1;                 // too little to tell
  return eff(recent.spend, recent.conv, avg) / Math.max(1e-9, eff(before.spend, before.conv, avg));
}
export async function growth(adId, today, avg) {
  const [r, b] = await Promise.all([perfSince(adId, addDays(today, -3), addDays(today, -1)), perfSince(adId, addDays(today, -7), addDays(today, -4))]).catch(() => [null, null]);
  return r && b ? growthOf(r, b, avg) : 1;
}
// level × direction: today's efficiency adjusted by its trend (capped, so a trend never outweighs a clear level gap)
export const outlook = (e, g) => e * Math.min(1.25, Math.max(0.8, Math.sqrt(g)));
export async function budgetShares(S, today, avg) {
  const bySet = {};
  for (const s of S.slots || []) (bySet[s.adset || S.adsetId] = bySet[s.adset || S.adsetId] || []).push(s);
  const rows = [];
  for (const [key, list] of Object.entries(bySet)) {
    let spend = 0, c = 0, floor = 0.25;
    for (const s of list) {
      const since = [addDays(today, -7), s.started || ""].sort().pop();
      const r = await perfSince(s.adId, since, addDays(today, -1)).catch(() => ({ spend: 0, conv: 0 }));
      spend += r.spend; c += r.conv;
      if (s.source === "owner") floor = Math.max(floor, 0.30);
      if (s.role === "challenger" && s.started > addDays(today, -7)) floor = Math.max(floor, 0.35);
    }
    const g = await growth(list[0].adId, today, avg).catch(() => 1);   // one ad per ad set
    rows.push({ key, eff: outlook(eff(spend, c, avg), g), growth: g, floor, spend, conv: c });
  }
  const eq = equalWindow(S, today, rows);
  if (eq && rows.length === 2) return { shares: Object.fromEntries(rows.map((r) => [r.key, 0.5])), rows, equal: eq };
  return { shares: splitShares(rows), rows, equal: null };
}

// ---------- choosing ----------
// candidates: [{ post, name, adId?, adset?, organic?, demand? }]
export function rankProven(cands, hist, avg) {
  return cands.filter((c) => hist[c.post] && hist[c.post].conv >= 3)
    .map((c) => ({ ...c, score: eff(hist[c.post].spend, hist[c.post].conv, avg) }))
    .sort((a, b) => b.score - a.score);
}
export function rankPotential(cands, hist, avg, S, today) {
  const tried = S.tried || {};
  const orgs = cands.map((c) => c.organic || 0).filter((x) => x > 0).sort((a, b) => a - b);
  const medOrg = orgs.length ? orgs[Math.floor(orgs.length / 2)] : 0;
  return cands.filter((c) => !(tried[c.post] && tried[c.post] > addDays(today, -TRIED_COOLDOWN)))
    .map((c) => {
      const h = hist[c.post] || { spend: 0, conv: 0 };
      let s = eff(h.spend, h.conv, avg);                                                      // evidence first
      if (medOrg && c.organic) s += Math.max(-0.1, Math.min(0.1, 0.1 * (c.organic / medOrg - 1)));  // reactions per person reached
      s += Math.min(0.1, 0.05 * (c.demand || 0));                                             // clients asked about it in DMs
      if (c.story) s += Math.max(-0.1, Math.min(0.15, 0.15 * (c.story - 1)));                // free test: messages it brought as a STORY
      if (h.spend < 2 * avg) s += 0.05;                                                       // barely tested: give it a chance
      return { ...c, score: s };
    })
    // ties (e.g. no data yet) are never decided by list order: DM demand, then story results, then reactions,
    // then the post advertised least so far
    .sort((a, b) => (b.score - a.score) || ((b.demand || 0) - (a.demand || 0)) || ((b.story || 0) - (a.story || 0))
      || ((b.organic || 0) - (a.organic || 0)) || (((hist[a.post] || {}).spend || 0) - ((hist[b.post] || {}).spend || 0)));
}

// ---------- applying ----------
async function adsetFor(i, S, creator, dry) {
  if (i === 0 || !canCreate(S)) return S.adsetId;
  if (!S.adset2Id && !dry) {                                   // after verification: a second ad set with the same audience
    const j = await graph(`${S.adsetId}/copies`, { deep_copy: "false", status_option: "PAUSED" }, "POST");
    S.adset2Id = j.copied_adset_id;
    await graph(S.adset2Id, { name: "Слот 2 — женщины Баку" }, "POST").catch(() => {});
  }
  return S.adset2Id || S.adsetId;
}
// Put a candidate live in slot i; returns the ad id. Reuses an existing ad of the same post in that ad set when possible.
async function activate(i, cand, S, creator, hist, dry) {
  const adset = await adsetFor(i, S, creator, dry);
  const existing = (hist.adsByPost[cand.post] || []).find((a) => a.adset === adset && a.status !== "DELETED" && a.status !== "ARCHIVED")
    || (cand.adId && cand.adset === adset ? { id: cand.adId } : null);
  if (existing) { if (!dry) await creator.setStatus(existing.id, "ACTIVE"); return { adId: existing.id, adset: existing.adset || adset }; }
  if (!canCreate(S)) throw new Error("до верификации Meta новые объявления создавать нельзя");
  if (dry) return { adId: "new", adset };
  return { adId: await creator.createAd(adset, { id: cand.post, name: cand.name }), adset };
}

// ---------- the daily slot manager (called from manage() at 08:40) ----------
export async function manageSlots(context, S, creator, { today, shouldRun, avg, dry = false }) {
  const st = botStore(context), changes = [], pausedNow = new Set();
  const hist = await postHistory(today);
  let slots = (S.slots || []).slice(0, SLOTS);

  // candidates: ads that exist in our ad sets (always) + the account's posts (after verification)
  const ours = new Set([S.adsetId, S.adset2Id].filter(Boolean));
  const cands = [];
  for (const [post, list] of Object.entries(hist.adsByPost)) {
    const a = list.find((x) => ours.has(x.adset) && x.status !== "DELETED" && x.status !== "ARCHIVED");
    if (a) cands.push({ post, name: a.name, adId: a.id, adset: a.adset });
  }
  // signals for EVERY candidate (also ads that already exist): reactions on the profile, DM demand for the dress.
  // New posts become candidates only when new ads can be created.
  try {
    const posts = await loadCandidates(today);
    const tags = (await st.get("tags", { type: "json" })) || {};
    const demand = demandMap((await st.get("dm/stats", { type: "json" })) || {}, tags);
    const dressOf = (post) => (tags[post] && tags[post] !== "none" ? tags[post] : null);
    const dem = (post) => Math.max(demand[post] || 0, dressOf(post) ? demand[dressOf(post)] || 0 : 0);
    for (const p of posts) {
      const organic = p.ins && p.ins.reach ? ((p.ins.saved || 0) + (p.ins.shares || 0)) / p.ins.reach : 0;
      const c = cands.find((x) => x.post === p.id);
      if (c) Object.assign(c, { organic, demand: dem(p.id), ts: p.ts });
      else if (canCreate(S)) cands.push({ post: p.id, name: `Пост ${human(p.ts.slice(0, 10))}`, organic, demand: dem(p.id), permalink: p.permalink, ts: p.ts });
    }
    for (const c of cands) if (c.demand == null) c.demand = dem(c.post);       // hand-made ads: DM demand of their dress
  } catch {}
  // free pre-test: every post also runs as a story; messages per story (vs the average story) feed the choice of trials
  try {
    const { msgRate } = await import("./story-outcomes.mjs");
    const ML = (await st.get("stories/msg-learn", { type: "json" })) || {};
    const avgStory = ML.all && ML.all.n ? ML.all.msgs / ML.all.n : 0;
    if (avgStory > 0) for (const c of cands) if ((ML.media || {})[c.post]) c.story = msgRate(ML, "media", c.post) / avgStory;
  } catch {}
  // one agreed name: the app's dress name wherever the post is linked to a dress
  const named = await dressNamer(context).catch(() => (p, f) => f);
  for (const c of cands) c.name = named(c.post, c.name);
  for (const s of slots) s.name = named(s.post, s.name);
  const nameOf = (post) => (cands.find((c) => c.post === post) || {}).name || "пост";

  // 0) drop slots whose ad was deleted by hand, or that Meta rejected (that post is not retried for 60 days)
  slots = slots.filter((s) => (hist.adsByPost[s.post] || []).some((a) => a.id === s.adId && a.status !== "DELETED" && a.status !== "ARCHIVED"));
  for (const s of slots.filter((x) => (hist.adsByPost[x.post] || []).some((a) => a.id === x.adId && a.eff === "DISAPPROVED"))) {
    S.tried = { ...(S.tried || {}), [s.post]: today };
    if (s.source === "owner") {
      // her choice is never replaced silently: she is asked to pick another; until then the system's best post fills in
      changes.push(`⛔ Meta отклонила выбранный вами пост «${short(s.name)}». Пока вы не выберете другой (📣 Реклама → ➕ Продвигать пост), место занимает лучший пост системы`);
    } else changes.push(`⛔ Meta отклонила объявление «${short(s.name)}» — место займёт следующий пост`);
    slots = slots.filter((x) => x !== s);
  }

  // 1) days without ads are added to the owner's period
  if (!shouldRun && S.extendedOn !== today) {
    for (const s of slots) if (s.source === "owner") s.until = addDays(s.until, 1);
    S.extendedOn = today;
  }

  // 2) owner periods that end today; the next chosen posts (queued) start in their place
  for (const s of slots.filter((x) => x.source === "owner" && x.until <= today)) {
    if (!dry) await creator.setStatus(s.adId, "PAUSED");
    pausedNow.add(s.adId);
    changes.push(`Срок рекламы «${short(s.name)}» закончился`);
    slots = slots.filter((x) => x !== s);
  }
  if (!S.pending && (S.queue || []).length && !slots.some((x) => x.source === "owner")) {
    const q = S.queue.shift();
    S.pending = { ...q, startOn: today };
  }

  // 3) the owner's chosen posts start
  if (S.pending && S.pending.startOn <= today) {
    const plan = S.pending; S.pending = null;
    const owners = slots.filter((x) => x.source === "owner");
    const freeNo = () => [0, 1].find((n) => !slots.some((x) => x.slot === n));
    let targets;
    if (plan.posts.length >= 2) targets = [0, 1];
    else {
      const pick = (plan.replaceAdId && slots.find((x) => x.adId === plan.replaceAdId))
        || (plan.mode === "now" && owners[0])                                      // "replace": her current post makes room
        || slots.find((x) => x.source === "auto" && (x.role === "challenger" || x.role === "runnerup"))   // the main auto ad stays
        || slots.find((x) => x.source === "auto");
      targets = [pick ? pick.slot : freeNo() ?? 1];
    }
    for (let k = 0; k < plan.posts.length; k++) {
      const sn = targets[k], p = plan.posts[k], old = slots.find((x) => x.slot === sn);
      try {
        const r = await activate(sn, { post: p.id, name: p.name }, S, creator, hist, dry);
        if (old && old.adId !== r.adId) { if (!dry) await creator.setStatus(old.adId, "PAUSED"); pausedNow.add(old.adId); }
        slots = slots.filter((x) => x !== old);
        slots.push({ slot: sn, adId: r.adId, adset: r.adset, post: p.id, name: p.name, source: "owner", role: "owner", started: today, until: addDays(today, plan.days) });
        changes.push(`👩 В рекламе выбранный пост «${short(p.name)}» до ${human(addDays(today, plan.days))} 08:40`);
      } catch (e) {
        changes.push(`⚠️ Пост «${short(p.name)}» не удалось запустить: ${String(e.message).slice(0, 100)}`);
        if (!dry) for (const person of await getPeople(st)) { try { await send(person.chat_id, `⚠️ Meta не приняла пост «${short(p.name)}» в рекламу: ${String(e.message).slice(0, 150)}\nЕго место займёт лучший пост, выбранный системой. Можно выбрать другой: 📣 Реклама → ➕ Продвигать пост.`); } catch {} }
      }
    }
  }

  // 4) automatic places
  const ownerN = slots.filter((x) => x.source === "owner").length;
  const autoNeed = SLOTS - ownerN;
  let auto = slots.filter((x) => x.source === "auto");
  const inUse = () => new Set(slots.map((x) => x.post));
  const pause = async (s, why) => { if (!dry) await creator.setStatus(s.adId, "PAUSED"); pausedNow.add(s.adId); slots = slots.filter((x) => x !== s); changes.push(why); };
  const yesterday = addDays(today, -1);

  if (shouldRun) {
    // 4a) challenger finished its trial?
    const ch = auto.find((x) => x.role === "challenger"), champ = auto.find((x) => x.role === "champion");
    // The trial is compared with the main ad EVERY day from its 2nd day. The moment it is better (5+ conversations and
    // its score — price and trend together — 5%+ above the main ad's over the same days) it becomes the main ad at once.
    // Otherwise it is judged when there is enough evidence (day 3: 8+ conversations or the cost of ~8 · day 7: spent
    // 4 × average cost · day 14: always).
    if (ch && ch.started <= addDays(today, -1)) {
      const z = await perfSince(ch.adId, ch.started, yesterday).catch(() => null);
      if (z && z.conv === 0 && z.spend >= Math.max(3, 3 * avg)) {
        S.tried = { ...(S.tried || {}), [ch.post]: today };
        await pause(ch, `🛑 Проба «${short(ch.name)}» остановлена досрочно: $${z.spend.toFixed(2)} без единой переписки`);
      }
    }
    if (ch && slots.includes(ch) && ch.started <= addDays(today, -1)) {
      const a = await perfSince(ch.adId, ch.started, yesterday);
      const b = champ ? await perfSince(champ.adId, ch.started, yesterday) : { spend: 0, conv: 0 };
      const [gA, gB] = await Promise.all([growth(ch.adId, today, avg), champ ? growth(champ.adId, today, avg) : 1]);
      const eA = outlook(eff(a.spend, a.conv, avg), gA), eB = champ ? outlook(eff(b.spend, b.conv, avg), gB) : 0;
      const cpc = (x) => (x.conv ? "$" + (x.spend / x.conv).toFixed(2) : "нет переписок");
      const earlyWin = a.conv >= 5 && eA > eB * 1.05;
      const enough = earlyWin || (ch.started <= addDays(today, -3) && (a.conv >= 8 || a.spend >= Math.max(6, 8 * avg)))
        || (ch.started <= addDays(today, -CHALLENGE_DAYS) && a.spend >= 4 * avg) || ch.started <= addDays(today, -CHALLENGE_MAX);
      if (enough) {
        const wins = earlyWin || (a.conv >= 2 && eA > eB * 1.05);
        const rising = !wins && gA >= 1.2 && gA > gB * 1.1 && ch.started > addDays(today, -CHALLENGE_MAX);
        if (rising) changes.push(`📈 «${short(ch.name)}» пока ${cpc(a)} за переписку, но быстро улучшается (+${Math.round((gA - 1) * 100)}% за 3 дня) — продлеваю пробу`);
        else S.tried = { ...(S.tried || {}), [ch.post]: today };
        if (rising) { /* the trial continues; judged again tomorrow */ }
        else if (wins) {
          // the old main ad is proven second-best: it keeps the 2nd place as "runner-up" for up to 7 days instead of
          // being replaced by an unknown post; after that a new trial takes the 2nd place (discovery must continue)
          if (champ) { champ.role = "runnerup"; champ.started = today; champ.until = addDays(today, RUNNER_DAYS);
            changes.push(`🏆 «${short(ch.name)}» (${cpc(a)}) лучше, чем «${short(champ.name)}» (${cpc(b)}) — сразу становится главным; «${short(champ.name)}» остаётся вторым до ${human(champ.until)}`); }
          ch.role = "champion"; ch.started = today;
        } else await pause(ch, `🆕 Проба «${short(ch.name)}» окончена: ${cpc(a)} за переписку — не лучше главного, остановлен`);
      }
    }
    // 4a') the runner-up (the former main ad in the 2nd place): back to main if it is better again; it leaves the 2nd
    // place for a new trial when its 7 days end or it falls clearly behind (30%+ dearer than the main ad)
    const ru = slots.find((x) => x.source === "auto" && x.role === "runnerup"), mainNow = slots.find((x) => x.source === "auto" && x.role === "champion");
    if (ru && mainNow) {
      const since = [ru.started, mainNow.started].sort().pop();
      const a = await perfSince(ru.adId, since, yesterday).catch(() => ({ spend: 0, conv: 0 }));
      const b = await perfSince(mainNow.adId, since, yesterday).catch(() => ({ spend: 0, conv: 0 }));
      const [gA, gB] = await Promise.all([growth(ru.adId, today, avg), growth(mainNow.adId, today, avg)]);
      const eA = outlook(eff(a.spend, a.conv, avg), gA), eB = outlook(eff(b.spend, b.conv, avg), gB);
      if (a.conv >= 5 && eA > eB * 1.05) {
        ru.role = "champion"; mainNow.role = "runnerup"; mainNow.until = ru.until; ru.until = null; ru.started = today;
        changes.push(`🏆 «${short(ru.name)}» снова лучше — снова главный`);
      } else if (ru.until <= today || (a.conv + b.conv >= 6 && eA < eB / 1.3)) {
        // only give up a proven second-best for a post expected to do at least as well: the best candidate's score
        // (its own ad history, story results, DM demand, reactions) must reach 90% of the runner-up's; otherwise the
        // runner-up keeps the place (at most 14 days in total)
        const best = rankPotential(cands.filter((c) => !inUse().has(c.post)), hist.byPost, avg, S, today)[0];
        const ruScore = eff(a.spend, a.conv, avg);
        const keep = best && best.score < 0.9 * ruScore && !(eA < eB / 1.3) && ru.started > addDays(today, -14);
        if (keep) { changes.push(`🥈 «${short(ru.name)}» остаётся вторым: лучший кандидат (${short(best.name)}) пока слабее`); ru.until = addDays(today, 1); }
        else {
        S.tried = { ...(S.tried || {}), [ru.post]: today };
        await pause(ru, `↪️ «${short(ru.name)}» уступает место второго новой пробе (${ru.until <= today ? "его срок закончился" : "заметно дороже главного"})`);
        }
      }
    }
    // 4a+) the main ad's last 7 days clearly dearer (+30%) than its record → compare both ads 50/50 for 3 days
    const cm = slots.find((x) => x.source === "auto" && x.role === "champion");
    if (cm && cm.started <= addDays(today, -7) && !(S.equalUntil && S.equalUntil >= addDays(today, -7))) {
      const w = await perfSince(cm.adId, addDays(today, -7), yesterday).catch(() => null), h = hist.byPost[cm.post];
      if (w && w.conv >= 3 && h && h.conv >= 10 && w.spend / w.conv > 1.3 * (h.spend / h.conv)) {
        S.equalUntil = addDays(today, 3);
        changes.push(`⚖️ «${short(cm.name)}» подорожал ($${(w.spend / w.conv).toFixed(2)} против $${(h.spend / h.conv).toFixed(2)}) — 3 дня делю бюджет поровну, чтобы честно сравнить`);
      }
    }
    // 4b) the proven ad got tired (people saw it too often and messages got dear)?
    const c2 = slots.find((x) => x.source === "auto" && x.role === "champion");
    if (c2 && c2.started <= addDays(today, -7)) {
      const w = await perfSince(c2.adId, addDays(today, -7), yesterday);
      if (w.freq > 3.5 && w.spend >= 10 && (!w.conv || w.spend / w.conv > 1.5 * avg)) {
        S.tried = { ...(S.tried || {}), [c2.post]: today };
        await pause(c2, `😴 «${short(c2.name)}» примелькался (частота ${w.freq.toFixed(1)}) и стал дорогим — заменяю`);
      }
    }
    // 4c) keep the right number of auto places, then fill them: proven first, then a challenger
    auto = slots.filter((x) => x.source === "auto");
    while (auto.length > autoNeed) { const s = auto.find((x) => x.role === "challenger") || auto.find((x) => x.role === "runnerup") || auto[auto.length - 1]; await pause(s, `Место «${short(s.name)}» занято выбранным постом`); auto = slots.filter((x) => x.source === "auto"); }
    const free = () => cands.filter((c) => !inUse().has(c.post));
    // the main place is empty (main ad tired or stopped): a trial ad already doing well (5+ conversations, at or below
    // the average cost) is promoted instead of bringing back an older post
    if (!auto.some((x) => x.role === "champion")) {
      const t = auto.find((x) => x.role === "runnerup") || auto.find((x) => x.role === "challenger");
      if (t) {
        const r = await perfSince(t.adId, t.started, yesterday).catch(() => ({ spend: 0, conv: 0 }));
        if (r.conv >= 5 && r.spend / r.conv <= avg) {
          t.role = "champion"; t.started = today;
          changes.push(`🏆 «${short(t.name)}» (проба: $${(r.spend / r.conv).toFixed(2)} за переписку) становится главным`);
        }
      }
      auto = slots.filter((x) => x.source === "auto");
    }
    if (auto.length < autoNeed && !auto.some((x) => x.role === "champion")) {
      const best = rankProven(free(), hist.byPost, avg)[0] || rankPotential(free(), hist.byPost, avg, S, today)[0];
      if (best) await fill(best, "champion");
      auto = slots.filter((x) => x.source === "auto");
    }
    if (auto.length < autoNeed) {
      // all tried recently (small choice before verification)? then the one tried longest ago gets another turn
      const next = rankPotential(free(), hist.byPost, avg, S, today)[0]
        || free().sort((x, y) => String((S.tried || {})[x.post] || "").localeCompare(String((S.tried || {})[y.post] || "")))[0];
      if (next) await fill(next, "challenger");
    }
  }
  async function fill(cand, role) {
    const i = [0, 1].find((k) => !slots.some((x) => x.slot === k)) ?? 1;
    try {
      const { adId, adset } = await activate(i, cand, S, creator, hist, dry);
      slots.push({ slot: i, adId, adset, post: cand.post, name: cand.name, source: "auto", role, started: today });
      const h = hist.byPost[cand.post];
      changes.push(role === "champion"
        ? `🏆 Главное объявление: «${short(cand.name)}»${h && h.conv ? ` — $${(h.spend / h.conv).toFixed(2)} за переписку раньше` : ""}`
        : `🆕 Проба на ${CHALLENGE_DAYS} дней: «${short(cand.name)}»`);
    } catch (e) {
      S.tried = { ...(S.tried || {}), [cand.post]: today };
      changes.push(`⚠️ «${short(cand.name)}» не запущен: ${String(e.message).slice(0, 80)}`);
    }
  }

  // 4d) two ads sharing one ad set (made before Zernio) → the second ad moves to its own ad set, same post
  if (canCreate(S) && slots.length === 2 && (slots[0].adset || S.adsetId) === (slots[1].adset || S.adsetId)) {
    const mv = slots.find((x) => x.role === "challenger") || slots.find((x) => x.source === "owner") || slots[1];
    const stay = slots.find((x) => x !== mv);
    try {
      stay.slot = 0;
      // only the SAME post is ever used (never another post of the dress, which could show other dresses);
      // a hand-made ad built on an ad-only copy of a photo cannot be moved — it then finishes in the shared budget
      if ((S.noMove || {})[mv.adId]) throw Object.assign(new Error("skip"), { quiet: true });
      let r;
      try { r = await activate(1, { post: mv.post, name: mv.name }, S, creator, hist, dry); }
      catch (e) {
        if (/organic|instagram_story_id|не подтвердила/i.test(String(e.message))) {
          S.noMove = { ...(S.noMove || {}), [mv.adId]: today };
          throw Object.assign(new Error(`«${short(mv.name)}» сделано вручную из копии фото, которой нет в профиле — Meta не даёт её переносить; проба заканчивается в общем бюджете, все следующие объявления — сразу в отдельном`), { info: true });
        }
        throw e;
      }
      if (r.adset !== (stay.adset || S.adsetId)) {
        if (!dry && r.adId !== mv.adId) await creator.setStatus(mv.adId, "PAUSED");
        pausedNow.add(mv.adId);
        Object.assign(mv, { adId: r.adId, adset: r.adset, slot: 1 });
        changes.push(`💰 «${short(mv.name)}» переведено в отдельный бюджет — теперь деньги между двумя объявлениями делятся по результатам`);
      }
    } catch (e) {
      if (e.info) changes.push("ℹ️ " + e.message);
      else if (!e.quiet) changes.push(`⚠️ «${short(mv.name)}» не переведено в отдельный бюджет: ${String(e.message).slice(0, 120)}`);
    }
  }

  // 5) hard limit: every other ad in our ad sets is switched off
  const keep = new Set(slots.map((x) => x.adId));
  for (const list of Object.values(hist.adsByPost)) for (const a of list) {
    if (ours.has(a.adset) && a.status === "ACTIVE" && !keep.has(a.id) && !pausedNow.has(a.id)) {
      if (!dry) await creator.setStatus(a.id, "PAUSED");
      changes.push(`Остановлено «${short(a.name)}» — в рекламе одновременно только 2 поста`);
    }
  }

  // 6) the day before an owner period ends: ask what next
  const ending = slots.filter((x) => x.source === "owner" && x.until === addDays(today, 1));
  if (ending.length && S.remindedFor !== ending[0].until && !dry) {
    const names = ending.map((x) => `«${short(x.name)}»`).join(" и ");
    const res = [];
    for (const s of ending) { const r = await perfSince(s.adId, s.started, yesterday).catch(() => null); if (r) res.push(`${short(s.name)}: ${r.conv} переп.${r.conv ? `, $${(r.spend / r.conv).toFixed(2)} за переписку` : ""}`); }
    const kb = { inline_keyboard: [[{ text: "🔁 Продлить", callback_data: "oe:ext" }, { text: "🔄 Выбрать другие", callback_data: "oe:oth" }], [{ text: "👌 Хорошо", callback_data: "oe:ok" }]] };
    for (const p of await getPeople(st)) { try { await send(p.chat_id, `⏰ Реклама ${names} закончится завтра, ${human(ending[0].until)} в 08:40.${res.length ? "\n\nРезультат:\n" + res.map((x) => "• " + x).join("\n") : ""}\n\nЧто дальше?`, { reply_markup: kb }); } catch {} }
    S.remindedFor = ending[0].until;
  }

  S.slots = slots;
  S.activeAds = slots.map((x) => x.adId);
  S.adPosts = Object.fromEntries(slots.map((x) => [x.adId, x.post]));
  S.adsetsInUse = [...new Set(slots.map((x) => x.adset || S.adsetId))];
  if (!S.adsetsInUse.length) S.adsetsInUse = [S.adsetId];
  return changes;
}

// ======================= Telegram: the owner chooses posts =======================
const PK = (chat) => `pick/${chat}`;
const ownerSlots = (S) => (S.slots || []).filter((x) => x.source === "owner");
const ownerEnd = (S) => ownerSlots(S).map((x) => x.until).sort().pop();

export async function startPick(context, chatId, kind = "new") {
  const st = botStore(context), S = await getSettings(st), today = bakuToday();
  if (!canCreate(S)) return "⏳ Выбор постов для рекламы заработает после верификации Meta.\nСейчас система сама держит в рекламе 2 лучших поста.";
  const posts = (await loadCandidates(today)).slice(0, 8);
  const named = await dressNamer(context).catch(() => (p, f) => f);
  await st.setJSON(PK(chatId), { kind, posts: [], offered: posts.map((p) => ({ id: p.id, name: named(p.id, `${p.kind === "VIDEO" ? "Рилс" : "Пост"} ${human(p.ts.slice(0, 10))}`) })) });
  for (const p of posts) {
    const kb = { inline_keyboard: [[{ text: "☑️ Выбрать", callback_data: `pk:${p.id}` }]] };
    const cap = `${p.kind === "VIDEO" ? "🎬 Рилс" : "📷 Пост"} от ${human(p.ts.slice(0, 10))}${named(p.id, "") ? ` · «${named(p.id, "")}»` : ""}`;
    try { await tg("sendPhoto", { chat_id: chatId, photo: p.thumb || p.url, caption: cap, reply_markup: kb }); }
    catch { await send(chatId, `${cap}\n${p.permalink}`, { reply_markup: kb }); }
  }
  await send(chatId, "Выберите 1 или 2 поста (не больше двух), затем нажмите «Далее».", { reply_markup: { inline_keyboard: [[{ text: "Далее ➡️", callback_data: "pk:next" }]] } });
  return "👆 Посты выше";
}

const DUR_KB = { inline_keyboard: [[{ text: "5 дней", callback_data: "du:5" }, { text: "10 дней", callback_data: "du:10" }, { text: "2 недели", callback_data: "du:14" }], [{ text: "✏️ Своё число дней", callback_data: "du:c" }]] };

async function askDuration(st, chatId, P) {
  await send(chatId, P.kind === "extend" ? "На сколько дней продлить?" : "На сколько дней запустить рекламу?", { reply_markup: DUR_KB });
}

// after the number of days is known: say when it starts, then (if her posts are running) ask replace-or-after, then confirm
async function afterDays(context, chatId, P) {
  const st = botStore(context), S = await getSettings(st), today = bakuToday(), tomorrow = addDays(today, 1);
  if (P.kind === "extend") {
    const end = ownerEnd(S);
    if (!end) return "Сейчас нет выбранных вами постов в рекламе.";
    P.newEnd = addDays(end, P.days);
    await st.setJSON(PK(chatId), P);
    await send(chatId, `🔁 Продлить до ${human(P.newEnd)} 08:40 (+${P.days} дн.)?`, { reply_markup: { inline_keyboard: [[{ text: "✅ Подтвердить", callback_data: "pc:yes" }, { text: "Отмена", callback_data: "pc:no" }]] } });
    return "";
  }
  const running = ownerSlots(S);
  if (running.length && !P.mode) {
    await st.setJSON(PK(chatId), P);
    const end = ownerEnd(S);
    await send(chatId, `Сейчас в рекламе ваши посты до ${human(end)} 08:40. Как поступить с новыми?`, { reply_markup: { inline_keyboard: [
      [{ text: "Заменить завтра в 08:40", callback_data: "pm:now" }], [{ text: `После окончания текущих (${human(end)})`, callback_data: "pm:after" }]] } });
    return "";
  }
  if (P.mode === "now" && P.posts.length === 1 && running.length === 2 && !P.replaceAdId) {
    await st.setJSON(PK(chatId), P);
    await send(chatId, "Какой из текущих постов заменить?", { reply_markup: { inline_keyboard: running.map((s) => [{ text: short(s.name), callback_data: `pr:${s.adId}` }]) } });
    return "";
  }
  P.startOn = P.mode === "after" ? ownerEnd(S) : tomorrow;
  P.until = addDays(P.startOn, P.days);
  await st.setJSON(PK(chatId), P);
  const names = P.posts.map((p) => `«${p.name}»`).join(" и ");
  await send(chatId, `📅 ${names}: реклама начнётся ${P.startOn === tomorrow ? "завтра" : human(P.startOn)} в 08:40 и продлится ${P.days} дн. — до ${human(P.until)} 08:40.`,
    { reply_markup: { inline_keyboard: [[{ text: "✅ Подтвердить", callback_data: "pc:yes" }, { text: "Отмена", callback_data: "pc:no" }]] } });
  return "";
}

export async function ownerDays(context, chatId, n) {
  const st = botStore(context), P = await st.get(PK(chatId), { type: "json" });
  if (!P) return "Начните заново: 📣 Реклама → ➕ Продвигать пост.";
  if (!(n >= 1 && n <= 60)) return "Число дней — от 1 до 60.";
  P.days = n;
  return (await afterDays(context, chatId, P)) || "👆";
}

// all inline buttons of this flow: pk: du: pm: pr: pc: oe:
export async function ownerCallback(context, chatId, msgId, data) {
  const st = botStore(context), P = await st.get(PK(chatId), { type: "json" });
  const [k, v] = [data.slice(0, 2), data.slice(3)];
  if (k === "oe") {
    try { await tg("editMessageReplyMarkup", { chat_id: chatId, message_id: msgId, reply_markup: { inline_keyboard: [] } }); } catch {}
    const S = await getSettings(st);
    if (v === "ok") { await send(chatId, `👌 Хорошо. ${human(ownerEnd(S) || bakuToday())} в 08:40 система сама выберет 2 лучших поста.`); return "Хорошо"; }
    if (v === "ext") { await st.setJSON(PK(chatId), { kind: "extend", posts: [] }); await askDuration(st, chatId, { kind: "extend" }); return "Продлить"; }
    if (v === "oth") { await startPick(context, chatId); return "Выберите посты"; }
    return "";
  }
  if (!P) return "Начните заново: 📣 Реклама → ➕ Продвигать пост";
  if (k === "pk") {
    if (v === "next") {
      if (!P.posts.length) return "Сначала выберите пост";
      await askDuration(st, chatId, P); return "";
    }
    const i = P.posts.findIndex((p) => p.id === v);
    if (i >= 0) P.posts.splice(i, 1);
    else {
      if (P.posts.length >= 2) return "Можно выбрать максимум 2 поста";
      P.posts.push((P.offered || []).find((p) => p.id === v) || { id: v, name: "Пост" });
    }
    await st.setJSON(PK(chatId), P);
    try { await tg("editMessageReplyMarkup", { chat_id: chatId, message_id: msgId, reply_markup: { inline_keyboard: [[{ text: i >= 0 ? "☑️ Выбрать" : "✅ Выбрано", callback_data: `pk:${v}` }]] } }); } catch {}
    return i >= 0 ? "Снято" : `Выбрано ${P.posts.length} из 2`;
  }
  if (k === "du") {
    if (v === "c") { await st.setJSON(`await/${chatId}`, { kind: "days" }); await send(chatId, "Напишите число дней (от 1 до 60):"); return ""; }
    P.days = Number(v);
    await afterDays(context, chatId, P); return "";
  }
  if (k === "pm") { P.mode = v === "after" ? "after" : "now"; await afterDays(context, chatId, P); return ""; }
  if (k === "pr") { P.replaceAdId = v; await afterDays(context, chatId, P); return ""; }
  if (k === "pc") {
    try { await tg("editMessageReplyMarkup", { chat_id: chatId, message_id: msgId, reply_markup: { inline_keyboard: [] } }); } catch {}
    await st.delete(PK(chatId));
    if (v !== "yes") { await send(chatId, "Отменено."); return "Отменено"; }
    const S = await getSettings(st);
    if (P.kind === "extend") {
      const slots = (S.slots || []).map((x) => (x.source === "owner" ? { ...x, until: P.newEnd } : x));
      await saveSettings(st, { slots, remindedFor: null });
      await log(st, `Владелица продлила рекламу до ${P.newEnd}`);
      await send(chatId, `✅ Продлено до ${human(P.newEnd)} 08:40.`); return "Готово";
    }
    const plan = { posts: P.posts, days: P.days, startOn: P.startOn, mode: P.mode || null, replaceAdId: P.replaceAdId || null, by: String(chatId) };
    if (P.mode === "after") await saveSettings(st, { queue: [...(S.queue || []), plan] });
    else await saveSettings(st, { pending: plan });
    await log(st, `Владелица выбрала для рекламы: ${P.posts.map((p) => p.name).join(", ")} на ${P.days} дн. с ${P.startOn}`);
    await send(chatId, `✅ Готово. Старт ${P.startOn === addDays(bakuToday(), 1) ? "завтра" : human(P.startOn)} в 08:40, до ${human(P.until)} 08:40.\nЗа день до окончания я напомню.`);
    return "Готово";
  }
  return "";
}

// ---------- text for reports ----------
export function slotsText(S) {
  const s = S.slots || [];
  if (!s.length) return "Сейчас в рекламе: —";
  const row = (x) => x.source === "owner" ? `👩 «${short(x.name)}» — ваш выбор до ${human(x.until)} 08:40`
    : x.role === "champion" ? `🏆 «${short(x.name)}» — главный (самые дешёвые переписки)`
    : x.role === "runnerup" ? `🥈 «${short(x.name)}» — второй по результатам, до ${human(x.until)}` : `🆕 «${short(x.name)}» — проба с ${human(x.started)}`;
  const L = ["Сейчас в рекламе (максимум 2):", ...s.map((x) => "• " + row(x))];
  if (S.pending) L.push(`⏭ С ${human(S.pending.startOn)} 08:40: ${S.pending.posts.map((p) => "«" + p.name + "»").join(" и ")}`);
  for (const q of S.queue || []) L.push(`⏭ В очереди: ${q.posts.map((p) => "«" + p.name + "»").join(" и ")} на ${q.days} дн.`);
  return L.join("\n");
}
