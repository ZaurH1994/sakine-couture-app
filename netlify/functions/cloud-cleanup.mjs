// Weekly cloud clean-up (Sundays 03:13 UTC):
// - daily backup copies: keep every day of the last 90 days, plus the first copy of each older month;
// - photos: keep only those still used by the latest state or by a kept copy's DRESS photos.
//   So client ID photos disappear from the cloud once they are gone from the phone (60 days after return)
//   and from the latest state, instead of living on in old copies forever.
import { store, listKeys } from "../lib/common.mjs";
import { bakuToday, addDays } from "../lib/telegram.mjs";
import { movedAway } from "../lib/common.mjs";

export async function cleanup(context, { dry = false, st: testStore = null, today: testToday = null } = {}) {
  const st = testStore || store(context);
  const today = testToday || bakuToday(), keepFrom = addDays(today, -90);
  const days = (await listKeys(st, "snapshots/")).map((k) => k.slice("snapshots/".length)).sort();
  const firstOfMonth = new Set();
  const seenMonth = new Set();
  for (const d of days) { const m = d.slice(0, 7); if (!seenMonth.has(m)) { seenMonth.add(m); firstOfMonth.add(d); } }
  const keep = days.filter((d) => d >= keepFrom || firstOfMonth.has(d));
  const drop = days.filter((d) => !keep.includes(d));

  const used = new Set();
  const latest = await st.get("latest", { type: "json" });
  if (!latest) return { skipped: "no latest state" };
  Object.values(latest.photos || {}).forEach((h) => used.add(h));                  // everything the phone has now
  for (let i = 0; i < keep.length; i += 10) {
    const docs = await Promise.all(keep.slice(i, i + 10).map((d) => st.get(`snapshots/${d}`, { type: "json" })));
    for (const doc of docs) for (const [k, h] of Object.entries((doc && doc.photos) || {})) if (k.startsWith("dress:")) used.add(h);
  }
  const photos = (await listKeys(st, "photos/")).map((k) => k.slice("photos/".length));
  const unused = photos.filter((h) => !used.has(h));
  if (!dry) {
    for (const d of drop) await st.delete(`snapshots/${d}`);
    for (const h of unused) await st.delete(`photos/${h}`);
  }
  return { snapshotsKept: keep.length, snapshotsRemoved: drop.length, photosKept: photos.length - unused.length, photosRemoved: unused.length };
}

export default async (req, context) => (await movedAway(context)) ? new Response("moved to the ZeStudio server") : new Response(JSON.stringify(await cleanup(context).catch((e) => ({ error: e.message }))));

export const config = { schedule: "13 3 * * 0" };
