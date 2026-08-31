# Studio booking template (hair / nails / barber)

A single-page site (`/public/index.html`) plus a small Node backend
(`/server`) that:

- shows a live calendar of open slots, shared across every visitor
- stops the same slot being booked twice
- sends a WhatsApp confirmation to the **client** and a new-booking
  alert to the **studio owner**, automatically, via the official
  WhatsApp Business Cloud API

```
studio-booking-app/
  public/
    index.html        ← the whole website (edit CONFIG near the bottom for copy/branding)
  server/
    server.js          ← Express API: schedule, availability, bookings, WhatsApp sending
    config.json         ← business name + opening hours + slot length (not secret)
    package.json
    .env.example         ← copy to .env and fill in your WhatsApp credentials
    data/bookings.json     ← where confirmed bookings are stored (auto-updated)
```

## 1. Run it locally

No `npm install` needed — the server only uses Node's built-ins.

```bash
cd server
cp .env.example .env      # then edit .env, see step 2 below
npm start                  # same as: node server.js
```

Open **http://localhost:3000** — the server serves the frontend and
the API from the same port, so there's nothing else to run.

## 2. Set up the WhatsApp Business Cloud API (Meta)

This uses Meta's official API, not a paid third-party wrapper, but it
does require a Meta developer account and (eventually) business
verification to send to non-test numbers.

1. Go to [developers.facebook.com](https://developers.facebook.com) →
   **My Apps** → **Create App** → choose **Business**.
2. Add the **WhatsApp** product to the app.
3. In **WhatsApp → API Setup** you'll see:
   - a **temporary access token** (works for ~24 hours — fine for
     testing, replace with a permanent token before going live)
   - a **Phone Number ID** for the test number Meta gives you
4. Put both into `server/.env`:
   ```
   WHATSAPP_TOKEN=...
   WHATSAPP_PHONE_NUMBER_ID=...
   ```
5. While on the free test number, Meta only lets you message numbers
   you've added under **API Setup → To** as verified testers — add
   your own phone and the owner's phone there while testing.
6. To message *any* client, not just verified testers, you need to
   attach a real business WhatsApp number, which requires **Meta
   business verification** (a short review process) — see
   **WhatsApp → Setup → Phone Numbers** to add and verify one.

### The 24-hour window (read this before it surprises you)

Meta only allows plain free-text messages (what this template sends)
to someone who has messaged your business number within the last 24
hours. A client booking for the *first* time usually hasn't — so
Meta can reject that message.

For reliable first-contact confirmations, create an **approved
message template** in **WhatsApp Manager → Message Templates**
(e.g. a simple "Your appointment for {{1}} on {{2}} at {{3}} is
confirmed" template) and send it with `type: "template"` instead of
`type: "text"`. `server/server.js` has a commented example of the
exact payload shape right under `sendWhatsAppMessage()` — swap it in
once your template is approved (approval is usually within minutes to
a few hours).

The client's own outreach isn't affected by this: once they've
messaged the studio's WhatsApp number once (e.g. via the WhatsApp
button elsewhere on the site), the 24-hour window opens and free-text
replies work normally.

## 3. Configure the business

- **Opening hours, slot length, how many days ahead to show, ticket
  numbering** → `server/config.json`
- **Owner's WhatsApp number for booking alerts** → `OWNER_WHATSAPP_NUMBER`
  in `server/.env`
- **Everything else** (business name, hero copy, services & prices,
  gallery photos, address, contact links, Instagram) → the `CONFIG`
  object near the bottom of `public/index.html`, same as before

## 4. Deploying

Any Node host works (Render, Railway, Fly.io, a small VPS, etc.) since
it's a single Express process serving both the API and the static
frontend:

- Deploy the whole `studio-booking-app` folder, run `npm install` and
  `npm start` inside `/server`
- Set `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` and
  `OWNER_WHATSAPP_NUMBER` as environment variables on the host (don't
  commit `.env`)
- `server/data/bookings.json` needs to live on **persistent** disk —
  some serverless/container platforms wipe the filesystem on every
  deploy or restart. If your host does that, swap the
  `loadJson`/`saveBookings` calls in `server.js` for a real database
  (e.g. Postgres, SQLite on a mounted volume) — the rest of the API
  logic stays the same.

## Notes & limits

- **Bookings are stored in a flat JSON file** with a simple write
  queue to avoid double-booking a slot — fine for a single studio's
  traffic, but swap in a real database if you expect heavy concurrent
  load.
- **Slot length is fixed** (`slotIntervalMinutes` in `config.json`)
  rather than varying per service. For per-service durations, you'd
  extend `slotsForDate()` in `server.js` to look up each service's
  length.
- **No authentication** on the API — anyone who can reach it can call
  `/api/bookings`. That's normal for a public booking form, but if you
  add an owner dashboard to view/cancel bookings, put it behind a
  login.
