# Sakiné app — technical, business and financial audit (December 2026)

Read-only audit of `index.html` (3,119 lines) and the app's real data (copy without phones/ID photos, 7 Dec 2026).
Nothing was changed. Line numbers refer to `index.html` on `main`.

## 1. How the app is actually used (from the data)

| Feature | Use | Verdict |
|---|---|---|
| Bookings (16), fittings (18), deposits (100% of bookings), payments (27) | daily | **core — works** |
| Dress size / colour / photo | 100% filled | core |
| Dress cost (material + sewing) | 68% (all 14 own dresses) | used |
| Client ID photo on bookings | 38% | partly used |
| Fitting → booking link | 67% | used |
| Booking notes | 12% | rarely |
| Client Instagram on bookings | 6% | rarely |
| **Dress code** | **0%** | **unused** |
| **Client notes / fitting notes** | **0% / 0%** | **unused** |
| **Expenses** | **4 entries in 4 months** | **badly under-used → profit unknown** |
| Cancellations / refunds | 0 | not yet needed |

## 2. Money picture (from the data)

- 16 bookings, 2,450 ₼ booked, average 153 ₼ (100–360 ₼).
- 14 own dresses cost **2,661 ₼**, earned **1,330 ₼**; **3 have paid back** (Розовое новое, Туту синие, Чёрное Розы).
- **14 of 22 dresses never rented** (10 own, 4 partner) — the biggest business lever.
- Partner dresses: 1,120 ₼ revenue, ~380 ₼ owner fees.
- Expenses recorded 650 ₼, but Meta ads alone were ≈ 546 ₼ in Aug–Sep → **profit cannot be measured** until expenses are complete (auto ad-cost import proposed).
- **Ledger mismatch**: on 3 bookings "paid total" is 20 ₼ higher than recorded payments (60 ₼) — caused by the edit form (finding T10).
- **No payments entered for November–December**; 2 December bookings (Айнур, Рена) need corrections (owner doing it).
- **0 of 23 clients returned** — loyalty features of the plan (client card, "bring a friend") not yet in the app.

## 3. Technical findings (verified items marked ✔)

| # | Severity | Finding | Fix | Effort |
|---|---|---|---|---|
| T1 ✔ | High | After a "could not read data" error, **restore from file shows the data but never saves it** (only cloud restore works) | clear the error flag after a valid file restore | S |
| T2 | High | After that error every save fails silently, the app still says "Сохранено" | permanent red banner, block editing, keep a copy of the unreadable data | S |
| T3 ✔ | High | **Returning client's ID photo is broken** (stores "1" instead of the image) | use the real image | S |
| T4 ✔ | High | **Editing a cancelled booking wipes "deposit kept"** — kept money disappears from analytics | merge instead of replace; hide "Изменить" on cancelled | S |
| T5 | High | **Startup silently deletes records** (unconfirmed past bookings with ID photos, 7-day-old "thinking" fittings, orphan payments) | archive instead of delete | M |
| T6 | Med | ID photos of auto-deleted bookings are not really deleted (and keep syncing) | delete after photo storage is open | S |
| T7 | High | **No offline mode**: sw.js / manifest / icon are 404 → no signal = Safari error page | small service worker + manifest + icon (and deploy them) | S–M |
| T8 | Med | Removing the home-screen icon deletes all data on the phone (cloud now protects it) | warning in Settings | S |
| T9 | Med | "Today" is fixed at app start — left open past midnight, lists and payment dates are wrong | refresh date when the app comes back | S |
| T10 | Med | **Lowering price / paid in the edit form records no refund** → payments ≠ paid totals (the 60 ₼ mismatch) | record corrections | S |
| T11 | Med | Partner fee taken from the dress's *current* fee; net profit mixes payment-date and hand-out-date | store fee on each booking | M |
| T12 | Med | Photo save failures are silent | check and alert | S |
| T13 | Med | "Restore from file" has no confirmation; large backups can overflow phone storage | confirm, move photos first | S |
| T14 | Med | Text with quotes (e.g. an Instagram nick) can break buttons / run code | pass IDs only, add security header | S |
| T15 | Med | ID photos kept forever (phone, exports, cloud) | retention rule (e.g. delete N days after return), clean old cloud copies | M |
| T16 | Med | Cancelling a booking that is already handed out frees the dates while the dress is away | cancel only before hand-out | S |
| T17–18 | Med | Slow as photos grow: every action redraws all screens with all photos; all ID photos loaded at start | draw only the open tab; load ID photos on demand | M |
| T20 ✔ | Low | Home → fittings: first row missing its date | one-line fix | S |
| T21 | Low | Empty hand-out date passes validation | guard | S |
| T22 | Low | Dress name shown where the dress code should be | one-line fix | S |
| T23 | Low | ID photos saved small (620 px) — numbers may be hard to read | 1200 px | S |

## 4. Interface / workflow findings

- **Every payment is dated "today"**; partial payments are only possible via a hidden edit field → wrong months in analytics.
- **A booking can only start from a fitting** (~8 taps); walk-ins and DM bookings need a fake fitting.
- **No "which dresses are free on date X" view** (the most common client question).
- Inconsistent words for the same status (Занято / Заняты / В аренде / Бронь / Ожидается); "процент" label for a fixed fee.
- No undo for hand-out / return; "Удалить" next to "Изменить"; expense delete without confirmation.
- Expenses hidden in Аналитика → rarely recorded.
- Small tap targets; long booking form with the Save button only at the bottom.

## 5. Recommended roadmap

**Wave 1 — safety & money correctness (small, test copy first):** T1–T4, T6, T9, T10, T14, T16, T20–T22, archive instead of auto-delete (T5).

**Wave 2 — daily time savers:**
1. Payment sheet: amount (partial allowed) + **real date**; same for deposit and refund.
2. **"Новый заказ" directly** (FAB action sheet: Заказ / Примерка / Расход), fitting optional.
3. **"Свободно на дату"** in Гардероб (answers clients in 2 taps).
4. **Automatic Meta ad costs** as monthly expense lines (pending owner's currency decision).
5. Undo for hand-out / return / delete; unified wording; sticky Save; bigger buttons.

**Wave 3 — robustness & privacy:** offline mode + home-screen icon (T7), speed (T17–18), ID-photo retention and cloud clean-up (T15), storage warning (T8).

Business follow-ups from the data: promote the 14 never-rented dresses (stories/ads already favour requested ones — add a weekly "idle dress" story slot), record all expenses (auto ad costs), add the client card / "bring a friend" (0 returning clients).
