// Automatic Instagram Stories from existing posts and reels.
// Plan once a day (5 slots), preview in Telegram 15 min before each slot with a Reject button,
// publish automatically unless rejected.
import { graph, IG_USER_ID } from "./meta.mjs";
import { botStore, send, tg, bakuToday, addDays, getPeople } from "./telegram.mjs";
import { loadLatest } from "./telegram.mjs";

export const SLOTS_PER_DAY = 5;
const NOTICE_MIN = 15;
const REPEAT_DAYS = 14;
const EARLIEST = 10, LATEST = 23;          // Baku hours allowed
const MIN_GAP_H = 2;
// Measured 8 Dec 2026 from 1,897 client DMs (Baku hours) — seed until story data accumulates.
const DM_HOURS = { 11: 131, 12: 115, 17: 123, 21: 140, 22: 157, 23: 134 };

// ---------- time helpers ----------
const BAKU_OFFSET_H = 4; // Azerbaijan has no daylight saving time
export const bakuHourNow = (d = new Date()) => (d.getUTCHours() + BAKU_OFFSET_H) % 24 + d.getUTCMinutes() / 60;
export function slotToUtc(iso, hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  const [y, mo, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h - BAKU_OFFSET_H, m));
}
function pacificToBakuShift(date = new Date()) {
  const p = new Date(date.toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
  const b = new Date(date.toLocaleString("en-US", { timeZone: "Asia/Baku" }));
  return Math.round((b - p) / 3600000);
}
function seeded(seedStr) { // small deterministic PRNG per day
  let h = 2166136261;
  for (const c of seedStr) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909)) >>> 0) / 4294967296;
}

// ---------- 1) choose the hours ----------
export function scoreHours({ online = {}, dm = DM_HOURS, storyReach = {} }) {
  const norm = (o) => { const m = Math.max(1, ...Object.values(o)); return (h) => (o[h] || 0) / m; };
  const on = norm(online), dmN = norm(dm);
  const hasStory = Object.keys(storyReach).length >= 5;
  const sr = norm(Object.fromEntries(Object.entries(storyReach).map(([h, v]) => [h, v.sum / Math.max(1, v.n)])));
  const s = {};
  for (let h = EARLIEST; h <= LATEST; h++) s[h] = hasStory ? 0.4 * on(h) + 0.3 * dmN(h) + 0.3 * sr(h) : 0.6 * on(h) + 0.4 * dmN(h);
  return s;
}
export function pickSlots(scores, n = SLOTS_PER_DAY) {
  const hours = Object.keys(scores).map(Number).sort((a, b) => scores[b] - scores[a]);
  let gap = MIN_GAP_H, chosen = [];
  while (gap >= 1 && chosen.length < n) {
    chosen = [];
    for (const h of hours) if (chosen.every((c) => Math.abs(c - h) >= gap)) chosen.push(h);
    chosen = chosen.slice(0, n);
    if (chosen.length < n) gap -= 1; else break;
  }
  return chosen.sort((a, b) => a - b).map((h) => `${String(h).padStart(2, "0")}:${h === LATEST ? "15" : "00"}`);
}

