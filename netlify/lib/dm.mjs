// Instagram DMs: hourly sync into a private cache + statistics for the "Клиентки" menu.
// Read-only: nothing is ever sent to clients.
import { graph, pageToken, PAGE_ID, IG_USER_ID } from "./meta.mjs";
import { botStore, bakuToday, addDays } from "./telegram.mjs";
import { createHash } from "node:crypto";

const hkey = (k) => createHash("sha1").update(k).digest("hex").slice(0, 24);
const shortcode = (link) => { const m = /instagram\.com\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/.exec(link || ""); return m ? m[1] : null; };

const KEEP_DAYS = 60, TEXT_MAX = 240, PAGES_PER_RUN = 8;
const bakuTime = (iso) => new Date(new Date(iso).getTime() + 4 * 3600000); // Baku = UTC+4, no DST
const day = (iso) => bakuTime(iso).toISOString().slice(0, 10);

export async function syncDMs(context) {
  const st = botStore(context);
  const cache = (await st.get("dm/convs", { type: "json" })) || {};
  const state = (await st.get("dm/state", { type: "json" })) || {};
  const tok = await pageToken();
  const fields = "updated_time,participants,messages.limit(20){created_time,from,message,shares{link},story{reply_to{id}},attachments{image_data{url}}}";
  const whoOf = (c) => ((c.participants && c.participants.data) || []).map((p) => p.username).find((u) => u && u !== "sakine_couture") || null;
  // which post a message points to: a shared post of ours, or a reply to a story our system posted
  const media = await graph(`${IG_USER_ID}/media`, { fields: "id,permalink", limit: 100 });
  const byCode = new Map((media.data || []).map((m) => [shortcode(m.permalink), m.id]));
  const storyMap = new Map(((await st.get("stories/history", { type: "json" })) || []).filter((h) => h.storyId).map((h) => [h.storyId, h.mediaId]));
  const queue = (await st.get("dm/vision-queue", { type: "json" })) || {};
  let downloads = 0;
  let after = state.cursor || null, pages = 0, stop = false;
  const startedAt = state.backfill ? state.startedAt : new Date().toISOString();
  const since = state.lastSync ? new Date(new Date(state.lastSync).getTime() - 2 * 3600000) : null;
  while (pages < PAGES_PER_RUN && !stop) {
    const params = { platform: "instagram", fields, limit: 25 };
    if (after) params.after = after;
    const j = await graph(`${PAGE_ID}/conversations`, params, "GET", tok);
    pages++;
    for (const c of j.data || []) {
      if (since && !state.backfill && new Date(c.updated_time) < since) { stop = true; break; }
      const msgs = [];
      for (const m of (c.messages && c.messages.data) || []) {
        const biz = m.from && m.from.id === IG_USER_ID;
        const o = { t: m.created_time, biz, x: (m.message || "").slice(0, TEXT_MAX) };
        if (!biz) {
          const share = m.shares && m.shares.data && m.shares.data[0] && m.shares.data[0].link;
          const code = shortcode(share);
          if (code && byCode.has(code)) o.p = byCode.get(code);
          const sid = m.story && m.story.reply_to && m.story.reply_to.id;
          if (sid && storyMap.has(sid)) { o.p = storyMap.get(sid); o.s = sid; }   // a reply to one of our stories
          const img = m.attachments && m.attachments.data && m.attachments.data[0] && m.attachments.data[0].image_data && m.attachments.data[0].image_data.url;
          if (img) {
            o.img = hkey(c.id + m.created_time);
            // keep a private copy (Meta's photo links expire) for the weekly photo matching
            if (!queue[o.img] && downloads < 10 && new Date(m.created_time) > new Date(Date.now() - KEEP_DAYS * 86400000)) {
              try {
                const r = await fetch(img);
                if (r.ok) { await st.set(`dm/img/${o.img}`, await r.arrayBuffer()); queue[o.img] = { t: m.created_time }; downloads++; }
              } catch {}
            }
          }
        }
        msgs.push(o);
      }
      msgs.sort((a, b) => a.t.localeCompare(b.t));
      const old = cache[c.id] ? cache[c.id].m : [];
      const seen = new Set(old.map((m) => m.t + (m.biz ? 1 : 0)));
      cache[c.id] = { u: c.updated_time, who: whoOf(c) || (cache[c.id] && cache[c.id].who) || null, m: old.concat(msgs.filter((m) => !seen.has(m.t + (m.biz ? 1 : 0)))).slice(-60) };
      if (new Date(c.updated_time) < new Date(Date.now() - KEEP_DAYS * 86400000)) stop = true;
    }
    after = j.paging && j.paging.next ? j.paging.cursors.after : null;
    if (!after) stop = true;
  }
  // first run walks back 60 days over several hours; later runs only read what changed
  const backfillDone = !after || stop;
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString();
  for (const k of Object.keys(cache)) if (cache[k].u < cutoff) delete cache[k];
  await st.setJSON("dm/convs", cache);
  // while catching up, keep "lastSync" at the moment the catch-up began, so nothing newer is skipped later
  await st.setJSON("dm/state", backfillDone
    ? { lastSync: startedAt, cursor: null, backfill: false }
    : { lastSync: state.lastSync || null, cursor: after, backfill: true, startedAt });
  // usernames for clients still waiting for a reply (older chats cached before usernames were stored)
  let lookups = 0;
  for (const [id, c] of Object.entries(cache)) {
    const last = c.m[c.m.length - 1];
    if (c.who || !last || last.biz || lookups >= 10) continue;
    try { const j = await graph(id, { fields: "participants" }, "GET", tok); c.who = whoOf(j); lookups++; } catch {}
  }
  await st.setJSON("dm/vision-queue", queue);
  const vision = (await st.get("dm/vision", { type: "json" })) || {};
  const stats = computeStats(cache, new Date(), vision);
  await st.setJSON("dm/stats", stats);
  return stats;
}

