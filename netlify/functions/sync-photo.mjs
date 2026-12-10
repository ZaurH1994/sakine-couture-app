// /api/photo/:hash   (write key only — this is where client ID photos live)
//   PUT  upload one photo (body = the data:image/... text); hash = sha256 of that text
//   GET  download one photo
// Photos are stored once per content fingerprint and never deleted, so every
// daily snapshot can always be restored with its photos.
import { store, json, checkKey, sha256hex, MAX_PHOTO_BYTES } from "../lib/common.mjs";
import { movedAway } from "../lib/common.mjs";

export default async (req, context) => {
  if (req.method !== "GET" && (await movedAway(context))) return json({ error: "moved", to: "https://panel-sakine.zestudio.az/app/" }, 409);
  const denied = checkKey(req, "write");
  if (denied) return denied;
  const hash = String((context.params && context.params.hash) || "");
  if (!/^[0-9a-f]{64}$/.test(hash)) return json({ error: "bad_hash" }, 400);
  const st = store(context);
  const key = `photos/${hash}`;

  if (req.method === "GET") {
    const data = await st.get(key, { type: "text" });
    if (data == null) return json({ error: "not_found" }, 404);
    return new Response(data, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }
  if (req.method !== "PUT") return json({ error: "method_not_allowed" }, 405);

  const data = await req.text();
  if (data.length > MAX_PHOTO_BYTES) return json({ error: "too_large" }, 413);
  if (!data.startsWith("data:image/")) return json({ error: "not_an_image" }, 400);
  if (sha256hex(data) !== hash) return json({ error: "hash_mismatch" }, 400);
  await st.set(key, data);
  return json({ ok: true });
};

export const config = { path: "/api/photo/:hash" };
