// /api/transfer — server-to-server copy of the stored data for the move to the ZeStudio server (and back, if ever needed).
// Protected by the cloud write key (x-sakine-key). Only the two data stores, nothing else:
//   GET    ?store=S&op=list          -> { keys: [...] }
//   GET    ?store=S&op=get&key=K     -> the stored bytes (404 if missing)
//   PUT    ?store=S&key=K  (body)    -> stores the bytes
//   DELETE ?store=S&key=K            -> removes the key
import { getStore } from "@netlify/blobs";
import { env, json, WRITE_KEY_VAR, KEY_HEADER, deployContext } from "../lib/common.mjs";
import { createHash, timingSafeEqual } from "node:crypto";

const STORES = (ctx) => (deployContext(ctx) === "production" ? ["sakine-cloud", "sakine-bot"] : ["sakine-cloud-preview", "sakine-bot-preview"]);
const same = (a, b) => !!a && !!b && timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

export default async (req, context) => {
  if (!same(req.headers.get(KEY_HEADER) || "", env(WRITE_KEY_VAR))) return json({ ok: false, error: "key" }, 401);
  const url = new URL(req.url), name = url.searchParams.get("store"), key = url.searchParams.get("key");
  if (!STORES(context).includes(name)) return json({ ok: false, error: "store", allowed: STORES(context) }, 400);
  const st = getStore({ name, consistency: "strong" });
  if (req.method === "GET" && url.searchParams.get("op") === "list") {
    const { blobs } = await st.list();
    return json({ ok: true, keys: blobs.map((b) => b.key) });
  }
  if (!key) return json({ ok: false, error: "key param" }, 400);
  if (req.method === "GET") {
    const b = await st.get(key, { type: "arrayBuffer" });
    return b == null ? json({ ok: false, error: "missing" }, 404)
      : new Response(b, { headers: { "content-type": "application/octet-stream", "cache-control": "no-store" } });
  }
  if (req.method === "PUT") { await st.set(key, await req.arrayBuffer()); return json({ ok: true }); }
  if (req.method === "DELETE") { await st.delete(key); return json({ ok: true }); }
  return json({ ok: false, error: "method" }, 405);
};

export const config = { path: "/api/transfer" };
