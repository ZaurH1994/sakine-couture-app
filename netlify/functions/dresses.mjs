// /api/dresses          GET (write key): the dress list from the app's latest cloud copy — dresses only,
//                       no clients, no phones, no bookings.
// /api/dresses/photo    GET ?id=<dressId> (write key): that dress's photo as an image. Only "dress:" photos —
//                       client ID photos can never be read here.
// /api/dresses/igimg   GET ?id=<instagram media id>&i=<n> (write key): an image of one of our own Instagram posts.
// Used to keep one agreed name per dress across ads, stories, Telegram and analytics.
import { store, json, checkKey } from "../lib/common.mjs";
import { graph, IG_USER_ID } from "../lib/meta.mjs";

export default async (req, context) => {
  const denied = checkKey(req, "write");
  if (denied) return denied;
  if (req.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const st = store(context), url = new URL(req.url);

  // /api/dresses/igimg?id=<mediaId>&i=<n> — one of OUR Instagram post images (the photo-matching tool can't reach Instagram's servers)
  if (url.pathname.endsWith("/igimg")) {
    const id = url.searchParams.get("id") || "", i = Number(url.searchParams.get("i") || 0);
    if (!/^\d+$/.test(id)) return json({ error: "bad_id" }, 400);
    const m = await graph(id, { fields: "owner,media_type,media_url,thumbnail_url,children{media_type,media_url}" });
    if (!m.owner || m.owner.id !== IG_USER_ID) return json({ error: "not_ours" }, 403);
    const urls = m.media_type === "VIDEO" ? [m.thumbnail_url] : m.media_type === "IMAGE" ? [m.media_url]
      : ((m.children && m.children.data) || []).map((k) => k.media_url);
    const u = urls[i];
    if (!u) return json({ error: "no_image" }, 404);
    const r = await fetch(u);
    return new Response(await r.arrayBuffer(), { headers: { "content-type": r.headers.get("content-type") || "image/jpeg", "cache-control": "no-store" } });
  }
  const doc = await st.get("latest", { type: "json" });
  if (!doc) return json({ error: "not_found" }, 404);
  const dresses = (doc.records && doc.records.dresses) || [];

  if (url.pathname.endsWith("/photo")) {
    const id = url.searchParams.get("id") || "";
    if (!dresses.some((d) => d.id === id)) return json({ error: "unknown_dress" }, 404);
    const hash = (doc.photos || {})[`dress:${id}`];
    if (!hash) return json({ error: "no_photo" }, 404);
    const data = await st.get(`photos/${hash}`, { type: "text" });
    const m = /^data:(image\/[a-z+]+);base64,(.*)$/s.exec(data || "");
    if (!m) return json({ error: "not_found" }, 404);
    return new Response(Buffer.from(m[2], "base64"), { headers: { "content-type": m[1], "cache-control": "no-store" } });
  }

  return json({
    savedAt: doc.savedAt,
    dresses: dresses.map((d) => ({
      id: d.id, name: d.name, code: d.code || "", color: d.color || "", size: d.size || "",
      ownership: d.ownership, active: d.active !== false, rentPrice: d.rentPrice,
      hasPhoto: !!(doc.photos || {})[`dress:${d.id}`],
    })),
  });
};

export const config = { path: ["/api/dresses", "/api/dresses/photo", "/api/dresses/igimg"] };
