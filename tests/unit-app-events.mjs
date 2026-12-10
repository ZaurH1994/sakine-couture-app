// The app runs under a strict security rule (CSP: no code inside the page). Checks that
//  - index.html has no inline script and no onclick/onchange/oninput,
//  - every data-on-* label used in index.html / app.js has its action in app.js (ON list), and every action is used.
//   node tests/unit-app-events.mjs
import { readFileSync } from "node:fs";
const root = new URL("..", import.meta.url).pathname;
const html = readFileSync(root + "index.html", "utf8"), js = readFileSync(root + "app.js", "utf8");
let failed = 0;
const check = (name, ok, info) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? "  — " + info : ""}`); if (!ok) failed++; };

const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/g)].length;
check("index.html: no inline <script>", inlineScripts === 0, inlineScripts + " found");
const inlineHandlers = [...(html + js).matchAll(/\bon[a-z]+\s*=\s*["'`]/g)].map((m) => m[0].trim());
check("no inline on…= handlers in index.html / app.js", inlineHandlers.length === 0, inlineHandlers.slice(0, 5).join(" "));
check("index.html loads app.js", /<script src="app.js"><\/script>/.test(html));

const start = js.indexOf("const ON = {"), end = js.indexOf("\n};", start);
const defined = new Set([...js.slice(start, end).matchAll(/^\s+("(?:[^"\\]|\\.)*"): function\(event, a0, a1\)\{ (.*) \},?$/gm)]
  .map((m) => { if (JSON.parse(m[1]) !== m[2]) check("action body equals its label", false, m[1]); return JSON.parse(m[1]); }));
const used = new Set([...(html + js.slice(0, start)).matchAll(/data-on-(?:click|change|input)="([^"]*)"/g)].map((m) => m[1]));
const missing = [...used].filter((k) => !defined.has(k)), unused = [...defined].filter((k) => !used.has(k));
check("every label has its action", missing.length === 0, missing.join(" | "));
check("every action is used", unused.length === 0, unused.join(" | "));
check("actions found", defined.size > 100 && used.size > 100, `${defined.size} actions, ${used.size} labels`);
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);
