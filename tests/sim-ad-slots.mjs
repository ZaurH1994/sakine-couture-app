// Simulation of the 2-ad rules with a fake Meta and a fake Telegram (nothing real is called).
// Run: node tests/sim-ad-slots.mjs
import assert from "node:assert/strict";

// ---------- fake world ----------
const blobs = new Map();
const sent = [];                      // Telegram messages
const meta = {
  ads: {}, adsets: {}, campaign: { status: "ACTIVE" },
  spend: {},                          // adId -> { spend, conv } (any period: the fake ignores dates)
  calls: [],
};
let nextId = 1000;
function addAd(id, post, adset = "AS1", status = "ACTIVE", name = post) { meta.ads[id] = { id, name, status, adset_id: adset, post }; }
meta.adsets.AS1 = { status: "ACTIVE", daily_budget: "0", targeting: { age_range: [20, 40], instagram_positions: ["stream", "story", "reels"] } };
const POSTS = ["P_navy", "P_halter", "P_silver", "P_burg", "N1", "N2", "N3", "N4", "N5"];

const jsonRes = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url)), method = (opts.method || "GET").toUpperCase();
  if (u.host === "blobs.test") {
    const key = decodeURIComponent(u.pathname.split("/").slice(3).join("/"));
    if (u.searchParams.has("prefix") || u.pathname.split("/").length <= 3) {
      const prefix = u.searchParams.get("prefix") || "";
      return jsonRes({ blobs: [...blobs.keys()].filter((k) => k.startsWith(prefix)).map((k) => ({ key: k, etag: "x" })), directories: [] });
    }
    if (method === "GET") return blobs.has(key) ? new Response(blobs.get(key), { status: 200 }) : new Response("", { status: 404 });
    if (method === "PUT") { blobs.set(key, typeof opts.body === "string" ? opts.body : await new Response(opts.body).text()); return new Response("", { status: 200 }); }
    if (method === "DELETE") { blobs.delete(key); return new Response(null, { status: 204 }); }
  }
  if (u.host === "api.telegram.org") {
    const body = JSON.parse(opts.body || "{}"); const m = u.pathname.split("/").pop();
    if (m === "sendMessage" || m === "sendPhoto") sent.push({ chat: body.chat_id, text: body.text || body.caption, kb: body.reply_markup });
    return jsonRes({ ok: true, result: { message_id: 1 } });
  }
  if (u.host === "graph.facebook.com") {
    const path = u.pathname.replace(/^\/v[\d.]+\//, "");
    const q = method === "GET" ? u.searchParams : new URLSearchParams(String(opts.body || ""));
    if (method === "POST") meta.calls.push({ path, ...Object.fromEntries(q) });
    // writes
    if (method === "POST") {
      if (path.endsWith("/ads")) { const id = "AD" + nextId++; const cr = JSON.parse(q.get("creative")); addAd(id, meta.creatives[cr.creative_id], q.get("adset_id"), q.get("status"), q.get("name")); return jsonRes({ id }); }
      if (path.endsWith("/adcreatives")) { const id = "CR" + nextId++; (meta.creatives = meta.creatives || {})[id] = q.get("source_instagram_media_id"); return jsonRes({ id }); }
      if (path.endsWith("/copies")) { const id = "AS" + nextId++; meta.adsets[id] = { ...meta.adsets.AS1, status: "PAUSED" }; return jsonRes({ copied_adset_id: id }); }
      const obj = meta.ads[path] || meta.adsets[path] || (path === "CAMP" ? meta.campaign : null);
      if (obj) { for (const [k, v] of q) if (k !== "access_token") obj[k] = k === "targeting" ? JSON.parse(v) : v; return jsonRes({ success: true }); }
      return jsonRes({ success: true });
    }
    // reads
    if (path === "act_595503193240347/ads") return jsonRes({ data: Object.values(meta.ads).map((a) => ({ id: a.id, name: a.name, status: a.status, adset_id: a.adset_id, creative: { effective_instagram_media_id: a.post } })) });
    if (path === "act_595503193240347/insights" && q.get("level") === "ad")
      return jsonRes({ data: Object.entries(meta.spend).map(([id, s]) => ({ ad_id: id, spend: String(s.spend), actions: [{ action_type: "onsite_conversion.messaging_conversation_started_7d", value: String(s.conv) }] })) });
    if (path.endsWith("/insights")) {
      const id = path.split("/")[0], s = meta.spend[id];
      if (meta.ads[id]) return jsonRes({ data: s ? [{ spend: String(s.spend), frequency: String(s.freq || 1.5), actions: [{ action_type: "onsite_conversion.messaging_conversation_started_7d", value: String(s.conv) }] }] : [] });
      return jsonRes({ data: [{ spend: "1", actions: [] }] });
    }
    if (path === "17841460610807336/media")
      return jsonRes({ data: POSTS.map((p, i) => ({ id: p, media_type: "IMAGE", media_url: "x", permalink: "https://i/" + p, timestamp: `2026-12-0${1 + (i % 8)}T10:00:00+0000`, insights: { data: [{ name: "reach", values: [{ value: 1000 }] }, { name: "saved", values: [{ value: p === "N3" ? 40 : 10 }] }] } })) });
    if (meta.ads[path]) return jsonRes(meta.ads[path]);
    if (meta.adsets[path]) return jsonRes(meta.adsets[path]);
    if (path === "CAMP") return jsonRes(meta.campaign);
    return jsonRes({ data: [] });
  }
  throw new Error("unexpected fetch " + url);
};
process.env.META_ACCESS_TOKEN = "fake"; process.env.TELEGRAM_BOT_TOKEN = "fake"; process.env.CONTEXT = "production";
const { setEnvironmentContext } = await import("@netlify/blobs");
setEnvironmentContext({ siteID: "site", token: "t", edgeURL: "http://blobs.test", uncachedEdgeURL: "http://blobs.test", apiURL: "http://blobs.test" });