// ---------- 2) choose the posts ----------
export function scorePost(m) {
  const i = m.ins || {};
  return (i.reach || 0) + 3 * (i.saved || 0) + 3 * (i.shares || 0) + (i.total_interactions || 0);
}
// candidates: [{id, kind:'IMAGE'|'VIDEO', url, thumb, permalink, ts, ins, dressFree:boolean|null}]
export function pickPosts(cands, { history = [], bad = [], today, n = SLOTS_PER_DAY, rand = Math.random }) {
  const recent = new Set(history.filter((h) => h.date >= addDays(today, -REPEAT_DAYS)).map((h) => h.mediaId));
  const badSet = new Set(bad);
  let pool = cands.filter((c) => !recent.has(c.id) && !badSet.has(c.id));
  if (pool.length < n) pool = cands.filter((c) => !badSet.has(c.id) && !pool.includes(c)).concat(pool); // small account: allow repeats if needed
  const ranked = pool.map((c) => ({ c, s: scorePost(c) * (c.dressFree === true ? 1.3 : c.dressFree === false ? 0.6 : 1) }))
                     .sort((a, b) => b.s - a.s).map((x) => x.c);
  const out = [], take = (c) => { if (c && !out.includes(c)) out.push(c); };
  // one "rediscovery": a random post from the lower half
  const lower = ranked.slice(Math.ceil(ranked.length / 2));
  const rediscover = lower.length ? lower[Math.floor(rand() * lower.length)] : null;
  // alternate formats: at most 3 of the same kind
  for (const c of ranked) {
    if (out.length >= n - (rediscover ? 1 : 0)) break;
    if (out.filter((x) => x.kind === c.kind).length >= 3) continue;
    take(c);
  }
  if (rediscover) {
    // keep the mix: rediscover a post of the format we have fewer of
    const vids = out.filter((x) => x.kind === "VIDEO").length, want = vids > out.length - vids ? "IMAGE" : "VIDEO";
    const same = lower.filter((c) => c.kind === want && !out.includes(c));
    take(same.length ? same[Math.floor(rand() * same.length)] : rediscover);
  }
  for (const c of ranked) {
    if (out.length >= n) break;
    if (out.filter((x) => x.kind === c.kind).length >= 3) continue;
    take(c);
  }
  for (const c of ranked) { if (out.length >= n) break; take(c); }
  // spread: interleave videos and photos over the day
  const v = out.filter((c) => c.kind === "VIDEO"), p = out.filter((c) => c.kind !== "VIDEO"), mixed = [];
  while (v.length || p.length) { if (p.length) mixed.push(p.shift()); if (v.length) mixed.push(v.shift()); }
  return { chosen: mixed.slice(0, n), backups: ranked.filter((c) => !out.includes(c)).slice(0, 6) };
}

// ---------- data from Instagram ----------
export async function loadCandidates(today) {
  const fields = "id,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,caption,children{media_type,media_url},insights.metric(reach,saved,shares,total_interactions)";
  const j = await graph(`${IG_USER_ID}/media`, { fields, limit: 100 });
  const day = Number(today.slice(8, 10));
  return (j.data || []).flatMap((m) => {
    const ins = Object.fromEntries(((m.insights && m.insights.data) || []).map((x) => [x.name, (x.values && x.values[0] && x.values[0].value) || 0]));
    const base = { id: m.id, permalink: m.permalink, ts: m.timestamp, caption: m.caption || "", ins };
    if (m.media_type === "VIDEO") return [{ ...base, kind: "VIDEO", url: m.media_url, thumb: m.thumbnail_url }];
    if (m.media_type === "IMAGE") return [{ ...base, kind: "IMAGE", url: m.media_url, thumb: m.media_url }];
    const kids = ((m.children && m.children.data) || []).filter((k) => k.media_type === "IMAGE");
    if (!kids.length) return [];
    const k = kids[day % kids.length]; // rotate carousel photos day by day
    return [{ ...base, kind: "IMAGE", url: k.media_url, thumb: k.media_url }];
  });
}
export async function onlineFollowers() {
  try {
    const now = Math.floor(Date.now() / 1000);
    const j = await graph(`${IG_USER_ID}/insights`, { metric: "online_followers", period: "lifetime", since: now - 3 * 86400, until: now });
    const shift = pacificToBakuShift(), out = {};
    for (const v of (j.data && j.data[0] && j.data[0].values) || [])
      for (const [h, n] of Object.entries(v.value || {})) { const b = (Number(h) + shift + 24) % 24; out[b] = (out[b] || 0) + n; }
    return out;
  } catch { return {}; }
}
// Mark candidates whose caption mentions a dress name/code: free on the slot day or not.
export function markAvailability(cands, records, iso) {
  if (!records) return cands;
  const busy = new Set((records.bookings || []).filter((b) => b.status !== "cancelled" && b.dateOut <= addDays(iso, 3) && (b.dateBack || b.dateOut) >= iso).map((b) => b.dressId));
  const keys = (records.dresses || []).flatMap((d) => [d.name, d.code].filter((x) => x && String(x).length >= 3).map((k) => [String(k).toLowerCase(), d.id]));
  return cands.map((c) => {
    const cap = c.caption.toLowerCase(); const hit = keys.find(([k]) => cap.includes(k));
    return { ...c, dressFree: hit ? !busy.has(hit[1]) : null };
  });
}

