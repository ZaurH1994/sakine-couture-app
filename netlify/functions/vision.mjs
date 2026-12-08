// /api/vision/{queue,img,result} — for the weekly photo-matching task (write key only).
// queue:  client photos from DMs not yet matched + your post images to compare with
// img:    one stored client photo (?key=)
// result: POST {"results": {"<key>": "<postId>" | "none"}}
import { json, checkKey } from "../lib/common.mjs";
import { botStore } from "../lib/telegram.mjs";
import { graph, IG_USER_ID } from "../lib/meta.mjs";

export default async (req, context) => {
  const denied = checkKey(req, "write");
  if (denied) return denied;
  const st = botStore(context), url = new URL(req.url), what = url.pathname.split("/").pop();
  if (what === "queue") {
    const queue = (await st.get("dm/vision-queue", { type: "json" })) || {};
    const done = (await st.get("dm/vision", { type: "json" })) || {};
    const pending = Object.entries(queue).filter(([k]) => !(k in done)).map(([key, v]) => ({ key, t: v.t }));
    const m = await graph(`${IG_USER_ID}/media`, { fields: "id,media_type,media_url,thumbnail_url,children{media_type,media_url},timestamp", limit: 100 });
    const posts = (m.data || []).map((x) => ({
      id: x.id, date: x.timestamp.slice(0, 10),
      url: x.media_type === "VIDEO" ? x.thumbnail_url : x.media_type === "IMAGE" ? x.media_url
        : ((x.children && x.children.data) || []).filter((k) => k.media_type === "IMAGE").map((k) => k.media_url)[0],
    })).filter((p) => p.url);
    return json({ pending, posts });
  }
  if (what === "img") {
    const key = url.searchParams.get("key") || "";
    if (!/^[0-9a-f]{24}$/.test(key)) return json({ error: "bad_key" }, 400);
    const b = await st.get(`dm/img/${key}`, { type: "arrayBuffer" });
    if (!b) return json({ error: "not_found" }, 404);
    return new Response(b, { headers: { "content-type": "image/jpeg", "cache-control": "no-store" } });
  }
  if (what === "result" && req.method === "POST") {
    let body; try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
    const done = (await st.get("dm/vision", { type: "json" })) || {};
    let n = 0;
    for (const [k, v] of Object.entries((body && body.results) || {})) {
      if (/^[0-9a-f]{24}$/.test(k) && /^(\d+|none)$/.test(String(v))) { done[k] = String(v); n++; }
    }
    await st.setJSON("dm/vision", done);
    return json({ ok: true, saved: n });
  }
  return json({ error: "not_found" }, 404);
};

export const config = { path: ["/api/vision/queue", "/api/vision/img", "/api/vision/result"] };
