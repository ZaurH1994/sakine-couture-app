# Cloud backup for Sakiné Couture: setup guide

This guide is for the owner. It needs no programming. You do everything in two
places: the **Netlify website** (on a computer or phone browser) and the **app on
the iPhone**.

What you get once it's switched on:

- After every change in the app, a full copy (all records **and all photos,
  including client ID photos**) goes to your own Netlify account automatically,
  in the background.
- No internet? The app waits and sends it when the connection comes back, or the
  next time the app is opened.
- A dated copy is kept **for every day** the app was used (backup history).
- **Settings → Облако** shows when the last copy was made, and lets you
  **restore** the whole app from the cloud (latest copy or any earlier day).
- A separate **read-only analytics key** returns the records **without any photos
  (ID photos included) and without client phone numbers**.
- If the app on the phone ever fails to read its own data, or the phone is empty
  (for example after "Удалить все данные"), it **will not** overwrite the cloud copy.

Your existing data keys (`atelier.v2` and `atelier-photos`) and the site address
stay exactly the same.

---

## Step 1: Make two secret keys

You need **two different** long random passwords. You create them yourself and
nobody else needs to see them (never send them to anyone, including Claude).

1. On the iPhone, open the **Passwords** app (or any password manager you use).
2. Tap **+** to add a new entry. Title: `Sakine sync key`. In the password field
   tap **Strong Password** (or "Suggest password"). Save it.
3. Repeat for a second entry called `Sakine analytics key`, with a **different**
   strong password.

Each key must be at least 16 characters. The suggested strong passwords are fine.

- **Sync key** = full access, including ID photos. It goes **only** into the app on
  your iPhone.
- **Analytics key** = read-only, no photos, no phone numbers. This is the one you
  can give to a reporting tool.

## Step 2: Put the keys into Netlify

1. Go to <https://app.netlify.com> and log in.
2. Click your site **theleylicouture**.
3. In the left menu click **Site configuration**, then **Environment variables**.
4. Click **Add a variable** → **Add a single variable**.
   - **Key**: `SAKINE_SYNC_WRITE_KEY` (type it exactly like this, capital letters
     and underscores).
   - Tick **Contains secret values** if the box is shown.
   - **Scopes**: leave **All scopes** (or at least make sure **Functions** is ticked).
   - **Values**: choose **Same value for all deploy contexts** and paste your
     **sync key**.
   - Click **Create variable**.
5. Click **Add a variable** → **Add a single variable** again:
   - **Key**: `SAKINE_ANALYTICS_KEY`
   - Same options as above, but paste your **analytics key**.
   - Click **Create variable**.

Netlify only picks up new variables on the **next deploy**. That happens by itself
when the change is published (Step 5). If you add or change the keys **later**, go
to **Deploys** → **Trigger deploy** → **Deploy site** to apply them.

Storage (Netlify Blobs) needs no setup; it's part of your Netlify account.

## Step 3: Try it safely on the test copy (optional but recommended)

The pull request on GitHub gets its own **Deploy Preview** link from Netlify
(it looks like `https://deploy-preview-1--theleylicouture.netlify.app`). It's a
separate test copy of the app:

- it has its **own, separate cloud storage**, so nothing you do there can touch the
  real backup;
- it also has its own, empty data on the phone, because it's a different web address.

To try it: open the preview link in **Safari** (not the home-screen icon), go to
**Settings (Настройки) → Облако**, paste the **sync key**, tap
**Подключить облако**, add a made-up dress or booking, and watch the status turn to
**всё в облаке**. Use only invented data there.

## Step 4: Take a fresh backup right before switching

Do this on the iPhone, in the **normal home-screen app**, right before publishing:

1. Open the app → **Настройки** (settings).
2. Tap **Сохранить в файл**.
3. In the share sheet choose **Save to Files** (or send it to yourself in WhatsApp).
   The file is called `sakine-couture-YYYY-MM-DD.json` and contains everything,
   photos included.
4. Check the file is there (Files app → where you saved it, size should be several MB
   if you have photos).

Keep this file. It's your safety net no matter what happens next.

## Step 5: Publish (go live)

1. On GitHub, open the pull request and click **Merge pull request** →
   **Confirm merge**.
2. Netlify publishes it automatically within about a minute. You can watch it in
   Netlify → **Deploys** (the top line turns **Published**).
3. On the iPhone, **fully close the app** (swipe it away) and open it again, so it
   loads the new version.

## Step 6: Enter the key on the iPhone (once)

1. In the app open **Настройки**.
2. Scroll to **Облако**.
3. Paste the **sync key** (from the Passwords app: tap the entry → tap the password →
   **Copy**) into **Ключ синхронизации**.
4. Tap **Подключить облако**.
   - "Ключ не подходит" means the key doesn't match what's in Netlify. Copy it again
     and check Step 2.
   - "Облако ещё не настроено на сервере" means Netlify doesn't have the variables
     yet. Do Step 2, then **Deploys → Trigger deploy → Deploy site**, and try again.
5. The first upload sends all photos, so it can take a few minutes on mobile data.
   Keep the app open until **Состояние** shows **всё в облаке** (green).

From now on nothing else is needed. The status line in Settings always shows when
the last copy was made.

## Restoring

- **Settings → Облако → Восстановить из облака** replaces everything on this phone
  with the latest cloud copy (you'll see the date and counts and have to confirm).
- **Восстановить копию за другой день…** lists the days that have a copy. Type the
  date you want.
- **New or reset iPhone**: open the site in Safari, add it to the home screen, open
  it, Settings → Облако → enter the sync key. Because the phone is empty, the app
  offers to restore right away.
- The old **Восстановить из файла** button still works with files from Step 4.

## Using the analytics key

A reporting tool asks the address `https://theleylicouture.netlify.app/api/analytics`
and sends the analytics key in a header called `x-sakine-key`. For a technical
helper, the test command is:

```bash
curl -H "x-sakine-key: YOUR_ANALYTICS_KEY" https://theleylicouture.netlify.app/api/analytics
```

Add `?date=2026-12-07` to the address for a specific day. The answer contains
dresses, bookings, payments, expenses, fittings and clients, **with no photos at
all, no phone fields, and phone-like numbers in notes replaced by
"[номер скрыт]"**. Photo fields become a simple yes/no (for example
`has_idPhoto: true`). Client names and Instagram handles are still included.

## If something goes wrong after publishing

- **The app looks blank or broken:** Netlify → **Deploys** → click the previous
  deploy (the one before the merge) → **Publish deploy**. The site is back to the old
  version within a minute. Data on the phone is not affected by this.
- **Wrong or leaked key:** change the value in Netlify (Step 2), trigger a deploy,
  then enter the new sync key on the phone (Settings → Облако → "Отключить облако"
  → enter the new key).
- **See what's stored:** Netlify → your site → **Blobs**. The real data is in the
  store `sakine-cloud`; test copies use `sakine-cloud-preview`.
