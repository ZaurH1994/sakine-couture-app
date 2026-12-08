# sakine-couture-app

Sakiné Couture: the booking app (single file `index.html`) and its private server parts on Netlify.

| Part | Where |
|---|---|
| Booking app (used on the iPhone) | `index.html` |
| Cloud backup and restore, analytics without photos and phones | `netlify/functions/sync-*.mjs`, `analytics.mjs` |
| Telegram bot (owner only) | `netlify/functions/tg-*.mjs`, `netlify/lib/telegram.mjs` |
| Owner instructions | `SETUP.md` |
| Marketing setup log and ads analysis | `docs/` |

Only `index.html` and `favicon.ico` are published as web pages (see `netlify.toml`).
Keys and tokens live only in Netlify environment variables, never in this repository.
