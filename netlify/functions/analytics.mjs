// /api/analytics   GET, read-only, uses the SEPARATE analytics key.
// Returns the records with NO photos (ID photos included), NO phone numbers,
// and phone-like numbers in notes masked. ?date=YYYY-MM-DD reads a daily snapshot.
import { store, json, checkKey, cleanForAnalytics } from "../lib/common.mjs";

export default async (req, context) => {
  const denied = checkKey(req, "analytics");
  if (denied) return denied;
  if (req.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const date = new URL(req.url).searchParams.get("date");
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: "bad_date" }, 400);
  const doc = await store(context).get(date ? `snapshots/${date}` : "latest", { type: "json" });
  if (!doc) return json({ error: "not_found" }, 404);
  // The photo list (doc.photos) is deliberately not returned at all.
  return json({
    savedAt: doc.savedAt,
    counts: doc.counts,
    records: cleanForAnalytics(doc.records),
  });
};

export const config = { path: "/api/analytics" };
