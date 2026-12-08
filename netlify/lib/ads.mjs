// Automatic ad management for Sakiné Couture (Meta Marketing API).
// Principles agreed with the owner:
// - one Instagram "messages to Direct" campaign, managed fully automatically (no questions to the owner);
// - hard monthly limit (default $260), changeable by the owner in Telegram; spending paced towards strong days;
// - winners stay as long as they win; clear losers are paused and replaced by the next most-requested posts;
// - new posts and posts the owner asks for are tested with ~15% of the budget and kept only if they win;
// - seasonal stop/resume (Ramadan, Məhərrəmlik) only on the owner's choice in Telegram.
import { graph, IG_USER_ID, PAGE_ID } from "./meta.mjs";
import { botStore, bakuToday, addDays, getPeople, send, tg, human } from "./telegram.mjs";
import { loadCandidates, scorePost, demandMap } from "./stories.mjs";

export const AD_ACCOUNT = "act_595503193240347";
export const MSG = "onsite_conversion.messaging_conversation_started_7d";
export const DEFAULT_CAP = 260;
const MAX_ACTIVE = 4, TEST_SHARE = 0.15, TEST_DAYS = 5, MIN_DAILY = 3;
// Spend weights by weekday (Sun..Sat), from when clients write most (Fri, Sat, Mon).
const WEIGHT = { 0: 1.0, 1: 1.25, 2: 0.85, 3: 0.85, 4: 1.0, 5: 1.25, 6: 1.25 };
const num = (x) => parseFloat(x) || 0;
const wd = (iso) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10))).getUTCDay();
export const isBlockedCreate = (e) => /development mode|does not have the capability|must be in public/i.test(String(e && e.message));
export const conv = (row) => num(((row && row.actions) || []).find((a) => a.action_type === MSG)?.value);

// ---------- settings & log ----------
export async function getSettings(st) {
  return { monthlyCap: DEFAULT_CAP, ...((await st.get("ads/settings", { type: "json" })) || {}) };
}
export async function saveSettings(st, patch) {
  const s = { ...(await getSettings(st)), ...patch };
  await st.setJSON("ads/settings", s);
  return s;
}
export async function log(st, text) {
  const L = (await st.get("ads/log", { type: "json" })) || [];
  L.push({ at: new Date().toISOString(), day: bakuToday(), text });
  await st.setJSON("ads/log", L.slice(-200));
}

