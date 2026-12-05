# Operations: install, upgrade, backup, export, delete

日本語: [operations.md](./operations.md)

This page is for people who run irori for their own family (operators). To just try it locally, the [quick start in the README](../README.en.md#quick-start-local) is enough.

**Ground rules**

- Never paste production secrets into the repository, a chat or a log. That means the service_role key, the Google secret, the VAPID private key and the cron secrets.
- Take a backup before anything that changes the database (§3).
- People run these steps. The automation in this repository (CI, agents) never writes to a production database or deployment.

## 1. Install (a deployment your family can use)

1. **Create a Supabase project** in a region close to your family.
2. **Apply the migrations** from the repository root, on a commit you have checked:

   ```bash
   supabase link --project-ref <project-ref>
   supabase migration list --linked     # which versions are not applied yet
   supabase db push --dry-run           # prints what would run; stop if seed or roles show up
   supabase db push                     # applies them and records the history; do not paste SQL into the editor
   ```

3. **Pick the first operator.** New users cannot create a household until an operator approves them, and a new instance has no operator yet. After the first user signs in, register and approve them with the SQL in section 2.3 ("運用者の登録") of [docs/runbooks/approvals.md](./runbooks/approvals.md) (in Japanese).
4. **Deploy Next.js** (for example on Vercel).
   - **Environment variables**: set them with the names in `env.example`.
     - Required: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_APP_URL`.
     - Optional (Google, Push, AI): set them only for the features you use.
   - **Region**: `vercel.json` pins functions to `hnd1` (Tokyo). Change it to match your Supabase region; every request makes a few database round trips.
   - **Cron**: the cron in `vercel.json` runs the Google sync once a day. The notification cron is called from Supabase pg_cron ([docs/runbooks/notify-cron.md](./runbooks/notify-cron.md), in Japanese).
5. **Optional features**
   - **Google**: create an OAuth client in Google Cloud with the redirect URI `<NEXT_PUBLIC_APP_URL>/api/google/oauth/callback`.
     - **Do not leave the app in "Testing".** For an external app in Testing that asks for more than basic profile scopes (calendar does), refresh tokens expire after 7 days, and the daily sync stops ([Google OAuth 2.0](https://developers.google.com/identity/protocols/oauth2)).
     - Set the publishing status to "In production". Calendar scopes may then require Google's verification.
     - Within a Google Workspace organization, an administrator can mark the app as trusted instead.
   - **Web Push**: generate a VAPID key pair. Use long random values for the cron secrets.
   - **AI**: off by default. Read [regional news](./runbooks/regional-news.md) and [meal AI](./runbooks/meal-ai.md) (in Japanese) before turning it on.

## 2. Upgrade

1. **Read the release notes**: `CHANGELOG.md` and the PR description of the release, for migrations and ordering notes.
2. **Back up** (§3).
3. **Database first**: check with `supabase migration list --linked` and `supabase db push --dry-run` that only that release's migrations would run, then run `supabase db push`.
4. **App second**: new code usually expects the new columns and functions. If the PR states a different order, follow the PR.
5. **Rolling back**
   - Redeploy the previous commit to roll the app back.
   - There are no down migrations. Additive migrations often keep the previous app working, but check each release's notes.

## 3. Backup and restore

Follow [docs/runbooks/backup-restore.md](./runbooks/backup-restore.md) (in Japanese). In short:

- **Automatic backups**: whether Supabase keeps them, and for how long, depends on your plan. Check it.
- **Logical dumps**: the operator takes them, encrypts them, and keeps them outside the repository, CI and shared drives.
- **Restoring**: stop cron jobs, Push keys and Google sync on the target first, so stale data never notifies real family devices.

## 4. Export (family members can do this themselves)

- **Settings → export**: writes a child's records as a PDF for the pediatrician or as machine-readable JSON.
- **Google**: disconnect it in Settings. You can also remove irori's access in your Google account under third-party access.

## 5. Delete

**There is no in-app account or household deletion yet.** Use the following instead.

| To delete | How |
|---|---|
| One record, diary entry or event | Delete it in the app. It is a hard delete; only a backup can bring it back. |
| The Google connection | Disconnect it in Settings, and remove the access in Google too. |
| Notifications | Turn them off in Settings and revoke the device's notification permission. |
| A whole household | The operator does it in SQL. Deleting the `households` row cascades to its rows. Take a backup and double-check the id first. |
| A user account | The operator deletes it in Supabase dashboard → Authentication. If other family members remain, decide on the household first. |

In-app account and household deletion is future work.
