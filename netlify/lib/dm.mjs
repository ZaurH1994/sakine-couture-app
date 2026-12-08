// Instagram DMs: hourly sync into a private cache + statistics for the "Клиентки" menu.
// Read-only: nothing is ever sent to clients.
import { graph, pageToken, PAGE_ID, IG_USER_ID } from "./meta.mjs";
import { botStore, bakuToday, addDays } from "./telegram.mjs";

const KEEP_DAYS = 60, TEXT_MAX = 240, PAGES_PER_RUN = 8;
const bakuTime = (iso) => new Date(new Date(iso).getTime() + 4 * 3600000); // Baku = UTC+4, no DST
const day = (iso) => bakuTime(iso).toISOString().slice(0, 10);

export async function syncDMs(context) {
  const st = botStore(context);
  const cache = (await st.get("dm/convs", { type: "json" })) || {};
  const state = (await st.get("dm/state", { type: "json" })) || {};
  const tok = await pageToken();
  const fields = "updated_time,messages.limit(20){created_time,from,message}";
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
      const msgs = ((c.messages && c.messages.data) || []).map((m) => ({
        t: m.created_time, biz: m.from && m.from.id === IG_USER_ID, x: (m.message || "").slice(0, TEXT_MAX),
      })).sort((a, b) => a.t.localeCompare(b.t));
      const old = cache[c.id] ? cache[c.id].m : [];
      const seen = new Set(old.map((m) => m.t + (m.biz ? 1 : 0)));
      cache[c.id] = { u: c.updated_time, m: old.concat(msgs.filter((m) => !seen.has(m.t + (m.biz ? 1 : 0)))).slice(-60) };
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
  const stats = computeStats(cache);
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

export function computeStats(cache, now = new Date()) {
  const today = bakuToday(now), d7 = addDays(today, -6), d30 = addDays(today, -29);
  let newToday = 0, newWeek = 0;
  const unanswered = [], speeds = [], hours = {}, wdays = {}, cats = {};
  const WD = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
  for (const c of Object.values(cache)) {
    const m = c.m; if (!m.length) continue;
    const firstClient = m.find((x) => !x.biz);
    if (firstClient) { const d = day(firstClient.t); if (d === today) newToday++; if (d >= d7) newWeek++; }
    const last = m[m.length - 1];
    const waitMin = (now - new Date(last.t)) / 60000;
    if (!last.biz && waitMin > 60 && waitMin < 7 * 1440) unanswered.push(waitMin);
    for (let i = 0; i < m.length; i++) {
      const x = m[i]; if (x.biz) continue;
      const d = day(x.t);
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
    unanswered: unanswered.length, oldestWaitMin: unanswered.length ? Math.max(...unanswered) : 0,
    medianReplyMin: speeds.length ? speeds[Math.floor(speeds.length / 2)] : null, replies: speeds.length,
    hours, wdays, cats,
  };
}

const fmtMin = (m) => m == null ? "—" : m < 60 ? `${Math.round(m)} мин` : m < 1440 ? `${(m / 60).toFixed(1).replace(".0", "")} ч` : `${(m / 1440).toFixed(1).replace(".0", "")} дн`;
export const dmTexts = {
  fresh: (s) => `<b>📥 Новые переписки</b>\n\nСегодня: <b>${s.newToday}</b>\nЗа 7 дней: <b>${s.newWeek}</b>`,
  waiting: (s) => `<b>⏳ Без ответа</b>\n\nЖдут ответа больше часа: <b>${s.unanswered}</b>` + (s.unanswered ? `\nДольше всех ждёт: ${fmtMin(s.oldestWaitMin)}\n\nКаждый неотвеченный вопрос — возможная потерянная бронь.` : " 👍"),
  speed: (s) => `<b>⚡ Скорость ответа (7 дней)</b>\n\nОбычно отвечаете через: <b>${fmtMin(s.medianReplyMin)}</b>\n(по ${s.replies} ответам)\n\nЧем быстрее ответ — тем выше шанс брони. Цель: до 15 минут в часы пик.`,
  when: (s) => {
    const top = Object.entries(s.hours).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([h]) => `${String(h).padStart(2, "0")}:00`).join(", ");
    const days = Object.entries(s.wdays).sort((a, b) => b[1] - a[1]).map(([d, n]) => `${d} ${n}`).join(" · ");
    return `<b>⏰ Когда пишут (30 дней)</b>\n\nПиковые часы: <b>${top || "—"}</b>\nПо дням: ${days || "—"}`;
  },
  asks: (s) => {
    const rows = Object.entries(s.cats).sort((a, b) => b[1] - a[1]);
    return `<b>🔥 Что спрашивают (7 дней)</b>\n\n` + (rows.length ? rows.map(([k, n]) => `${k}: ${n}`).join("\n") : "Пока мало сообщений.") +
      `\n\n<i>Подсчёт по ключевым словам (AZ/RU) в сообщениях клиенток.</i>`;
  },
};
