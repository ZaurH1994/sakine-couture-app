// Shared helpers for the Sakiné Couture cloud-sync functions.
// Storage: Netlify Blobs only (no third-party services).
import { getStore } from "@netlify/blobs";
import { createHash, timingSafeEqual } from "node:crypto";

export const WRITE_KEY_VAR = "SAKINE_SYNC_WRITE_KEY";
export const ANALYTICS_KEY_VAR = "SAKINE_ANALYTICS_KEY";
export const KEY_HEADER = "x-sakine-key";
export const MAX_STATE_BYTES = 5 * 1024 * 1024; // records only, photos travel separately
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const RECORD_LISTS = ["dresses", "bookings", "expenses", "payments", "fittings", "clients"];

export const env = (name) =>
  (globalThis.Netlify && Netlify.env && Netlify.env.get(name)) || process.env[name] || "";

// Production data lives in its own store. Every other context (deploy previews,
// branch deploys, local `netlify dev`) uses a separate store, so tests can never
// touch the real records.
export function deployContext(context) {
  return (context && context.deploy && context.deploy.context) || env("CONTEXT") || "unknown";
}
export function store(context) {
  const name = deployContext(context) === "production" ? "sakine-cloud" : "sakine-cloud-preview";
  return getStore({ name, consistency: "strong" });
}

// After the move to the ZeStudio server a "moved" mark in the bot's store makes Netlify stand still: scheduled jobs do
// nothing and the old app address no longer accepts saves, so two systems never act at once. The box (the same code on the
// server, SAKINE_BOX=1) ignores the mark. Set / removed only on switch day (through /api/transfer).
export async function movedAway(context) {
  if (env("SAKINE_BOX")) return false;
  const name = deployContext(context) === "production" ? "sakine-bot" : "sakine-bot-preview";
  try { return !!(await getStore({ name, consistency: "strong" }).get("moved", { type: "json" })); } catch { return false; }
}

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

const digest = (s) => createHash("sha256").update(String(s), "utf8").digest();
export const sha256hex = (s) => createHash("sha256").update(s, "utf8").digest("hex");

function keyMatches(given, expected) {
  if (!given || !expected) return false;
  return timingSafeEqual(digest(given), digest(expected)); // constant time, equal lengths
}

// Returns null when allowed, otherwise a Response to send back.
// kind: "write" (full access, incl. ID photos) or "analytics" (cleaned read-only data).
export function checkKey(req, kind) {
  const writeKey = env(WRITE_KEY_VAR);
  const analyticsKey = env(ANALYTICS_KEY_VAR);
  const expected = kind === "write" ? writeKey : analyticsKey;
  if (!expected || expected.length < 16) {
    return json({ error: "not_configured", detail: `Netlify variable ${kind === "write" ? WRITE_KEY_VAR : ANALYTICS_KEY_VAR} is missing or shorter than 16 characters` }, 503);
  }
  if (kind === "write" && analyticsKey && writeKey === analyticsKey) {
    return json({ error: "misconfigured", detail: "the write key and the analytics key must be different" }, 503);
  }
  const given = req.headers.get(KEY_HEADER) || "";
  if (!keyMatches(given, expected)) return json({ error: "wrong_key" }, 401);
  return null;
}

export const recordCount = (records) =>
  RECORD_LISTS.reduce((n, k) => n + (Array.isArray(records && records[k]) ? records[k].length : 0), 0);

// Calendar day in Baku, used to name daily snapshots.
export function bakuDay(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baku", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

// Records typed in by hand: the app's own automatic ad-spend expenses ({ auto: true }) do not count.
export const ownRecordCount = (records) =>
  recordCount(records) - (Array.isArray(records && records.expenses) ? records.expenses.filter((e) => e && e.auto).length : 0);

export async function listKeys(st, prefix) {
  const { blobs } = await st.list({ prefix });
  return blobs.map((b) => b.key);
}

// ---------- analytics clean-up ----------
// Removes every phone field, every photo (ID photos included) and phone-like
// numbers typed into free-text notes.
const PHONE_KEY = /phone|whatsapp|^wa$|^tel$|^tel[A-Z_]/i;
const PHOTO_KEY = /photo|image|^img$|^pic/i;
const DATE_LIKE = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const PHONE_IN_TEXT = /\+?\d[\d\s().-]{6,}\d/g;

function redactText(s) {
  if (DATE_LIKE.test(s)) return s;
  return s.replace(PHONE_IN_TEXT, (m) => (m.replace(/\D/g, "").length >= 7 ? "[номер скрыт]" : m));
}

export function cleanForAnalytics(value) {
  if (Array.isArray(value)) return value.map(cleanForAnalytics);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (PHONE_KEY.test(k)) continue;
      if (PHOTO_KEY.test(k)) { out["has_" + k] = !!v; continue; } // keeps "had a photo: yes/no" only
      out[k] = cleanForAnalytics(v);
    }
    return out;
  }
  if (typeof value === "string") {
    if (value.startsWith("data:")) return "[файл скрыт]";
    return redactText(value);
  }
  return value;
}
