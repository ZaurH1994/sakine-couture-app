// /sv/<instagram media id>?s=<signature> — hands Instagram the video file of one of OUR reels, from our own address.
// Why: when a story is made from a reel, Instagram refuses to download the reel's file from its own servers
// (error 2207076, tested 8 Dec 2026 on all 19 reels), but accepts the very same video from a normal web address.
// Safe: only our own Instagram videos, only with a signature made from the app's write key (nobody can guess it).
// An edge function streams the file through without the 6 MB / 20 MB limits of normal functions.
const IG_USER_ID = "17841460610807336";

async function sign(key, id) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const b = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode("story-video:" + id)));
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

export default async (req) => {
  const url = new URL(req.url);
  const id = url.pathname.split("/").pop();
  if (!/^\d+$/.test(id)) return new Response("bad id", { status: 400 });
  const key = Netlify.env.get("SAKINE_SYNC_WRITE_KEY"), token = Netlify.env.get("META_ACCESS_TOKEN");
  if (!key || !token) return new Response("not configured", { status: 500 });
  if (url.searchParams.get("s") !== (await sign(key, id))) return new Response("forbidden", { status: 403 });
  const m = await fetch(`https://graph.facebook.com/v23.0/${id}?fields=owner,media_type,media_url&access_token=${encodeURIComponent(token)}`).then((r) => r.json());
  if (!m.owner || m.owner.id !== IG_USER_ID) return new Response("not ours", { status: 403 });
  if (m.media_type !== "VIDEO" || !m.media_url) return new Response("not a video", { status: 404 });
  const range = req.headers.get("range");
  const r = await fetch(m.media_url, range ? { headers: { range } } : {});
  const h = new Headers({ "content-type": "video/mp4", "accept-ranges": "bytes", "cache-control": "no-store" });
  for (const n of ["content-length", "content-range"]) { const v = r.headers.get(n); if (v) h.set(n, v); }
  return new Response(req.method === "HEAD" ? null : r.body, { status: r.status, headers: h });
};

export const config = { path: "/sv/*" };
