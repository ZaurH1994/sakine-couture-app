// /api/tags   (write key) — which Instagram post shows which app dress (internal only; nothing changes on Instagram).
//   GET  → { tags: { postId: dressId | "none" }, dresses: { dressId: name } }
//   POST { tags: { postId: dressId | "none" } } → merges into the saved list (the same list the Telegram tagging fills).
// The app's dress names are the one agreed name everywhere: ads, stories, Telegram reports, DM statistics.
import { json, checkKey } from "../lib/common.mjs";
import { botStore, loadLatest } from "../lib/telegram.mjs";

export default async (req, context) => {
  const denied = checkKey(req, "write");
  if (denied) return denied;
  const st = botStore(context);
  const tags = (await st.get("tags", { type: "json" })) || {};
  const doc = await loadLatest(context).catch(() => null);
  const dresses = Object.fromEntries((((doc && doc.records) || {}).dresses || []).map((d) => [d.id, d.name]));
  if (req.method === "POST") {
    let body; try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
    let n = 0; const bad = [];
    for (const [post, dress] of Object.entries((body && body.tags) || {})) {
      if (!/^\d+$/.test(post) || !(dress === "none" || dresses[dress])) { bad.push(post); continue; }
      tags[post] = dress; n++;
    }
    await st.setJSON("tags", tags);
    return json({ ok: true, saved: n, rejected: bad, total: Object.keys(tags).length });
  }
  return json({ tags, dresses });
};

export const config = { path: "/api/tags" };
