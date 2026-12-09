// Ad creation through Zernio (fake Zernio + fake Meta). Run: node tests/unit-zernio.mjs
import assert from "node:assert/strict";
const calls = [];
const res = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url)); calls.push({ host: u.host, path: u.pathname, method: opts.method || "GET", body: opts.body, auth: opts.headers && opts.headers.authorization });
  if (u.host === "zernio.com" && u.pathname === "/api/v1/accounts") return res({ accounts: [{ _id: "ZACC", platform: "metaads", enabled: true }] });
  if (u.host === "zernio.com" && u.pathname === "/api/v1/ads/messaging") return JSON.parse(opts.body).validateOnly
    ? res({ validateOnly: true, results: [{ node: "creative", status: "validated" }, { node: "ad", status: "validated" }] })
    : res({ adType: "multi", ads: [{ platformAdId: "AD123", configuredStatus: "PAUSED" }] }, 201);
  if (u.host === "graph.facebook.com") return res({ success: true });
  throw new Error("unexpected " + url);
};
process.env.ZERNIO_API_KEY = "test-key"; process.env.META_ACCESS_TOKEN = "x";
const { writer } = await import("../netlify/lib/ads-write.mjs");
const id = await writer.createAd("ADSET1", { id: "18142208032607607", name: "Красное роза" });
const zc = calls.filter((c) => c.path === "/api/v1/ads/messaging");
assert.ok(JSON.parse(zc[0].body).validateOnly, "Meta dry run happens first");
const z = zc[1], body = JSON.parse(z.body);
assert.equal(id, "AD123");
assert.deepEqual([body.destination, body.adSetId, body.existingPostId, body.status, body.accountId, body.adAccountId], ["instagram_direct", "ADSET1", "18142208032607607", "PAUSED", "ZACC", "act_595503193240347"]);
assert.equal(z.auth, "Bearer test-key");
const on = calls.find((c) => c.host === "graph.facebook.com" && c.method === "POST");
assert.ok(on && /AD123/.test(on.path) && /status=ACTIVE/.test(on.body), "manager switches the new ad on via Meta");
console.log("✓ Zernio creates an Instagram Direct ad from the post in our ad set (paused), then Meta switches it on");
