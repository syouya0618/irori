# Uchi no Log (irori)

A home-management PWA that keeps a couple's baby log, family calendar and chores (garbage days, cleaning, dinner) in one place.

**[Open the live demo](https://syouya0618.github.io/irori/)** (no sign-in, fictional data; the UI is in Japanese)　日本語: [README.md](./README.md)

<p align="center">
  <img src="./docs/images/readme/demo-baby.webp" width="300" alt="The baby screen of the live demo (Japanese UI): time since the last feed, the next feed estimate, left and right feeding-timer buttons, and one-tap logging for formula, pumped milk, solids and diapers. The family and records are fictional">
</p>

> "irori" is the code name of the repository; "うちのログ" (Uchi no Log) is the app's name. The UI is in Japanese.

## Start here

1. **Try it**: open the [live demo](https://syouya0618.github.io/irori/) in a browser. Nothing to sign in to or install.
2. **Use it for your family**: run it yourself on Supabase (self-hosting). Start with "[Quick start (local)](#quick-start-local)" below, then follow [docs/operations.en.md](./docs/operations.en.md) for deployment, approvals and backups.
3. **Add what you need**: Google Calendar, notifications and AI assistance are optional; everything works without them (see "What you need").

## Demo

The **interactive demo** is live at [https://syouya0618.github.io/irori/](https://syouya0618.github.io/irori/). CI deploys what is on main to GitHub Pages after the checks below pass. You can also run the same demo locally. **The demo's screens are in Japanese.**

<p align="center">
  <img src="./docs/images/readme/demo-feeding-timer.webp" width="240" align="top" alt="Feeding timer (Japanese UI): started on the left, left once for 6:12, right feeding now at 4:34, 10:47 in total, with a stop-and-save button">
  <img src="./docs/images/readme/demo-cleaning.webp" width="240" align="top" alt="Cleaning card (Japanese UI): the bath drain tile was tapped and shows as recorded, with a done message and an undo button">
  <img src="./docs/images/readme/demo-calendar.webp" width="240" align="top" alt="Calendar (Japanese UI): the month of December 2026, with today's events, a walk in the park that was just added and a shopping trip for two">
</p>

- **Flows** (in the order of the screenshots)
  - **Feeding timer**: tap the side to switch; stopping saves one feed with the count and time of each side.
  - **One-tap cleaning**: one tap records a finished chore, and a mistap can be undone on the spot.
  - **Calendar**: see the family's month, add events and edit them.
- **Not in the demo**: realtime updates from other family devices, Google Calendar, notifications, export, changing settings, and meals-to-shopping. Those are in the app you run yourself (self-hosting).
- **Data**: the family and all records are fictional. There is no sign-in. The demo talks to no outside server or service; it only loads the static files it is served from. What you press stays in your browser, and "リセット" (reset) restores the initial data.
- **How it works**: the demo renders the real screen components. Only the save functions are swapped for in-browser fakes. Design notes: [docs/oss/demo-feasibility.md](./docs/oss/demo-feasibility.md) (in Japanese). How the screenshots were taken: [docs/images/readme/README.md](./docs/images/readme/README.md) (in Japanese).
- **Run it locally**: no Supabase or Docker needed. Open `http://127.0.0.1:3100/`.

  ```bash
  corepack enable && pnpm install
  pnpm demo:build    # static HTML in demo/out, checked for anything that reaches a real server
  pnpm demo:serve    # http://127.0.0.1:3100/
  ```

- **Try it under the public path**: `DEMO_BASE_PATH=/irori pnpm demo:build`, then `DEMO_BASE_PATH=/irori pnpm demo:serve`, and open `http://127.0.0.1:3100/irori/`. CI builds and operates the demo this way.
- The maintainer's own deployment for their family is **not** a demo and is not public.

## Who it is for

- **For**
  - Families who want one PWA for baby records, a shared calendar and household chores.
  - Running it yourself on Next.js + Supabase (self-hosting).
- **Not for**
  - Running it as a multi-household SaaS (sign-ups are approved by hand by the operator).
  - Medical decisions.
  - Guaranteed allergy detection.
  - Chore leaderboards.
  - A general AI chat.

## What it does (main branch)

- **Baby log**
  - Feeding (with a timer that keeps running when the app is closed), diapers, temperature, growth charts, memos and a daily diary.
  - Weekly summaries, search, and realtime sync between family members.
  - Several children.
  - Read-only sharing with relatives, for a limited time and limited items.
  - Sleep, vaccinations and check-ups, and custom records.
- **Calendar**
  - A shared month view and agenda, with recurring events.
  - Google Calendar (optional): read-only import, and one-way sharing of family events to a dedicated calendar.
  - Web Push reminders and a morning digest (optional).
- **Chores**
  - Garbage days classified on calendar events.
  - Cleaning routines with one-tap completion.
  - Dinner planning: suggestions from the ingredients you have, a 1–7 day plan, and a shopping list grouped by store section that restocks the pantry.
- **Export**
  - A PDF for the pediatrician.
  - Machine-readable JSON.

## What you need

| | What | Used for | Without it |
|---|---|---|---|
| Required | Node.js 24 (`.nvmrc`) and pnpm 10 (`corepack enable`) | build and development | — |
| Required | Supabase (Auth, Database, Realtime) | sign-in, all data, realtime updates between family members | the app does not run |
| Required locally | Docker and the Supabase CLI | `supabase start` gives you an isolated local database | use a separate Supabase project instead |
| Optional | A Next.js host such as Vercel | using it from family phones | it runs on your machine only |
| Optional | Google OAuth (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`) | read-only Google Calendar sync and one-way sharing to a dedicated calendar | events live in irori only |
| Optional | Web Push keys (`NEXT_PUBLIC_VAPID_PUBLIC_KEY`, …) and cron secrets (`CRON_SECRET` / `NOTIFY_CRON_SECRET`) | event reminders, morning digest | no notifications are sent |
| Optional, off by default | Cloudflare Workers AI (`NEWS_AI_*` / `MEAL_AI_*`) | keyword extraction for local news, reading free-text dinner wishes | every feature works with rules only |

## Cost

- **Assumption**: irori is built for one family on the free tiers of Supabase and Vercel.
- **Check before you rely on it**: prices and limits change, and this README guarantees none of them. Read each provider's current pricing.
  - Free Supabase projects may be paused after a period of inactivity.
  - Vercel Hobby is for personal, non-commercial use.
- **What grows with use**
  - Database size and egress (more records, events and diaries).
  - Cron runs (notifications, Google sync).
  - AI calls, only if you turn AI on.
- **Never called**: paid AI APIs.

## Three ways to use it

| Use | What you need | Where to start |
|---|---|---|
| Demo (no database, no sign-in) | A browser (to run it locally: Node.js and pnpm) | the [live demo](https://syouya0618.github.io/irori/) and "Demo" above. Fictional data only; it talks to no outside server |
| Self-hosting (for your own family) | Supabase; locally, Docker and the Supabase CLI | "Quick start (local)" below and [docs/operations.en.md](./docs/operations.en.md) |
| Google Calendar integration (optional) | Self-hosting plus your own Google Cloud OAuth client | the Google section of `env.example` and [docs/operations.en.md](./docs/operations.en.md). Without it, events live in irori only. Whether Google accepts the local redirect (`http://127.0.0.1:3000`) is unverified; this guide performs no OAuth |

## Quick start (local)

This runs against an isolated local database. Every value here is an example; do not use production values or real family data.

**Prerequisites** (the same versions as CI)

- Node.js 24 (`.nvmrc`) and pnpm 10.33.2 (`packageManager` in `package.json`; `corepack enable` installs it)
- Docker (Docker Desktop, OrbStack, …) and Supabase CLI 2.101.0 (the version in `.github/workflows/e2e.yml`)
- Free ports: 3000 (the app) and 54321–54324, 54327, 54329 (local Supabase, `supabase/config.toml`)

**Steps**

```bash
corepack enable && pnpm install --frozen-lockfile
mkdir -p supabase/.temp && printf '17.6.1.156\n' > supabase/.temp/postgres-version   # pin the DB image to the version CI uses
supabase start                        # needs Docker; applies the migrations to a local database (no family data is loaded)
supabase status                       # prints the API URL, anon key and service_role key (local-only values)
cp env.example .env.local
pnpm dev                              # open http://127.0.0.1:3000
```

The four required values in `.env.local` (copy the keys from `supabase status`):

```bash
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key from supabase status>
SUPABASE_SERVICE_ROLE_KEY=<service_role key from supabase status>
NEXT_PUBLIC_APP_URL=http://127.0.0.1:3000
```

- **Open `http://127.0.0.1:3000`, not `localhost`**: local Supabase Auth (GoTrue) uses `site_url = "http://127.0.0.1:3000"` (`supabase/config.toml`), and the sign-in link returns there. If you open `localhost`, the link returns to a different origin and sign-in does not complete. The E2E tests use the same URL.
- **First sign-in**: at `http://127.0.0.1:3000/login`, send a sign-in link to an address such as `owner@example.test`. The e-mail arrives in the local Mailpit (`http://127.0.0.1:54324`); open the link.
- **First operator and approval**: after signing in you see the pending-approval screen (`/pending-approval`). A fresh database has no operator who could approve you, so the first user registers and approves themselves once.
  - The SQL is in section 2.3 ("運用者の登録") of [docs/runbooks/approvals.md](./docs/runbooks/approvals.md) (in Japanese): check, register, approve only if still pending, confirm.
  - Run it in local Studio (`http://127.0.0.1:54323`, SQL Editor) or with `psql postgresql://postgres:postgres@127.0.0.1:54322/postgres`. Both are local-only defaults.
- **First household**: reload and you get household creation (`/setup`). Enter a name (for example "Test home") and the baby screen opens. Add family members with the invitation link in Settings.
- **Health check**
  - `supabase status` shows every service running.
  - `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/login` prints `200`.
  - Mailpit (`http://127.0.0.1:54324`) opens.
- **Stopping**: `supabase stop` (local data is kept). Another clone of this repository that runs `supabase start` shares the same project_id (`irori`), and therefore the same Docker containers and volumes.
- **Everything after setup**: install, upgrade, backup and restore, export and deletion are in [docs/operations.en.md](./docs/operations.en.md); operators and approval in [docs/runbooks/approvals.md](./docs/runbooks/approvals.md); costs in "Cost" above; reporting security issues in [SECURITY.md](./SECURITY.md).

## Checks (same order as CI)

```bash
pnpm lint
pnpm exec tsc --noEmit
pnpm test:run
pnpm build
supabase test db                      # database tests (pgTAP) against the local stack
pnpm e2e:env && pnpm e2e:build && pnpm e2e   # Playwright against the local stack
```

All tests use synthetic data only.

## Contributing, security and license

- [Contributing guide](./CONTRIBUTING.md), [Code of Conduct](./CODE_OF_CONDUCT.md), [Security policy](./SECURITY.md)
- Licensed under the [MIT License](./LICENSE).
- The bundled Noto Sans JP font (`fonts/`, embedded in the pediatrician PDF) is under the [SIL Open Font License 1.1](./fonts/OFL.txt).
- The UI fonts Geist and Geist Mono are fetched from Google Fonts by `next/font/google` at build time and served from the app's own origin (SIL Open Font License 1.1; not bundled in the repository).
- The interactive demo (`demo/`) serves no fonts and no images. The copyright notices and full license texts of the third-party software it bundles are on its "使っているソフトウェアのライセンス" (licenses) page, generated at build time from the packages actually bundled (`scripts/demo/write-licenses.mjs`).
- Third-party data and how it is used: [THIRD_PARTY_DATA.md](./THIRD_PARTY_DATA.md).
  - Japanese growth reference statistics.
  - Allergen and child-serving notes based on public guidance.
  - Official municipal RSS feeds.
