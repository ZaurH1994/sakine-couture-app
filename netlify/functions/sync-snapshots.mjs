// /api/snapshots   GET (write key) — list of daily backup dates, newest first
import { store, json, checkKey, listKeys } from "../lib/common.mjs";

export default async (req, context) => {
  const denied = checkKey(req, "write");
  if (denied) return denied;
  if (req.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const dates = (await listKeys(store(context), "snapshots/"))
    .map((k) => k.slice("snapshots/".length))
    .sort()
    .reverse();
  return json({ dates });
};

export const config = { path: "/api/snapshots" };
