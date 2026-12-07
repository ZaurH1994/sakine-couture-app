// /api/ping   GET (write key) — checks the key and reports what the cloud holds.
import { store, json, checkKey, deployContext } from "../lib/common.mjs";

export default async (req, context) => {
  const denied = checkKey(req, "write");
  if (denied) return denied;
  const latest = await store(context).get("latest", { type: "json" });
  return json({
    ok: true,
    production: deployContext(context) === "production",
    latest: latest ? { savedAt: latest.savedAt, counts: latest.counts, photoCount: latest.photoCount } : null,
  });
};

export const config = { path: "/api/ping" };
