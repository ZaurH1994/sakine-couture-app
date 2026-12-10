# sakine-couture-app

Sakiné Couture: the booking app (`index.html` = the page, `app.js` = its code) and its private server parts on Netlify.

| Part | Where |
|---|---|
| Booking app (used on the iPhone) | `index.html` (page) + `app.js` (code) |
| Cloud backup and restore, analytics without photos and phones | `netlify/functions/sync-*.mjs`, `analytics.mjs` |
| Telegram bot (owner only) | `netlify/functions/tg-*.mjs`, `netlify/lib/telegram.mjs` |
| Owner instructions | `SETUP.md` |
| Marketing setup log and ads analysis | `docs/` |

Only the app (`index.html`, `app.js`, `favicon.ico`, the files in `public/`) is published (see `netlify.toml`).

The app runs under a strict security rule (CSP, the same as the ZeStudio server): no code inside the page. Buttons carry
`data-on-click="…"` labels whose actions are listed in `app.js` (`const ON`). `node tests/unit-app-events.mjs` checks both sides match.
Keys and tokens live only in Netlify environment variables, never in this repository.