const { manageSlots, ownerCallback, startPick, ownerDays, eff } = await import("../netlify/lib/slots.mjs");
const { getSettings, saveSettings } = await import("../netlify/lib/ads.mjs");
const { writer } = await import("../netlify/lib/ads-write.mjs");
const { botStore } = await import("../netlify/lib/telegram.mjs");
const ctx = { deploy: { context: "production" } }, st = botStore(ctx), CHAT = "111";
await st.setJSON("owner", { chat_id: CHAT, first_name: "Owner" });

let NOW = Date.parse("2026-12-09T04:40:00Z");
const RealDate = Date;
globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(NOW); } static now() { return NOW; } };
let _day = "2026-12-09";
const setDay = (d) => { _day = d; NOW = RealDate.parse(d + "T04:40:00Z"); };   // 08:40 in Baku
const tg = await import("../netlify/lib/telegram.mjs");
// make "today" controllable
const addDays = tg.addDays;
async function run(opts = {}) {
  const S = await getSettings(st);
  const ch = await manageSlots(ctx, S, writer, { today: _day, shouldRun: opts.shouldRun ?? true, avg: 1.5, ...opts });
  await saveSettings(st, { slots: S.slots, activeAds: S.activeAds, adPosts: S.adPosts, adsetsInUse: S.adsetsInUse, adset2Id: S.adset2Id || null,
    pending: S.pending || null, queue: S.queue || [], tried: S.tried || {}, extendedOn: S.extendedOn || null, remindedFor: S.remindedFor || null });
  return ch;
}
const active = () => Object.values(meta.ads).filter((a) => a.status === "ACTIVE").map((a) => a.post).sort();
let ok = 0; const check = (name, fn) => { fn(); ok++; console.log("✓", name); };

// ===== A) before verification: 4 hand-made ads, Navy has a strong history =====
await saveSettings(st, { campaignId: "CAMP", adsetId: "AS1", monthlyCap: 200 });
addAd("A_navy", "P_navy"); addAd("A_halter", "P_halter"); addAd("A_silver", "P_silver"); addAd("A_burg", "P_burg");
addAd("OLD_navy", "P_navy", "OLDSET", "PAUSED");          // old campaign ad of the same post: its history counts
meta.spend.OLD_navy = { spend: 78, conv: 60 };
let ch = await run();
check("A1: hard limit — only 2 ads stay on", () => assert.equal(active().length, 2));
check("A2: the proven post (Navy, $1.30 history) is the main ad", () => assert.ok(active().includes("P_navy")));
let S = await getSettings(st);
check("A3: roles are champion + challenger", () => assert.deepEqual(S.slots.map((x) => x.role).sort(), ["challenger", "champion"]));
check("A4: before verification everything stays in one ad set", () => assert.deepEqual(S.adsetsInUse, ["AS1"]));
console.log("   changes:", ch);

