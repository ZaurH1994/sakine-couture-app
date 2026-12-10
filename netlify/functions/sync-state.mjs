// /api/state
//   PUT  (write key)  save the latest full state: { records, photos: {photoKey: sha256}, savedAt }
//                     photos must already be uploaded via /api/photo/:hash
//   GET  (write key)  read the latest state, or ?date=YYYY-MM-DD for a daily snapshot
import {
  store, json, checkKey, recordCount, ownRecordCount, bakuDay, listKeys,
  RECORD_LISTS, MAX_STATE_BYTES,
} from "../lib/common.mjs";
import { movedAway } from "../lib/common.mjs";

const HASH = /^[0-9a-f]{64}$/;

export default async (req, context) => {
  if (req.method !== "GET" && (await movedAway(context))) return json({ error: "moved", to: "https://panel-sakine.zestudio.az/app/" }, 409);
  const denied = checkKey(req, "write");
  if (denied) return denied;
  const st = store(context);

  if (req.method === "GET") {
    const date = new URL(req.url).searchParams.get("date");
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: "bad_date" }, 400);
    const doc = await st.get(date ? `snapshots/${date}` : "latest", { type: "json" });
    if (!doc) return json({ error: "not_found" }, 404);
    return json(doc);
  }

  if (req.method !== "PUT") return json({ error: "method_not_allowed" }, 405);

  const text = await req.text();
  if (text.length > MAX_STATE_BYTES) return json({ error: "too_large" }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: "bad_json" }, 400); }

  const records = body && body.records;
  const photos = (body && body.photos) || {};
  if (!records || typeof records !== "object" || !Array.isArray(records.dresses) || !Array.isArray(records.bookings))
    return json({ error: "bad_state" }, 400);
  for (const k of RECORD_LISTS)
    if (records[k] !== undefined && !Array.isArray(records[k])) return json({ error: "bad_state", field: k }, 400);
  if (typeof photos !== "object" || Array.isArray(photos)) return json({ error: "bad_photos" }, 400);
  for (const [k, h] of Object.entries(photos))
    if (typeof k !== "string" || !HASH.test(String(h))) return json({ error: "bad_photos", key: k }, 400);

  const previous = await st.get("latest", { type: "json" });
  const incomingCount = recordCount(records);

  // Never let an empty or failed phone wipe the cloud copy.
  // (a new phone holds only the app's automatic ad-spend expenses: that counts as empty too)
  if (ownRecordCount(records) === 0 && previous && ownRecordCount(previous.records) > 0)
    return json({ error: "refused_empty", detail: "cloud copy has data; an empty state is not saved" }, 409);

  // Every photo referenced must already be stored, so the cloud copy is always complete.
  const stored = new Set((await listKeys(st, "photos/")).map((k) => k.slice("photos/".length)));
  const missing = [...new Set(Object.values(photos))].filter((h) => !stored.has(h));
  if (missing.length) return json({ error: "missing_photos", missing }, 409);

  const now = new Date();
  const doc = {
    format: 1,
    savedAt: now.toISOString(),
    clientSavedAt: typeof body.savedAt === "string" ? body.savedAt : null,
    counts: Object.fromEntries(RECORD_LISTS.map((k) => [k, Array.isArray(records[k]) ? records[k].length : 0])),
    photoCount: Object.keys(photos).length,
    records,
    photos,
  };
  const day = bakuDay(now);
  // latest + the snapshot for today (each day keeps its last state; earlier days are never touched)
  await st.setJSON("latest", doc);
  await st.setJSON(`snapshots/${day}`, doc);
  return json({ ok: true, savedAt: doc.savedAt, snapshot: day, counts: doc.counts, photoCount: doc.photoCount });
};

export const config = { path: "/api/state" };
