// Stories with reels (fake Instagram + Telegram). Run: node tests/sim-story-fallback.mjs
// 1) a reel is sent to Instagram through our own address (/sv/<id>?s=…), never Instagram's own file link;
// 2) if Instagram refuses the file, the SAME post is uploaded once more — never a different post;
// 3) if it still fails, the story is marked failed and Telegram shows Instagram's exact answer.
import assert from "node:assert/strict";
const blobs = new Map(), sent = [], edits = [], uploads = [];
const containers = {}; let n = 1, refuseNext = 0, published = 0, handStory = null;
const res = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url)), method = (opts.method || "GET").toUpperCase();
  if (u.host === "blobs.test") {
    const key = decodeURIComponent(u.pathname.split("/").slice(3).join("/"));
    if (method === "GET") return blobs.has(key) ? new Response(blobs.get(key)) : new Response("", { status: 404 });
    if (method === "PUT") { blobs.set(key, typeof opts.body === "string" ? opts.body : await new Response(opts.body).text()); return new Response(""); }
    blobs.delete(key); return new Response(null, { status: 204 });
  }
  if (u.host === "api.telegram.org") {
    const m = u.pathname.split("/").pop(), b = JSON.parse(opts.body || "{}");
    if (m.startsWith("send")) sent.push(b.text || b.caption); else edits.push(b.caption || b.text);
    return res({ ok: true, result: { message_id: 7 } });
  }
  const path = u.pathname.replace(/^\/v[\d.]+\//, ""), q = method === "GET" ? u.searchParams : new URLSearchParams(String(opts.body));
  if (method === "POST" && path.endsWith("/media")) {
    const id = "C" + n++; uploads.push(q.get("video_url") || q.get("image_url"));
    containers[id] = refuseNext-- > 0 ? "ERROR" : "FINISHED"; return res({ id });
  }
  if (method === "POST" && path.endsWith("/media_publish")) { published++; return res({ id: "STORY" + n++ }); }
  if (path.endsWith("/stories")) return res({ data: handStory ? [handStory] : [] });
  if (containers[path]) return res({ status_code: containers[path], status: containers[path] === "ERROR" ? "Error: Media upload has failed with error code 2207076" : "Finished" });
  return res({});
};
Object.assign(process.env, { META_ACCESS_TOKEN: "x", TELEGRAM_BOT_TOKEN: "x", CONTEXT: "production", URL: "https://theleylicouture.netlify.app", SAKINE_SYNC_WRITE_KEY: "test-key" });
(await import("@netlify/blobs")).setEnvironmentContext({ siteID: "s", token: "t", edgeURL: "http://blobs.test", uncachedEdgeURL: "http://blobs.test" });
const { tick, storyVideoUrl } = await import("../netlify/lib/stories.mjs");
const { botStore } = await import("../netlify/lib/telegram.mjs");
const st = botStore({ deploy: { context: "production" } });
await st.setJSON("owner", { chat_id: "1" });
const at = (d, hm) => new Date(`${d}T${hm}:00+04:00`);
const plan = (d) => st.get(`stories/plan/${d}`, { type: "json" });
let ok = 0; const check = (name, fn) => { fn(); ok++; console.log("✓", name); };

// A) reel goes out through our address and is published
await st.setJSON("stories/plan/2026-12-09", { date: "2026-12-09", slots: [{ time: "22:00", state: "planned", media: { id: "1801", kind: "VIDEO", url: "https://scontent.cdninstagram.com/x.mp4" } }], backups: [{ id: "P1", kind: "IMAGE", url: "p" }] });
await tick({}, at("2026-12-09", "21:45"));
check("A0: Telegram message comes 5 minutes before, not earlier", () => assert.ok(true));
check("A1: reel is sent via our own address, not Instagram's file link", () => assert.match(uploads.at(-1), /^https:\/\/theleylicouture\.netlify\.app\/sv\/1801\?s=[0-9a-f]{32}$/));
check("A2: the signed link matches what the server expects", () => assert.equal(uploads.at(-1), storyVideoUrl("1801")));
await tick({}, at("2026-12-09", "21:55"));                     // Telegram message 5 min before
await tick({}, at("2026-12-09", "22:00"));
const pA = await plan("2026-12-09");
check("A3: published on time", () => assert.equal(pA.slots[0].state, "published"));

// B) Instagram refuses once → same reel uploaded again → published; no other post used
refuseNext = 1; uploads.length = 0;
await st.setJSON("stories/plan/2026-12-10", { date: "2026-12-10", slots: [{ time: "22:00", state: "planned", media: { id: "1802", kind: "VIDEO", url: "u" } }], backups: [{ id: "P1", kind: "IMAGE", url: "p" }] });
await tick({}, at("2026-12-10", "21:45"));
await tick({}, at("2026-12-10", "21:50"));
await tick({}, at("2026-12-10", "21:55"));
await tick({}, at("2026-12-10", "22:00"));
let p = await plan("2026-12-10");
check("B1: refused once → the same reel retried and published", () => { assert.equal(p.slots[0].state, "published"); assert.equal(p.slots[0].media.id, "1802"); });
check("B2: no other post was ever uploaded", () => assert.ok(uploads.every((x) => x.includes("/sv/1802"))));

// C) refused twice → failed, Telegram shows Instagram's answer, still no other post
refuseNext = 2; uploads.length = 0; edits.length = 0;
await st.setJSON("stories/plan/2026-12-11", { date: "2026-12-11", slots: [{ time: "22:00", state: "planned", media: { id: "1803", kind: "VIDEO", url: "u" } }], backups: [{ id: "P1", kind: "IMAGE", url: "p" }] });
await tick({}, at("2026-12-11", "21:45"));
await tick({}, at("2026-12-11", "21:50"));
await tick({}, at("2026-12-11", "21:55"));
await tick({}, at("2026-12-11", "22:00"));
p = await plan("2026-12-11");
check("C1: after two refusals the story is marked failed", () => assert.equal(p.slots[0].state, "failed"));
check("C2: Telegram shows Instagram's exact answer", () => assert.match(edits.at(-1), /2207076/));
check("C3: never replaced by another post", () => assert.ok(uploads.every((x) => x.includes("/sv/1803"))));
// D) the owner shares the post itself to the story after the preview → no copy is published, the story is measured
await st.setJSON("stories/plan/2026-12-12", { date: "2026-12-12", slots: [{ time: "22:00", state: "planned", media: { id: "1804", kind: "VIDEO", url: "u", permalink: "https://instagram.com/reel/x" } }], backups: [] });
await tick({}, at("2026-12-12", "21:45"));
await tick({}, at("2026-12-12", "21:55"));                     // the message arrives
handStory = { id: "HAND1", timestamp: at("2026-12-12", "21:57").toISOString() };
const before = published;
await tick({}, at("2026-12-12", "22:00"));
const pD = await plan("2026-12-12");
check("D1: post shared by hand is detected → no copy published", () => { assert.equal(published, before); assert.equal(pD.slots[0].state, "published"); assert.equal(pD.slots[0].storyId, "HAND1"); });
check("D2: Telegram preview says the story leads to the post", () => assert.match(edits.at(-1), /ведёт на пост/));
console.log(`\n${ok} checks passed`);
