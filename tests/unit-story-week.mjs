// Week planning of stories: best posts into the strongest day-hours. Run: node tests/unit-story-week.mjs
import assert from "node:assert/strict";
const { assignWeek, dayWeights, risingPosts } = await import("../netlify/lib/stories.mjs");
const today = "2026-12-14";                                     // Monday
const W = { "2026-12-14": 1.2, "2026-12-15": 0.8, "2026-12-16": 0.8, "2026-12-17": 1.0, "2026-12-18": 1.2, "2026-12-19": 1.25, "2026-12-20": 1.0 };
const days = Object.entries(W).map(([date, weight]) => ({ date, weight,
  slots: (weight >= 1.2 ? ["11:00", "14:00", "17:00", "21:00", "23:15"] : weight >= 1 ? ["11:00", "17:00", "21:00", "23:15"] : ["12:00", "17:00", "22:00"])
    .map((time) => ({ time, s: time >= "21" ? 1 : time >= "17" ? 0.7 : 0.4 })) }));
const ranked = Array.from({ length: 40 }, (_, i) => ({ id: "P" + i, kind: i % 2 ? "VIDEO" : "IMAGE", dress: "D" + (i % 12), score: 1 - i / 40 }));
const shown = Object.fromEntries(ranked.slice(0, 30).map((p) => [p.id, { n: 1 }]));   // P30..P39 never shown as a story
const week = assignWeek(days, ranked, { history: [], bad: [], today, shown });
const strongest = [...week].filter((x) => !x.explore).sort((a, b) => b.strength - a.strength)[0];
assert.equal(strongest.post.id, "P0"); assert.equal(strongest.date, "2026-12-19");
console.log("✓ the best post goes to the strongest slot of the week:", strongest.date, strongest.time);
const weakDay = week.filter((x) => x.date === "2026-12-15" && !x.explore).map((x) => +x.post.id.slice(1));
assert.ok(Math.min(...weakDay) > 5, "no top-5 post on the weak Tuesday");
console.log("✓ weak Tuesday gets lower-ranked posts, not the top ones:", weakDay.map((n) => "P" + n).join(", "));
const ex = week.filter((x) => x.explore);
assert.equal(ex.length, 7); assert.ok(ex.every((x) => +x.post.id.slice(1) >= 30));
console.log("✓ one slot a day for a post never shown as a story:", ex.map((x) => x.post.id).join(", "));
for (const d of Object.keys(W)) {
  const ps = week.filter((x) => x.date === d && x.post), dr = ps.map((x) => x.post.dress);
  assert.equal(new Set(dr).size, dr.length, "a dress at most once a day");
  const v = ps.filter((x) => x.post.kind === "VIDEO").length; assert.ok(v <= Math.ceil(ps.length * 0.6) && ps.length - v <= Math.ceil(ps.length * 0.6));
}
const per = {}; week.forEach((x) => x.post && (per[x.post.dress] = (per[x.post.dress] || 0) + 1));
assert.ok(Object.values(per).every((n) => n <= 3)); assert.equal(new Set(week.map((x) => x.post.id)).size, week.length);
console.log("✓ rules: a post once, a dress once a day and ≤3 a week, a format ≤60% of a day");
const dw = dayWeights({ wdh: { 1: { 21: 40 }, 2: { 21: 10 }, 6: { 21: 50 } } });
assert.ok(dw[6] > dw[2] && dw[1] > dw[2]); console.log("✓ day strength follows DMs:", Object.values(dw).map((x) => x.toFixed(2)).join(" "));

// step-up: a low-ranked post whose dress clients suddenly ask about gets a strong slot as a test
const rising = risingPosts({ asked: { P35: 4 }, asked7: { P35: 4 } }, {}, {});
assert.ok(rising.has("P35"));
const flat = risingPosts({ asked: { P2: 30 }, asked7: { P2: 7 } }, {}, {});
assert.ok(!flat.has("P2"), "steady demand is not 'rising'");
const w2 = assignWeek(days, ranked, { history: [], bad: [], today, shown, rising });
const t = w2.find((x) => x.test === "step-up");
assert.ok(t && t.post.id === "P35");
const dayStr = w2.filter((x) => x.date === t.date).sort((a, b) => b.strength - a.strength).map((x) => x.time);
assert.equal(dayStr.indexOf(t.time), 1, "the 2nd-strongest slot of its day");
console.log("✓ rising interest (P35: 4 questions this week, none before) → step-up test in a strong slot:", t.date, t.time);
const w3 = assignWeek(days, ranked, { history: [], bad: [], today, shown, rising, tiers: { P35: { date: "2026-12-12", result: "fail" } } });
assert.ok(!w3.some((x) => x.test === "step-up" && x.post.id === "P35"));
console.log("✓ a post tested in the last 7 days is not tested again");
