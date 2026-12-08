// Weekday-specific story hours. Run: node tests/unit-story-weekday.mjs
import assert from "node:assert/strict";
const { weekdayDm, weekdayReach, scoreHours, pickSlots } = await import("../netlify/lib/stories.mjs");
const all = { 11: 130, 12: 115, 17: 120, 21: 140, 22: 157, 23: 134 };
// Saturday clients write mostly at 14 and 15 (strong evidence) → Saturday plan moves there
const sat = { 14: 90, 15: 80, 22: 20 };
const satTimes = pickSlots(scoreHours({ dm: weekdayDm(all, sat) }), 3);
assert.ok(satTimes.includes("14:00"), "Saturday should use 14:00: " + satTimes);
// a weekday with almost no data behaves like the all-days pattern
const thin = { 14: 1 };
const thinTimes = pickSlots(scoreHours({ dm: weekdayDm(all, thin) }), 3);
assert.deepEqual(thinTimes, pickSlots(scoreHours({ dm: all }), 3));
// story reach of a weekday is pulled towards the all-days average until it has its own evidence
const r = weekdayReach({ 22: { sum: 1000, n: 10 } }, { 22: { sum: 500, n: 1 } });
assert.ok(Math.abs(r[22].sum / r[22].n - 200) < 1);  // (500 + 3×100) / 4 = 200
console.log("✓ Saturday:", satTimes.join(", "), "· thin weekday = all-days pattern:", thinTimes.join(", "), "· reach shrinkage ok");