// ---------- plan, tick, reject ----------
export async function makePlan(context, { force = false } = {}) {
  const st = botStore(context), today = bakuToday(), key = `stories/plan/${today}`;
  const existing = await st.get(key, { type: "json" });
  if (existing && !force) return existing;
  const settings = (await st.get("stories/settings", { type: "json" })) || {};
  const history = (await st.get("stories/history", { type: "json" })) || [];
  const bad = (await st.get("stories/bad", { type: "json" })) || [];
  const storyReach = (await st.get("stories/hour-reach", { type: "json" })) || {};
  const [online, latest] = await Promise.all([onlineFollowers(), loadLatest(context).catch(() => null)]);
  const times = pickSlots(scoreHours({ online, storyReach }));
  const cands = markAvailability(await loadCandidates(today), latest && latest.records, today);
  const { chosen, backups } = pickPosts(cands, { history, bad, today, rand: seeded(today) });
  const plan = {
    date: today, createdAt: new Date().toISOString(), paused: !!settings.paused,
    slots: times.map((time, i) => ({ time, media: slim(chosen[i]) || null, state: chosen[i] ? "planned" : "empty" })),
    backups: backups.map(slim),
  };
  await st.setJSON(key, plan);
  return plan;
}

function slim(m) { return m && { id: m.id, kind: m.kind, url: m.url, thumb: m.thumb, permalink: m.permalink }; }

async function createContainer(m) {
  const p = { media_type: "STORIES" };
  if (m.kind === "VIDEO") p.video_url = m.url; else p.image_url = m.url;
  const j = await graph(`${IG_USER_ID}/media`, p, "POST");
  return j.id;
}
async function preview(chat, slot, date, i) {
  const caption = `📲 Сторис в ${slot.time}${slot.media.kind === "VIDEO" ? " (видео)" : ""}\nЕсли не нужно — нажмите ❌. Без ответа опубликую автоматически.`;
  const reply_markup = { inline_keyboard: [[{ text: "❌ Отклонить", callback_data: `rej:${date}:${i}` }]] };
  try {
    const r = await tg("sendPhoto", { chat_id: chat, photo: slot.media.thumb || slot.media.url, caption, reply_markup });
    return r.message_id;
  } catch {
    const r = await send(chat, caption + `\n${slot.media.permalink || ""}`, { reply_markup });
    return r.message_id;
  }
}
async function setCaption(chat, msgId, text) {
  try { await tg("editMessageCaption", { chat_id: chat, message_id: msgId, caption: text }); }
  catch { try { await tg("editMessageText", { chat_id: chat, message_id: msgId, text }); } catch {} }
}