// ---------- budget pacing ----------
export function monthEnd(iso) {
  const [y, m] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
// Today's budget = what is left this month, shared over the remaining days by weekday weight.
export function plannedDaily(cap, spent, today, blocked = () => false) {
  const left = Math.max(0, cap - spent);
  let sum = 0;
  for (let d = today; d <= monthEnd(today); d = addDays(d, 1)) if (!blocked(d)) sum += WEIGHT[wd(d)];
  if (!sum || blocked(today)) return 0;
  let daily = (left * WEIGHT[wd(today)]) / sum;
  if (daily < MIN_DAILY) daily = left >= MIN_DAILY ? MIN_DAILY : 0;
  return Math.floor(daily * 100) / 100;
}
export async function monthSpend() {
  const j = await graph(`${AD_ACCOUNT}/insights`, { fields: "spend", date_preset: "this_month" });
  return num(j.data && j.data[0] && j.data[0].spend);
}

// ---------- seasons ----------
// ads/season = { events: [{ name, start, end, source }] } — kept current by a monthly check of official dates.
export async function seasonState(st) {
  const s = (await st.get("ads/season", { type: "json" })) || { events: [] };
  const sched = (await st.get("ads/season-schedule", { type: "json" })) || {}; // { pauseOn, resumeOn, event, asked: {} }
  return { ...s, sched };
}
const inPause = (sched, d) => sched.pauseOn && d >= sched.pauseOn && (!sched.resumeOn || d < sched.resumeOn);

export async function seasonPrompts(context) {
  const st = botStore(context), today = bakuToday(), S = await seasonState(st), sched = S.sched, people = await getPeople(st);
  sched.asked = sched.asked || {};
  for (const ev of S.events || []) {
    const id = `${ev.name}-${ev.start}`;
    const toStart = (Date.parse(ev.start) - Date.parse(today)) / 86400000;
    const toEnd = (Date.parse(ev.end) - Date.parse(today)) / 86400000;
    if (toStart <= 21 && toStart >= 0 && !sched.asked[id + ":stop"]) {
      const opts = [-7, -3, -1, 0].map((k) => addDays(ev.start, k)).filter((d) => d >= today);
      const kb = [opts.map((d) => ({ text: human(d), callback_data: `season:pause:${d}:${id}` })), [{ text: "Не останавливать", callback_data: `season:skip:${id}` }]];
      for (const p of people) { try { await send(p.chat_id, `🌙 <b>${ev.name}</b> — с ${human(ev.start)} по ${human(ev.end)}.\nСвадеб в это время почти нет. С какого дня остановить рекламу?`, { reply_markup: { inline_keyboard: kb } }); } catch {} }
      sched.asked[id + ":stop"] = today;
    }
    if (inPause(sched, today) && sched.event === id && toEnd <= 14 && toEnd >= -14 && !sched.asked[id + ":resume"]) {
      const opts = [0, 3, 7, 14].map((k) => addDays(ev.end, k - 14)).concat([ev.end, addDays(ev.end, 3)]).filter((d) => d >= today);
      const uniq = [...new Set([today, ...opts])].slice(0, 5);
      const kb = [uniq.slice(0, 3).map((d) => ({ text: d === today ? "Сегодня" : human(d), callback_data: `season:resume:${d}:${id}` })),
        uniq.slice(3).map((d) => ({ text: human(d), callback_data: `season:resume:${d}:${id}` }))].filter((r) => r.length);
      for (const p of people) { try { await send(p.chat_id, `🌙 <b>${ev.name}</b> заканчивается ${human(ev.end)}. Когда возобновить рекламу?`, { reply_markup: { inline_keyboard: kb } }); } catch {} }
      sched.asked[id + ":resume"] = today;
    }
  }
  await st.setJSON("ads/season-schedule", sched);
}
export async function seasonAnswer(context, data) {
  const st = botStore(context), m = /^season:(pause|resume|skip):(?:(\d{4}-\d{2}-\d{2}):)?(.+)$/.exec(data || "");
  if (!m) return "";
  const sched = (await st.get("ads/season-schedule", { type: "json" })) || { asked: {} };
  const [, kind, date, id] = m;
  if (kind === "skip") { await log(st, `Сезонная пауза (${id}) отменена владельцем`); return "Реклама не будет остановлена"; }
  if (kind === "pause") { sched.pauseOn = date; sched.resumeOn = null; sched.event = id; await log(st, `Пауза рекламы назначена с ${date}`); }
  if (kind === "resume") { sched.resumeOn = date; await log(st, `Возобновление рекламы назначено на ${date}`); }
  await st.setJSON("ads/season-schedule", sched);
  return kind === "pause" ? `Остановлю с ${human(date)}` : `Возобновлю ${human(date)}`;
}

// ---------- reading performance ----------
export async function adsPerformance(campaignId, since, until) {
  const j = await graph(`${campaignId}/insights`, {
    fields: "ad_id,ad_name,adset_id,spend,impressions,reach,frequency,actions", level: "ad",
    time_range: JSON.stringify({ since, until }), limit: 100,
  });
  return (j.data || []).map((r) => ({ id: r.ad_id, name: r.ad_name, adset: r.adset_id, spend: num(r.spend), conv: conv(r), freq: num(r.frequency), reach: num(r.reach) }));
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };

// ---------- the daily manager ----------
// creator: { createAd(adsetId, post) -> adId, setStatus(id, status), setDailyBudget(adsetId, usd) } — Meta write calls.
export async function manage(context, creator, { dry = false } = {}) {
  const st = botStore(context), today = bakuToday(), S = await getSettings(st), changes = [];
  if (!S.campaignId || !S.adsetId) return { skipped: "no campaign yet" };
  const season = (await st.get("ads/season-schedule", { type: "json" })) || {};
  const blocked = (d) => inPause(season, d);
  const manual = !!S.paused;

  // 1) on/off: owner's pause, seasonal pause, monthly limit reached
  const spent = await monthSpend();
  const shouldRun = !manual && !blocked(today) && spent < S.monthlyCap - 0.5;
  const camp = await graph(S.campaignId, { fields: "status" });
  if (shouldRun && camp.status !== "ACTIVE") { if (!dry) await creator.setStatus(S.campaignId, "ACTIVE"); changes.push("Кампания включена"); }
  if (!shouldRun && camp.status === "ACTIVE") {
    if (!dry) await creator.setStatus(S.campaignId, "PAUSED");
    changes.push(manual ? "Кампания на паузе (владелец)" : blocked(today) ? "Кампания на сезонной паузе" : `Месячный лимит $${S.monthlyCap} исчерпан — пауза до 1-го числа`);
  }

  // Meta-enforced cap = what this campaign has spent in total + what is left this month
  if (!dry && creator.setSpendCap) {
    try {
      const cl = await graph(`${S.campaignId}/insights`, { fields: "spend", date_preset: "maximum" });
      const life = num(cl.data && cl.data[0] && cl.data[0].spend);
      await creator.setSpendCap(S.campaignId, life + Math.max(0, S.monthlyCap - spent));
    } catch (e) { changes.push("⚠️ лимит в Meta не обновлён: " + String(e.message).slice(0, 80)); }
  }

  // 2) budget for today
  const daily = shouldRun ? plannedDaily(S.monthlyCap, spent, today, blocked) : 0;
  // tests run inside the main ad set when there is no separate test ad set
  const testOn = !!S.testAdsetId && S.testAdsetId !== S.adsetId && (S.tests || []).some((t) => t.status === "testing");
  const mainBudget = Math.max(MIN_DAILY, Math.round(daily * (testOn ? 1 - TEST_SHARE : 1) * 100) / 100);
  if (shouldRun && daily > 0) {
    if (!dry) await creator.setDailyBudget(S.adsetId, mainBudget);
    if (testOn && !dry) await creator.setDailyBudget(S.testAdsetId, Math.max(1, Math.round(daily * TEST_SHARE * 100) / 100));
  }

  // 3) judge ads over the last 7 days: keep winners, pause clear losers
  const perf = await adsPerformance(S.campaignId, addDays(today, -7), addDays(today, -1));
  const main = perf.filter((p) => p.adset === S.adsetId);
  const cpcs = main.filter((p) => p.conv >= 3).map((p) => p.spend / p.conv);
  const med = median(cpcs) || 1.0;
  const active = new Set(S.activeAds || []);
  try {
    const live = await graph(`${S.adsetId}/ads`, { fields: "id,name,status,creative{effective_instagram_media_id}", limit: 100 });
    for (const a of live.data || []) {
      if (a.status === "ACTIVE" && !active.has(a.id)) {
        active.add(a.id);
        const mid = a.creative && a.creative.effective_instagram_media_id;
        if (mid) (S.adPosts = S.adPosts || {})[a.id] = mid;
        changes.push(`Подключено объявление «${a.name}»`);
      }
      if (a.status !== "ACTIVE") active.delete(a.id);
    }
  } catch {}
  for (const p of main) {
    if (!active.has(p.id)) continue;
    const cpc = p.conv ? p.spend / p.conv : Infinity;
    const loser = p.spend >= 10 && (p.conv === 0 || cpc > Math.max(2, 1.8 * med));
    const tired = p.freq > 3.5 && cpc > 1.5 * med && p.spend >= 10;
    if (loser || tired) {
      if (!dry) await creator.setStatus(p.id, "PAUSED");
      active.delete(p.id);
      S.retired = [...(S.retired || []), (S.adPosts || {})[p.id] || p.name];
      changes.push(`Остановлено «${p.name}»: ${p.conv ? "$" + cpc.toFixed(2) + " за переписку" : "нет переписок"} при $${p.spend.toFixed(2)}`);
    }
  }

  // 4) finish tests: a test that beats the median moves into the main set
  for (const t of S.tests || []) {
    if (t.status !== "testing" || addDays(t.started, TEST_DAYS) > today) continue;
    const r = perf.find((p) => p.id === t.adId) || { spend: 0, conv: 0 };
    const cpc = r.conv ? r.spend / r.conv : Infinity;
    if (!dry) await creator.setStatus(t.adId, "PAUSED");
    if (cpc <= med * 1.1 && r.conv >= 2) {
      t.status = "won";
      if (!dry) { try { const id = await creator.createAd(S.adsetId, { id: t.post, name: t.name }); active.add(id); (S.adPosts = S.adPosts || {})[id] = t.post; } catch (e) { changes.push("⚠️ " + String(e.message).slice(0, 80)); } }
      changes.push(`Тест «${t.name}» выиграл ($${cpc.toFixed(2)}) — добавлен в основную рекламу`);
    } else { t.status = "lost"; changes.push(`Тест «${t.name}» не лучше текущих — остановлен`); }
  }

  // 5) fill free places with the next most-requested / strongest posts; start tests for new posts and owner requests
  const tags = (await st.get("tags", { type: "json" })) || {};
  const demand = demandMap((await st.get("dm/stats", { type: "json" })) || {}, tags);
  const used = new Set([...Object.values(S.adPosts || {}), ...(S.retired || []), ...(S.tests || []).map((t) => t.post)]);
  const posts = await loadCandidates(today);
  const orgMax = Math.max(1, ...posts.map(scorePost));
  const rank = (p) => 0.6 * (demand[p.id] || 0) + 0.4 * scorePost(p) / orgMax;
  const fresh = posts.filter((p) => !used.has(p.id)).sort((a, b) => rank(b) - rank(a));
  let created = 0; // at most 2 new ads per run, so a run always finishes within Netlify's time limit
  while (active.size < MAX_ACTIVE && fresh.length && shouldRun && created < 2) {
    created++;
    const p = fresh.shift();
    if (!dry) {
      try { const id = await creator.createAd(S.adsetId, { id: p.id, name: `Пост ${p.ts.slice(0, 10)}` }); active.add(id); (S.adPosts = S.adPosts || {})[id] = p.id; }
      catch (e) {
        if (isBlockedCreate(e)) { S.creationBlocked = true; S.wanted = p.id; break; }  // app not Live yet: ask for a manual ad, try nothing else
        S.retired = [...(S.retired || []), p.id]; continue;                           // not allowed as an ad (e.g. music rights): skip for good
      }
    }
    changes.push(`Добавлено объявление: пост от ${human(p.ts.slice(0, 10))}`);
  }
  const requests = (await st.get("ads/requests", { type: "json" })) || [];
  const newPosts = posts.filter((p) => !used.has(p.id) && p.ts.slice(0, 10) >= addDays(today, -14) && scorePost(p) >= median(posts.map(scorePost)));
  const toTest = [...requests.map((r) => r.post), ...newPosts.map((p) => p.id)].filter((id, i, a) => a.indexOf(id) === i && !used.has(id)).slice(0, 2);
  if (toTest.length && shouldRun && S.testAdsetId) {
    for (const post of toTest) {
      const name = `Тест ${post.slice(-4)}`;
      if (!dry) {
        try { const adId = await creator.createAd(S.testAdsetId, { id: post, name }); (S.tests = S.tests || []).push({ post, adId, name, started: today, status: "testing" }); }
        catch (e) {
          if (isBlockedCreate(e)) { S.creationBlocked = true; S.wanted = S.wanted || post; break; }
          (S.tests = S.tests || []).push({ post, name, started: today, status: "lost", note: "не допущен Meta" }); continue;
        }
      }
      changes.push(`Начат тест поста (${requests.some((r) => r.post === post) ? "по просьбе" : "новый пост"})`);
    }
    if (!dry) await st.setJSON("ads/requests", requests.filter((r) => !toTest.includes(r.post)));
  }

  // until the app is Live: once a week, ask in Telegram to add the next best post as an ad by hand
  if (!dry && S.creationBlocked && S.wanted && (!S.askedWantedOn || S.askedWantedOn <= addDays(today, -7)) && active.size < MAX_ACTIVE) {
    const p = posts.find((x) => x.id === S.wanted);
    if (p) {
      const text = `📣 Для рекламы нужен ещё один пост (в рекламе сейчас ${active.size} из ${MAX_ACTIVE}).\n\nДобавьте как объявление этот ${p.kind === "VIDEO" ? "рилс" : "пост"} от ${human(p.ts.slice(0, 10))}: ${p.permalink}\n\nAds Manager → кампания «Sakiné · Директ · Баку (авто)» → группа «Основная — женщины Баку» → + Создать объявление → «Использовать существующую публикацию» → этот пост → кнопка «Отправить сообщение» → Опубликовать.\n\n(Это нужно только пока Meta-приложение не опубликовано.)`;
      for (const person of await getPeople(st)) { try { await send(person.chat_id, text); } catch {} }
      S.askedWantedOn = today;
    }
  }
  if (!dry) {
    await saveSettings(st, { activeAds: [...active], retired: S.retired || [], tests: S.tests || [], adPosts: S.adPosts || {}, lastRun: today, lastDaily: daily,
      creationBlocked: !!S.creationBlocked, wanted: S.wanted || null, askedWantedOn: S.askedWantedOn || null });
    for (const c of changes) await log(st, c);
  }
  return { spent, daily, mainBudget, changes };
}

// ---------- hourly guard: never cross the monthly limit ----------
export async function guard(context, creator) {
  const st = botStore(context), S = await getSettings(st);
  if (!S.campaignId) return "no campaign";
  const spent = await monthSpend();
  if (spent >= S.monthlyCap - 0.5) {
    const c = await graph(S.campaignId, { fields: "status" });
    if (c.status === "ACTIVE") { await creator.setStatus(S.campaignId, "PAUSED"); await log(st, `Лимит $${S.monthlyCap} достигнут ($${spent.toFixed(2)}) — пауза до 1-го числа`); }
    return "paused at limit";
  }
  return `ok $${spent.toFixed(2)} / $${S.monthlyCap}`;
}

// ---------- report for Telegram ----------
export async function report(context) {
  const st = botStore(context), S = await getSettings(st), today = bakuToday();
  const ins = async (preset) => { const j = await graph(`${AD_ACCOUNT}/insights`, { fields: "spend,reach,frequency,actions", date_preset: preset }); return (j.data && j.data[0]) || {}; };
  const [t, w, pw, m] = await Promise.all([ins("today"), ins("last_7d"),
    graph(`${AD_ACCOUNT}/insights`, { fields: "spend,actions", time_range: JSON.stringify({ since: addDays(today, -14), until: addDays(today, -8) }) }).then((j) => (j.data && j.data[0]) || {}),
    ins("this_month")]);
  const cw = conv(w), cpw = conv(pw), cpc = cw ? num(w.spend) / cw : null, cpcPrev = cpw ? num(pw.spend) / cpw : null;
  const arrow = cpc != null && cpcPrev != null ? (cpc < cpcPrev ? " ▼ лучше" : cpc > cpcPrev ? " ▲ дороже" : "") : "";
  const L = ["<b>📈 Отчёт по рекламе</b>", ""];
  L.push(`💵 Потрачено: сегодня $${num(t.spend).toFixed(2)} · 7 дней $${num(w.spend).toFixed(2)} · месяц <b>$${num(m.spend).toFixed(2)}</b> из $${S.monthlyCap}`);
  L.push(`💬 Переписок за 7 дней: <b>${cw}</b>${cpc != null ? ` · <b>$${cpc.toFixed(2)}</b> за переписку${arrow}` : ""}`);
  L.push(`👀 Охват 7 дней: ${num(w.reach)} · частота ${num(w.frequency).toFixed(1)}`);
  if (S.campaignId) {
    try {
      const perf = await adsPerformance(S.campaignId, addDays(today, -7), addDays(today, -1));
      const best = perf.filter((p) => p.conv).sort((a, b) => a.spend / a.conv - b.spend / b.conv)[0];
      if (best) L.push(`🏆 Лучшее объявление: «${best.name}» — $${(best.spend / best.conv).toFixed(2)} за переписку`);
    } catch {}
  }
  try {
    const { loadLatest } = await import("./telegram.mjs");
    const doc = await loadLatest(context);
    const mo = today.slice(0, 7);
    const b = ((doc && doc.records.bookings) || []).filter((x) => x.status !== "cancelled" && (x.dateOut || "").startsWith(mo)).length;
    if (b) L.push(`👗 Броней в этом месяце: ${b} · реклама на бронь ≈ $${(num(m.spend) / b).toFixed(2)}`);
  } catch {}
  const logs = ((await st.get("ads/log", { type: "json" })) || []).filter((x) => x.day >= addDays(today, -7)).slice(-5);
  if (logs.length) L.push("", "<b>Что система изменила за неделю:</b>", ...logs.map((x) => `• ${x.text}`));
  if (S.paused) L.push("", "⏸ Реклама на паузе (вручную).");
  return L.join("\n");
}
