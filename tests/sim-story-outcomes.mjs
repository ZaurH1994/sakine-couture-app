// Story results engine with fake Instagram + Telegram + DM data. Run: node tests/sim-story-outcomes.mjs
import assert from "node:assert/strict";
const blobs = new Map();
const res = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
const INS = {   // story insights by story id
  S1: { reach: 40, replies: 0, shares: 0, total_interactions: 1, nav: { TAP_EXIT: 20, TAP_FORWARD: 15 } },   // weak photo
  S2: { reach: 300, replies: 3, shares: 2, total_interactions: 9, nav: { TAP_EXIT: 20, TAP_FORWARD: 100 } }, // hot video
};
let insightCalls = 0;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url)), method = (opts.method || "GET").toUpperCase();
  if (u.host === "blobs.test") {
    const key = decodeURIComponent(u.pathname.split("/").slice(3).join("/"));
    if (method === "GET") return blobs.has(key) ? new Response(blobs.get(key)) : new Response("", { status: 404 });
    if (method === "PUT") { blobs.set(key, typeof opts.body === "string" ? opts.body : await new Response(opts.body).text()); return new Response(""); }
    blobs.delete(key); return new Response(null, { status: 204 });
  }
  if (u.host === "api.telegram.org") return res({ ok: true, result: { message_id: 1 } });
  const path = u.pathname.replace(/^\/v[\d.]+\//, "");
  const m = /^(S\d)\/insights$/.exec(path);
  if (m) {
    insightCalls++;
    const x = INS[m[1]], metric = u.searchParams.get("metric");
    if (metric === "navigation") return res({ data: [{ name: "navigation", total_value: { breakdowns: [{ results: Object.entries(x.nav).map(([k, v]) => ({ dimension_values: [k], value: v })) }] } }] });
    return res({ data: metric.split(",").filter((k) => k in x).map((k) => ({ name: k, values: [{ value: x[k] }] })) });
  }
  return res({});
};
Object.assign(process.env, { META_ACCESS_TOKEN: "x", TELEGRAM_BOT_TOKEN: "x", CONTEXT: "production" });
(await import("@netlify/blobs")).setEnvironmentContext({ siteID: "s", token: "t", edgeURL: "http://blobs.test", uncachedEdgeURL: "http://blobs.test" });
const { tick, learnFromStories, rankCandidates } = await import("../netlify/lib/stories.mjs");
const { storyMessages, baseline } = await import("../netlify/lib/story-outcomes.mjs");
const { botStore } = await import("../netlify/lib/telegram.mjs");
const st = botStore({ deploy: { context: "production" } });
await st.setJSON("owner", { chat_id: "1" });
let ok = 0; const check = (n, f) => { f(); ok++; console.log("✓", n); };
const at = (d, hm) => new Date(`${d}T${hm}:00+04:00`);
const D = "2026-12-12";

// history: photos have brought fewer messages than videos so far
await st.setJSON("stories/msg-learn", { all: { n: 20, msgs: 20, reach: 4000 }, kind: { IMAGE: { n: 10, msgs: 4, reach: 2000 }, VIDEO: { n: 10, msgs: 16, reach: 2000 } } });
await st.setJSON(`stories/plan/${D}`, { date: D, slots: [
  { time: "11:00", state: "published", storyId: "S1", publishedAt: at(D, "11:00").toISOString(), media: { id: "P1", kind: "IMAGE", dress: "dA" } },
  { time: "14:00", state: "published", storyId: "S2", publishedAt: at(D, "14:00").toISOString(), media: { id: "V1", kind: "VIDEO", dress: "dB" } },
  { time: "18:00", state: "planned", media: { id: "P2", kind: "IMAGE" } },
  { time: "22:00", state: "planned", media: { id: "V2", kind: "VIDEO" } },
], backups: [{ id: "V3", kind: "VIDEO", url: "v3" }, { id: "P9", kind: "IMAGE", url: "p9" }] });

await tick({}, at(D, "15:05"));
let p = await st.get(`stories/plan/${D}`, { type: "json" });
check("A1: +1 h numbers collected for both stories", () => assert.ok(p.slots[0].m1 && p.slots[1].m1));
check("A2: weak photo story → the later PHOTO slot switches to a video", () => assert.equal(p.slots[2].media.id, "V3"));
check("A3: later video slot untouched", () => assert.equal(p.slots[3].media.id, "V2"));
const hot = await st.get("stories/hot", { type: "json" });
check("A5: hot dress saved for tomorrow", () => assert.equal(hot.dB, D));
check("A6: changes written down with reasons", () => assert.ok(p.changes.some((c) => /вместо фото будет видео/.test(c)) && p.changes.some((c) => /приоритет/.test(c))));
const calls = insightCalls; await tick({}, at(D, "15:10"));
check("A7: no repeated Instagram calls on the next tick (only when due)", () => assert.equal(insightCalls, calls));

// DM data: 8 weeks of a normal Saturday 14:00–17:00 = 1 new conversation; this Saturday 4 + 3 story replies
const t0 = Math.round(at(D, "14:00").getTime() / 60000), starts = [];
for (let w = 1; w <= 8; w++) starts.push(t0 - w * 7 * 1440 + 30);
starts.push(t0 + 10, t0 + 50, t0 + 90, t0 + 170);
starts.sort((a, b) => a - b);
check("B1: normal level for that weekday-hour = 1", () => assert.equal(baseline(starts, t0), 1));
const r = storyMessages({ publishedAt: at(D, "14:00").toISOString(), storyId: "S2", m1: { replies: 3 } }, starts, { S2: 3 });
check("B2: story messages = 3 replies + (4 new − 1 normal) = 6", () => assert.equal(r.msgs, 6));

// next morning: learning by messages + review text
await st.setJSON("dm/stats", { starts, storyReplies: { S2: 3 } });
const realNow = Date; const fixed = at("2026-12-13", "09:00").getTime();
globalThis.Date = class extends realNow { constructor(...a) { a.length ? super(...a) : super(fixed); } static now() { return fixed; } };
await learnFromStories({});
globalThis.Date = realNow;
const ML = await st.get("stories/msg-learn", { type: "json" });
const rv = await st.get("stories/review", { type: "json" });
check("C1: learning now counts messages (video total grows)", () => assert.ok(ML.kind.VIDEO.msgs > 16));
check("C2: 09:00 review shows each story with replies and new conversations vs normal", () => assert.match(rv.text, /14:00 видео.*ответы 3, новых переписок за 3 ч 4 \(обычно 1\)/));
check("C3: review lists what the system changed and why", () => assert.match(rv.text, /Что система изменила/));
console.log("\n" + rv.text.replace(/<[^>]+>/g, ""));

// ranking: by messages once 10+ stories measured; hot dress first
const ranked = rankCandidates([{ id: "X", kind: "IMAGE", ins: { reach: 900 } }, { id: "Y", kind: "VIDEO", ins: { reach: 100 } }],
  { tags: { Y: "dB" }, msgLearn: ML, hot: { dB: D } });
check("D1: the hot dress with strong messages outranks a post with more views", () => assert.equal(ranked[0].id, "Y"));
console.log(`\n${ok} checks passed`);