export async function tick(context, now = new Date()) {
  const st = botStore(context), today = bakuToday(now), key = `stories/plan/${today}`;
  const people = await getPeople(st);
  const settings = (await st.get("stories/settings", { type: "json" })) || {};
  if (!people.length || settings.paused) return "paused or no owner";
  let plan = await st.get(key, { type: "json" });
  if (!plan) plan = await makePlan(context);
  let changed = false;
  for (let i = 0; i < plan.slots.length; i++) {
    const s = plan.slots[i]; if (!s.media) continue;
    const at = slotToUtc(plan.date, s.time), mins = (at - now) / 60000;
    if (s.state === "planned" && mins <= NOTICE_MIN && mins > -30) {
      // prepare the story; if Meta refuses this media, fall back to the next backup
      for (let tries = 0; tries < 4 && s.state === "planned"; tries++) {
        try { s.container = await createContainer(s.media); s.state = "notified"; }
        catch (e) {
          const bad = (await st.get("stories/bad", { type: "json" })) || [];
          bad.push(s.media.id); await st.setJSON("stories/bad", [...new Set(bad)]);
          const next = (plan.backups || []).shift();
          if (!next) { s.state = "failed"; s.error = String(e.message).slice(0, 200); }
          else s.media = slim(next);
        }
      }
      if (s.state === "notified") { s.msgs = []; for (const p of people) { try { s.msgs.push({ chat: p.chat_id, id: await preview(p.chat_id, s, plan.date, i) }); } catch {} } }
      changed = true;
    } else if (s.state === "notified" && mins <= 0) {
      try {
        const c = await graph(s.container, { fields: "status_code" });
        if (c.status_code === "FINISHED") {
          const pub = await graph(`${IG_USER_ID}/media_publish`, { creation_id: s.container }, "POST");
          s.state = "published"; s.storyId = pub.id; s.publishedAt = new Date().toISOString();
          const history = (await st.get("stories/history", { type: "json" })) || [];
          history.push({ mediaId: s.media.id, date: plan.date, time: s.time, storyId: pub.id });
          await st.setJSON("stories/history", history.slice(-300));
          for (const m of s.msgs || []) await setCaption(m.chat, m.id, `✅ Опубликовано в ${s.time}`);
        } else if (c.status_code === "ERROR" || mins < -45) {
          s.state = "failed"; s.error = c.status_code;
          const bad = (await st.get("stories/bad", { type: "json" })) || [];
          bad.push(s.media.id); await st.setJSON("stories/bad", [...new Set(bad)]);
          for (const m of s.msgs || []) await setCaption(m.chat, m.id, `⚠️ Сторис в ${s.time} не опубликована (Instagram не принял файл).`);
        }
      } catch (e) { s.error = String(e.message).slice(0, 200); }
      changed = true;
    }
  }
  if (changed) await st.setJSON(key, plan);
  return plan.slots.map((s) => `${s.time}:${s.state}`).join(" ");
}

export async function reject(context, date, i) {
  const st = botStore(context), key = `stories/plan/${date}`;
  const plan = await st.get(key, { type: "json" });
  const s = plan && plan.slots[i];
  if (!s) return "Не найдено";
  if (s.state === "published") return "Уже опубликовано";
  if (s.state === "rejected") return "Уже отклонено";
  s.state = "rejected"; await st.setJSON(key, plan);
  return "Отклонено";
}

// Learn: reach of yesterday's stories per hour (stories are readable for 24 h).
export async function learnFromStories(context) {
  const st = botStore(context), y = addDays(bakuToday(), -1);
  const plan = await st.get(`stories/plan/${y}`, { type: "json" });
  if (!plan || plan.learned) return;
  const hr = (await st.get("stories/hour-reach", { type: "json" })) || {};
  for (const s of plan.slots.filter((x) => x.state === "published" && x.storyId)) {
    try {
      const j = await graph(`${s.storyId}/insights`, { metric: "reach" });
      const reach = j.data && j.data[0] && j.data[0].values[0].value;
      const h = Number(s.time.slice(0, 2));
      hr[h] = { sum: (hr[h] ? hr[h].sum : 0) + (reach || 0), n: (hr[h] ? hr[h].n : 0) + 1 };
    } catch {}
  }
  plan.learned = true;
  await st.setJSON(`stories/plan/${y}`, plan);
  await st.setJSON("stories/hour-reach", hr);
}

export function planText(plan) {
  const icon = { planned: "🕒", notified: "📲", published: "✅", rejected: "❌", failed: "⚠️", empty: "—" };
  const L = [`<b>Сторис на ${plan.date}</b>${plan.paused ? " (пауза)" : ""}`, ""];
  plan.slots.forEach((s) => L.push(`${icon[s.state] || "•"} ${s.time} — ${s.media ? (s.media.kind === "VIDEO" ? "видео" : "фото") : "нет поста"}${s.media && s.media.permalink ? ` <a href="${s.media.permalink}">пост</a>` : ""}`));
  return L.join("\n");
}