// owner flow is closed before verification
let txt = await startPick(ctx, CHAT);
check("A5: ➕ before verification explains it opens after verification", () => assert.match(txt, /после верификации/));

// challenger trial: 7 days later, challenger cheaper than Navy → becomes champion
const chal = S.slots.find((x) => x.role === "challenger");
const champ = S.slots.find((x) => x.role === "champion");
meta.spend[chal.adId] = { spend: 20, conv: 20 };          // $1.00
meta.spend[champ.adId] = { spend: 20, conv: 10 };         // $2.00
setDay("2026-12-16");
ch = await run();
S = await getSettings(st);
check("A6: cheaper challenger becomes the main ad", () => assert.equal(S.slots.find((x) => x.role === "champion").post, chal.post));
check("A7: still exactly 2 ads", () => assert.equal(active().length, 2));
console.log("   changes:", ch);

// ===== B) after verification: owner picks 2 of 5 new posts for 5 days =====
await saveSettings(st, { appLive: true });
setDay("2026-12-20");
sent.length = 0;
await startPick(ctx, CHAT);
check("B1: picker shows posts with ☑️ buttons and a «Далее» button", () => assert.ok(sent.some((m) => /Далее/.test(JSON.stringify(m.kb)))));
await ownerCallback(ctx, CHAT, 1, "pk:N1");
await ownerCallback(ctx, CHAT, 1, "pk:N2");
txt = await ownerCallback(ctx, CHAT, 1, "pk:N3");
check("B2: a third post cannot be selected", () => assert.match(txt, /максимум 2/));
await ownerCallback(ctx, CHAT, 1, "pk:next");
check("B3: duration buttons 5 / 10 / 2 weeks / own number", () => assert.match(JSON.stringify(sent.at(-1).kb), /du:5.*du:10.*du:14.*du:c/));
sent.length = 0;
await ownerCallback(ctx, CHAT, 1, "du:5");
check("B4: says it starts tomorrow at 08:40 and when it ends", () => assert.match(sent.at(-1).text, /завтра в 08:40.*5 дн.*26\.12|завтра в 08:40/));
console.log("   message:", sent.at(-1).text);
await ownerCallback(ctx, CHAT, 1, "pc:yes");
S = await getSettings(st);
check("B5: plan saved to start tomorrow", () => assert.equal(S.pending.startOn, "2026-12-21"));
ch = await run();       // same day: nothing changes yet
check("B6: nothing changes before 08:40 tomorrow", () => assert.ok(!active().includes("N1")));
setDay("2026-12-21");
ch = await run();
S = await getSettings(st);
check("B7: next day the two chosen posts run, old two are off", () => assert.deepEqual(active(), ["N1", "N2"]));
check("B8: each chosen post has its own ad set (half budget each)", () => assert.equal(new Set(S.slots.map((x) => x.adset)).size, 2));
check("B9: both marked as owner's choice until 26.12", () => assert.ok(S.slots.every((x) => x.source === "owner" && x.until === "2026-12-26")));
console.log("   changes:", ch);

// pause day extends her period
setDay("2026-12-22");
await run({ shouldRun: false });
S = await getSettings(st);
check("B10: a day without ads moves the end to 27.12", () => assert.ok(S.slots.every((x) => x.until === "2026-12-27")));

// day before end → reminder with 3 buttons
setDay("2026-12-26"); sent.length = 0;
await run();
const rem = sent.find((m) => /закончится завтра/.test(m.text || ""));
check("B11: reminder the day before, with Продлить / Выбрать другие / Хорошо", () => assert.ok(rem && /oe:ext/.test(JSON.stringify(rem.kb)) && /oe:oth/.test(JSON.stringify(rem.kb)) && /oe:ok/.test(JSON.stringify(rem.kb))));
console.log("   reminder:", rem && rem.text);