const CATS = [
  ["💰 Цена", /qiym[əe]t|neç[əe]y[əe]|nec[eə]y[eə]|q[iı]ym|цен|сколько|стоим|manat|azn|₼/i],
  ["📏 Размер", /ölçü|olcu|razmer|размер|\b(xs|s|m|l|xl)\b|\b(3[4-9]|4[0-9]|50)\b/i],
  ["📅 Дата / свободно ли", /tarix|bo[şs]dur|bo[şs]|azad|число|дата|свобод|занят|yanvar|fevral|mart|aprel|may|iyun|iyul|avqust|sentyabr|oktyabr|noyabr|dekabr|январ|феврал|декабр|ноябр/i],
  ["👗 Примерка", /primerk|примерк|geyin|ölçm[əe]k|bax[ıi]m|g[əe]lm[əe]k/i],
  ["📍 Адрес", /ünvan|unvan|harada|harda|адрес|где вы|lokasiya|location/i],
  ["🚚 Доставка", /çatd[ıi]r|catdir|доставк|kuryer|курьер/i],
  ["🛍 Покупка", /sat[ıi]l|satis|al[ıi]r|купить|продаж|продаёт/i],
  ["📸 Фото / видео", /foto|şəkil|sekil|video|видео|фото/i],
];

export function computeStats(cache, now = new Date(), vision = {}) {
  const today = bakuToday(now), d7 = addDays(today, -6), d30 = addDays(today, -29), d60 = addDays(today, -59);
  let newToday = 0, newWeek = 0;
  const unanswered = [], speeds = [], hours = {}, wdays = {}, cats = {}, asked = {}, asked7 = {}, wdh = {}, starts = [], storyReplies = {};
  const WD = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
  for (const c of Object.values(cache)) {
    const m = c.m; if (!m.length) continue;
    const firstClient = m.find((x) => !x.biz);
    if (firstClient) { const d = day(firstClient.t); if (d === today) newToday++; if (d >= d7) newWeek++; }
    const last = m[m.length - 1];
    const waitMin = (now - new Date(last.t)) / 60000;
    if (!last.biz && waitMin > 60 && waitMin < 7 * 1440) unanswered.push({ min: waitMin, who: c.who || null, x: (last.x || (last.img ? "📷 фото" : last.p ? "↪️ пост" : "…")).slice(0, 60) });
    for (let i = 0; i < m.length; i++) {
      const x = m[i]; if (x.biz) continue;
      // a conversation START = the client's first message, or her first after 3 days of silence (used to measure stories)
      const prev = m[i - 1];
      if (day(x.t) >= d60 && (!prev || new Date(x.t) - new Date(prev.t) > 72 * 3600000)) starts.push(Math.round(new Date(x.t).getTime() / 60000));
      if (x.s) storyReplies[x.s] = (storyReplies[x.s] || 0) + 1;
      const d = day(x.t);
      const post = x.p || (x.img && vision[x.img] && vision[x.img] !== "none" ? vision[x.img] : null);
      if (post && d >= d30) asked[post] = (asked[post] || 0) + 1;
      if (post && d >= d7) asked7[post] = (asked7[post] || 0) + 1;
      if (d >= d60) { const bt = bakuTime(x.t), w = bt.getUTCDay(), hh = bt.getUTCHours(); (wdh[w] = wdh[w] || {})[hh] = (wdh[w][hh] || 0) + 1; }  // weekday × hour, 60 days
      if (d >= d30) { const bt = bakuTime(x.t); hours[bt.getUTCHours()] = (hours[bt.getUTCHours()] || 0) + 1; wdays[WD[bt.getUTCDay()]] = (wdays[WD[bt.getUTCDay()]] || 0) + 1; }
      if (d >= d7) {
        for (const [name, re] of CATS) if (re.test(x.x)) cats[name] = (cats[name] || 0) + 1;
        if (i === 0 || m[i - 1].biz) { // start of a client turn: time to the next business reply
          const r = m.slice(i + 1).find((y) => y.biz);
          if (r) { const mins = (new Date(r.t) - new Date(x.t)) / 60000; if (mins >= 0 && mins < 48 * 60) speeds.push(mins); }
        }
      }
    }
  }
  speeds.sort((a, b) => a - b);
  return {
    at: now.toISOString(), convs: Object.keys(cache).length, newToday, newWeek,
    unanswered: unanswered.length, oldestWaitMin: unanswered.length ? Math.max(...unanswered.map((u) => u.min)) : 0,
    waitingList: unanswered.sort((a, b) => b.min - a.min).slice(0, 10),
    medianReplyMin: speeds.length ? speeds[Math.floor(speeds.length / 2)] : null, replies: speeds.length,
    hours, wdays, cats, asked, asked7, wdh, starts: starts.sort((a, b) => a - b), storyReplies,
  };
}

