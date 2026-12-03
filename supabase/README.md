# Supabase — Coral Cohen CRM

- **Project:** `coral-cohen-crm` (ref `fvkeawbtwbqcvtbqjwem`), region `eu-central-1`, Free plan, org "Coral Cohen".
- **Access from Claude sessions:** Supabase Management API (`api.supabase.com`) with a personal access token stored as an environment network secret (never in the repo).

## Migrations
Apply in order (`migrations/0001…0005`). They are idempotent only on a fresh database.
```bash
# via Management API (what Claude uses)
POST /v1/projects/{ref}/database/query  {"query": "<file contents>"}
```

## Security model
- RLS on every table. `anon` has no grants at all.
- Data access requires a staff profile **and** an MFA-verified session (`aal2`).
- `owner`: full access · `tech_admin`: read all, edit pipeline stages only, no deletes.
- SECURITY DEFINER helpers live in the non-exposed `private` schema.
- `audit_log` stores actor, action, table, row id and **changed field names only**.

## Tests
- `tests/rls.sql` — 21 authorization checks with synthetic users. Ends with `RAISE EXCEPTION`, so everything rolls back; the error message is the PASS/FAIL report. Safe on production.
- `../tests/e2e/admin-auth.cjs` — browser E2E of the login + MFA flow. Create a temporary user with the admin API, run, then delete the user.

## Auth settings
Signup disabled · TOTP MFA enabled · password ≥ 12 chars with lower/upper/digit · Hebrew invite/recovery templates · SMTP via Gmail (`systems.notify1@gmail.com`, app password set in the dashboard) · site URL + redirect allow-list: the workers.dev preview/live URLs and localhost:4321.

## Staff
- Coral — `owner` (invited 2026-11-23) · technical admin — `tech_admin` (invited 2026-11-23).
- Invites are sent with `POST /auth/v1/invite` (secret key fetched at runtime, never stored); then insert the `profiles` row.

## Edge Functions
- `submit-lead` (public, `verify_jwt=false`) — website questionnaire intake. Secrets: `TURNSTILE_SECRET`, `SMTP_USER`, `SMTP_PASSWORD`, `NOTIFY_TO`, `ADMIN_URL`, `IP_HASH_SALT` (set in Supabase, never in the repo).
- Deploy: `POST /v1/projects/{ref}/functions/deploy?slug=submit-lead` (multipart: metadata + index.ts).
- Testing note: Cloudflare Turnstile does not issue tokens to headless browsers. The success path was tested with a temporary, key-protected copy of the function that was deleted right after.
- `daily-digest` (`verify_jwt=false`, protected by `x-digest-key` = `DIGEST_KEY` secret = Vault secret `digest_key`) — morning email to the owner. Scheduled by pg_cron job `daily-digest` (`30 5 * * *` UTC). Skips sending on empty days.

## Scheduled jobs (pg_cron)
- `daily-digest` — 05:30 UTC daily → `net.http_post` to the function.
- `purge-old-leads` — 03:15 UTC daily → `private.purge_old_leads()` (12-month retention for leads that never became a family; logged in `audit_log`).

## Testing note (stage D)
`tests/e2e/crm-flow.cjs` covers lead → family → deal → program → session → task → kanban (keyboard) → payment → settings, with a synthetic owner and lead that are deleted afterwards. Digest emails in tests go to the technical admin (NOTIFY_TO is switched temporarily and restored).

## Automations (stage F)
- `automations` (switches, owner can pause) + `automation_runs` (unique per automation+entity → idempotent; status ok/error/skipped).
- `new_lead_task` — trigger on lead insert (non-duplicates): task "ליצור קשר עם …" due tomorrow 10:00 Israel.
- `stale_lead_flag` — pg_cron `flag-stale-leads` hourly: leads still in the first stage after 48h → priority high + activity + notification (once).
- `new_lead_push` — in `submit-lead`: web push to the owner's devices (VAPID secrets `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`/`VAPID_SUBJECT`), 2 attempts, dead subscriptions removed.
- Tests: `tests/automations.sql` (rolled back). Push delivery to a real device must be verified on a phone/desktop browser (headless browsers cannot subscribe).

## Assistant (pilot) — migration 0013
- `profiles.assistant_enabled` — pilot flag; the in-app assistant renders only for profiles with it.
- `usage_log` — event kinds + short non-personal codes (screen ids, FAQ/tour ids, wording of unanswered help questions). Insert own rows only; select only `tech_admin`. Purged after 12 months (cron `purge-old-usage`, 03:25 UTC).
- `assistant_profile` — one row per user (`profile`, `snapshots` jsonb), own rows only (tech_admin can read).
- E2E: `tests/e2e/assistant.cjs` (synthetic owner + lead, deleted at the end).
- Weekly summary (migration 0014): `private.assistant_weekly_report(days)` → jsonb with per-pilot-user counts (this week vs previous), fixes/questions by topic, repeat questions, unanswered questions (exact wording), tours, tips, current profile and last snapshot. `private.assistant_save_snapshot(user, jsonb)` appends a weekly snapshot (keeps 52). Both are callable only through the Management API (postgres); a scheduled Claude session runs them every Friday 12:43 Israel time.

## Questionnaire delivery (migration 0015)
- The site posts to its own `/api/submit` (Cloudflare Worker, `site/worker/index.ts`), which relays to `submit-lead` with `x-proxy-key` (= `PROXY_KEY`, set in both Supabase secrets and the Worker) and the visitor IP in `x-client-ip` (trusted only with the key, so the per-visitor rate limit still works). If the relay fails, the browser calls the function directly.
- On any non-field failure the form shows a WhatsApp button (name + phone only) and sends a beacon to `/api/report` → `client-report` (`verify_jwt=false`, key-protected) → `public.client_reports` (no personal data; staff read-only; purged after 12 months) + an email to the tech admin at most once an hour.
- E2E: `tests/e2e/questionnaire-delivery.cjs` (normal / Supabase blocked / everything blocked) and `tests/e2e/questionnaire-dryrun.cjs`.
