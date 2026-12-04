# Uchi no Log (irori)

A home-management PWA that keeps a couple's baby log, family calendar and chores (garbage days, cleaning, dinner) in one place. "irori" is the code name of the repository; "うちのログ" (Uchi no Log) is the app's name. The UI is in Japanese.

日本語: [README.md](./README.md)

## Demo

You can run an **interactive demo** locally. Public hosting on GitHub Pages is being prepared: CI deploys what is on main after the checks below pass. The public URL will be added here once it has been confirmed to open.

- **Flows**: the feeding timer, one-tap cleaning and the calendar. Meals-to-shopping is not in the demo yet.
- **Data**: the family and all records are fictional. There is no sign-in. The demo talks to no outside server or service; it only loads the static files it is served from. What you press stays in your browser, and "リセット" (reset) restores the initial data.
- **How it works**: the demo renders the real screen components. Only the save functions are swapped for in-browser fakes. Design notes: [docs/oss/demo-feasibility.md](./docs/oss/demo-feasibility.md) (in Japanese).
- **Run it**: no Supabase or Docker needed. Open `http://127.0.0.1:3100/`.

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

## Quick start (local)

```bash
corepack enable && pnpm install
mkdir -p supabase/.temp && printf '17.6.1.156\n' > supabase/.temp/postgres-version   # pin the DB image to the version CI uses
supabase start                        # needs Docker; applies the migrations to a local database
supabase status                       # copy the API URL and anon key into .env.local
cp env.example .env.local             # required: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, NEXT_PUBLIC_APP_URL
pnpm dev                              # http://localhost:3000
```

- **Sign-in**: magic-link e-mails go to the local Mailpit (its URL is printed by `supabase status`).
- **First household**: a new user must be approved by an operator before creating a household.
  - A fresh local database has no operator yet.
  - The first user registers and approves themselves once, with the SQL in section 2.3 ("運用者の登録") of [docs/runbooks/approvals.md](./docs/runbooks/approvals.md) (in Japanese).
- **Everything after setup**: installing on a host, upgrading, backups, export and deletion are in [docs/operations.en.md](./docs/operations.en.md).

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
- The bundled Noto Sans JP font (`fonts/`) is under the [SIL Open Font License 1.1](./fonts/OFL.txt).
- Third-party data and how it is used: [THIRD_PARTY_DATA.md](./THIRD_PARTY_DATA.md).
  - Japanese growth reference statistics.
  - Allergen and child-serving notes based on public guidance.
  - Official municipal RSS feeds.