const fmtMin = (m) => m == null ? "—" : m < 60 ? `${Math.round(m)} мин` : m < 1440 ? `${(m / 60).toFixed(1).replace(".0", "")} ч` : `${(m / 1440).toFixed(1).replace(".0", "")} дн`;
export const dmTexts = {
  fresh: (s) => `<b>📥 Новые переписки</b>\n\nСегодня: <b>${s.newToday}</b>\nЗа 7 дней: <b>${s.newWeek}</b>`,
  waiting: (s) => {
    const esc = (t) => String(t).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
    const rows = (s.waitingList || []).map((u) => `• ${u.who ? `<a href="https://instagram.com/${u.who}">@${u.who}</a>` : "клиентка"} — ждёт ${fmtMin(u.min)}\n   «${esc(u.x)}»`);
    return `<b>⏳ Без ответа</b>\n\nЖдут ответа больше часа: <b>${s.unanswered}</b>` +
      (s.unanswered ? `\n\n${rows.join("\n")}\n\n<i>Найдите ник в поиске Директа. Каждый неотвеченный вопрос — возможная потерянная бронь.</i>` : " 👍");
  },
  speed: (s) => `<b>⚡ Скорость ответа (7 дней)</b>\n\nОбычно отвечаете через: <b>${fmtMin(s.medianReplyMin)}</b>\n(по ${s.replies} ответам)\n\nЧем быстрее ответ — тем выше шанс брони. Цель: до 15 минут в часы пик.`,
  when: (s) => {
    const top = Object.entries(s.hours).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([h]) => `${String(h).padStart(2, "0")}:00`).join(", ");
    const days = Object.entries(s.wdays).sort((a, b) => b[1] - a[1]).map(([d, n]) => `${d} ${n}`).join(" · ");
    return `<b>⏰ Когда пишут (30 дней)</b>\n\nПиковые часы: <b>${top || "—"}</b>\nПо дням: ${days || "—"}`;
  },
  asks: (s, named = []) => {
    const rows = Object.entries(s.cats).sort((a, b) => b[1] - a[1]);
    const top = named.length ? "<b>Самые запрашиваемые платья (30 дней):</b>\n" + named.map(([n, c]) => `• ${n} — ${c}`).join("\n") + "\n\n" : "";
    return `<b>🔥 Что спрашивают</b>\n\n` + top + "<b>Вопросы (7 дней):</b>\n" + (rows.length ? rows.map(([k, n]) => `${k}: ${n}`).join("\n") : "Пока мало сообщений.") +
      `\n\n<i>Платья — по пересланным постам, ответам на сторис и фото (фото сверяются раз в неделю). Вопросы — по ключевым словам AZ/RU.</i>`;
  },
};

