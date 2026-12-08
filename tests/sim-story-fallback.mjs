// Story publishing when Instagram refuses a file: a photo backup replaces it. Fake Instagram + Telegram.
// Run: node tests/sim-story-fallback.mjs
import assert from "node:assert/strict";
const blobs = new Map(), sent = [], edits = [];
const containers = {}; let n = 1;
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
    if (m.startsWith("send")) sent.push(b); else edits.push(b.caption || b.text);
    return res({ ok: true, result: { message_id: 7 } });
  }
  const path = u.pathname.replace(/^\/v[\d.]+\//, ""), q = method === "GET" ? u.searchParams : new URLSearchParams(String(opts.body));
  if (method === "POST" && path.endsWith("/media")) { const id = "C" + n++; containers[id] = q.get("video_url") ? "ERROR" : "FINISHED"; return res({ id }); }
  if (method === "POST" && path.endsWith("/media_publish")) return res({ id: "STORY" + n++ });
  if (containers[path]) return res({ status_code: containers[path], status: containers[path] === "ERROR" ? "Error: video codec not supported" : "Finished" });
  return res({});
};
process.env.META_ACCESS_TOKEN = "x"; process.env.TELEGRAM_BOT_TOKEN = "x"; process.env.CONTEXT = "production";
(await import("@netlify/blobs")).setEnvironmentContext({ siteID: "s", token: "t", edgeURL: "http://blobs.test", uncachedEdgeURL: "http://blobs.test" });
const { tick } = await import("../netlify/lib/stories.mjs");
const { botStore } = await import("../netlify/lib/telegram.mjs");
const st = botStore({ deploy: { context: "production" } });
await st.setJSON("owner", { chat_id: "1" });
await st.setJSON("stories/plan/2026-12-08", { date: "2026-12-08", slots: [{ time: "22:00", state: "planned", media: { id: "V1", kind: "VIDEO", url: "v" } }],
  backups: [{ id: "V2", kind: "VIDEO", url: "v2" }, { id: "P1", kind: "IMAGE", url: "p" }] });
const at = (hm) => new Date(`2026-12-08T${hm}:00+04:00`);
await tick({}, at("21:45"));                     // preview sent, video container made
await tick({}, at("21:50"));                     // Instagram: ERROR → photo backup prepared
let plan = await st.get("stories/plan/2026-12-08", { type: "json" });
assert.equal(plan.slots[0].media.id, "P1"); assert.equal(plan.slots[0].state, "notified");
assert.match(edits.at(-1), /публикую замену/);
await tick({}, at("22:00"));                     // replacement published on time
plan = await st.get("stories/plan/2026-12-08", { type: "json" });
assert.equal(plan.slots[0].state, "published");
assert.match(edits.at(-1), /Опубликовано в 22:00 \(замена\)/);
assert.deepEqual(await st.get("stories/bad", { type: "json" }), ["V1"]);
console.log("✓ refused video → photo backup published on time; refused file never reused. Errors kept:", plan.slots[0].errors);