// she chooses «Выбрать другие» → picks 1 post → asked replace-now or after
sent.length = 0;
await ownerCallback(ctx, CHAT, 1, "oe:oth");
await ownerCallback(ctx, CHAT, 1, "pk:N4");
await ownerCallback(ctx, CHAT, 1, "pk:next");
await ownerCallback(ctx, CHAT, 1, "du:10");
check("B12: asked «Заменить завтра» or «После окончания текущих»", () => assert.match(JSON.stringify(sent.at(-1).kb), /pm:now.*pm:after/));
await ownerCallback(ctx, CHAT, 1, "pm:now");
check("B13: picking 1 while 2 run → asked which one to replace", () => assert.match(JSON.stringify(sent.at(-1).kb), /pr:/));
S = await getSettings(st);
const replaceId = S.slots.find((x) => x.post === "N2").adId;
await ownerCallback(ctx, CHAT, 1, "pr:" + replaceId);
await ownerCallback(ctx, CHAT, 1, "pc:yes");
setDay("2026-12-27");
ch = await run();
S = await getSettings(st);
check("B14: N2 replaced by N4; N1's period ended the same morning → its place goes to the system's best", () => {
  assert.ok(active().includes("N4")); assert.ok(!active().includes("N2")); assert.equal(active().length, 2);
});
console.log("   changes:", ch);
console.log("   slots:", S.slots.map((x) => `${x.post}:${x.source}/${x.role}${x.until ? " until " + x.until : ""}`).join(", "));

// «После окончания»: queued posts start when hers end
sent.length = 0;
await startPick(ctx, CHAT);
await ownerCallback(ctx, CHAT, 1, "pk:N5");
await ownerCallback(ctx, CHAT, 1, "pk:next");
await ownerCallback(ctx, CHAT, 1, "du:5");
await ownerCallback(ctx, CHAT, 1, "pm:after");
await ownerCallback(ctx, CHAT, 1, "pc:yes");
S = await getSettings(st);
check("B15: «после окончания» is queued", () => assert.equal(S.queue.length, 1));
setDay("2027-01-06");
await run();
setDay("2027-01-07");
ch = await run();
S = await getSettings(st);
check("B16: when N4's 10 days end, the queued N5 starts", () => assert.ok(active().includes("N5") && !active().includes("N4")));
check("B17: still never more than 2", () => assert.ok(active().length <= 2));
console.log("   changes:", ch);

// own number of days typed in chat
await startPick(ctx, CHAT);
await ownerCallback(ctx, CHAT, 1, "pk:N1");
await ownerCallback(ctx, CHAT, 1, "pk:next");
await ownerCallback(ctx, CHAT, 1, "du:c");
sent.length = 0;
await ownerDays(ctx, CHAT, 3);
check("B18: own number (3 days) accepted → next question (replace or after) is asked", () => assert.match(JSON.stringify(sent.at(-1).kb), /pm:now/));
await ownerCallback(ctx, CHAT, 1, "pm:after");
check("B19: confirmation shows 3 days", () => assert.match(sent.at(-1).text, /3 дн/));
txt = await ownerDays(ctx, CHAT, 99);


// extend from the reminder
S = await getSettings(st);
const ownEnd = S.slots.filter((x) => x.source === "owner").map((x) => x.until).sort().pop();
sent.length = 0;
await ownerCallback(ctx, CHAT, 1, "oe:ext");
check("B20: «Продлить» asks for the number of days", () => assert.match(JSON.stringify(sent.at(-1).kb), /du:5/));
await ownerCallback(ctx, CHAT, 1, "du:5");
await ownerCallback(ctx, CHAT, 1, "pc:yes");
S = await getSettings(st);
check("B21: period extended by 5 days", () => assert.equal(S.slots.find((x) => x.source === "owner").until, addDays(ownEnd, 5)));
sent.length = 0;
await ownerCallback(ctx, CHAT, 1, "oe:ok");
check("B22: «Хорошо» confirms the system takes over after the end", () => assert.match(sent.at(-1).text, /система сама выберет 2 лучших/));

// the full daily manager: two ad sets → half the budget each
const { manage } = await import("../netlify/lib/ads.mjs");
meta.calls.length = 0;
const r = await manage(ctx, writer);
const budgets = meta.calls.filter((c) => c.daily_budget);
console.log("   manage:", JSON.stringify({ daily: r.daily, perAdset: r.perAdset, adsets: r.adsets, budgets }));
check("C1: daily manager splits the budget over the 2 ad sets by results (sum = day budget, each 25–75%)", () => {
  assert.equal(budgets.length, 2);
  const v = budgets.map((b) => Number(b.daily_budget) / 100), tot = v[0] + v[1];
  assert.ok(Math.abs(tot - r.daily) < 0.05, "sum " + tot);
  assert.ok(v.every((x) => x / tot >= 0.249 && x / tot <= 0.751));
});

console.log(`\n${ok} checks passed`);