// ---------- reply reminders (checked every 15 min) ----------
// Owner's schedule: remind after 1 h, 3 h, 6 h, 1 day, 2 days, 3 days without a reply, then stop
// (the chat stays listed in "Без ответа"). No pings 00:00–09:00 Baku; a step that falls at night is sent at 09:00.
const STEPS_H = [1, 3, 6, 24, 48, 72];
const QUIET_FROM = 0, QUIET_TO = 9;
const STOP_AFTER_H = 72;
const waitText = (h) => h < 24 ? `${h} ч` : h < 48 ? "1 день" : `${Math.floor(h / 24)} дня`;
export async function replyAlerts(context, sendAll, now = new Date(), test = null) {
  const st = (test && test.st) || botStore(context);
  const hour = (now.getUTCHours() + 4) % 24;
  if (hour >= QUIET_FROM && hour < QUIET_TO) return "quiet hours";
  const j = test && test.convs ? { data: test.convs } : await graph(`${PAGE_ID}/conversations`,
    { platform: "instagram", fields: "participants,messages.limit(1){created_time,from,message,attachments{image_data{url}},shares{link}}", limit: 25 }, "GET", await pageToken());
  const alerted = (await st.get("dm/alerted", { type: "json" })) || {};
  const sent = [];
  for (const c of j.data || []) {
    const m = c.messages && c.messages.data && c.messages.data[0];
    if (!m) continue;
    if (m.from && m.from.id === IG_USER_ID) { for (const k of Object.keys(alerted)) if (k.startsWith(c.id + "@")) delete alerted[k]; continue; } // we replied: stop reminders
    const hours = (now - new Date(m.created_time)) / 3600000;
    if (hours < 1 || hours > STOP_AFTER_H + 24) continue;
    const step = STEPS_H.filter((h) => h <= hours).pop();                             // the latest reminder step reached
    const key = c.id + "@" + m.created_time;                                          // a new client message restarts the count
    if (!step || (alerted[key] || 0) >= step) continue;
    const who = ((c.participants && c.participants.data) || []).map((p) => p.username).find((u) => u && u !== "sakine_couture");
    const snippet = (m.message || (m.attachments ? "📷 фото" : m.shares ? "↪️ пост" : "…")).slice(0, 80).replace(/[&<>]/g, (x) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[x]);
    sent.push(`⏳ ${who ? `<a href="https://instagram.com/${who}">@${who}</a>` : "Клиентка"} ждёт ответа <b>${waitText(Math.floor(hours))}</b>${step === STOP_AFTER_H ? " — последнее напоминание" : ""}\n«${snippet}»`);
    for (const k of Object.keys(alerted)) if (k.startsWith(c.id + "@") && k !== key) delete alerted[k];
    alerted[key] = step;
  }
  for (const k of Object.keys(alerted)) { const t = k.split("@")[1]; if (t && now - new Date(t) > (STOP_AFTER_H + 24) * 3600000) delete alerted[k]; }
  await st.setJSON("dm/alerted", alerted);
  if (sent.length) await sendAll(sent.join("\n\n"));
  return `alerts: ${sent.length}`;
}
