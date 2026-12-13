# Production Deployment Report — Damteni

Date: 2026-12-13 (UTC)  
Operator: controlled release (authorized)  
Production URL: https://damteni.netlify.app  
Supabase project ref: `sbipqdzvmxenenmzsozh`  
Supabase URL: https://sbipqdzvmxenenmzsozh.supabase.co  

## Verdict

**PRODUCTION DEPLOYMENT SUCCESSFUL**

Database migrations were applied and verified on the correct project. Production Netlify serves commit `e4711ba`. Live app load, route protection, bundle configuration, and post-migration data counts match the pre-deployment integrity baseline. Authenticated end-to-end smoke tests were not run (no production credentials used). A full logical `pg_dump` backup was not completed in this environment.

## Backup verification

| Check | Status | Notes |
| --- | --- | --- |
| Project identity | Pass | MCP and CLI targets matched `sbipqdzvmxenenmzsozh`. |
| Pre-migration integrity snapshot | Pass | `artifacts/audit/pre-deployment-integrity-2026-12-13.json` (counts, admin IDs, active queue IDs, non-sensitive fingerprints). |
| Logical `pg_dump` (custom format) | **Not completed** | No `pg_dump` on PATH; no `PROD_DB_URL` in operator shell; Supabase CLI `db dump --remote` failed with IPv6/network error. |
| Supabase dashboard backup | **Not verified** | Dashboard login not available in automation; confirm plan-tier backups in Supabase UI. |
| `pg_restore --list` | N/A | No dump file produced. |

**Recovery procedure (unchanged from release plan):** prefer forward corrective migrations; database restore only with explicit approval and replay of post-backup activity. Integrity snapshot supports comparison, not full restore.

## Pre-deployment checks

| Check | Result |
| --- | --- |
| Branch | `feature/charging-reservations` → fast-forward merge to `main` |
| `npm run lint` | Pass |
| `npm run typecheck` | Pass |
| `npm run build` | Pass (`dist/assets/index-D2yc4tyn.js`, production Supabase URL in bundle) |
| Vitest (full) | **Fail** — Docker Desktop unavailable; integration tests require local Supabase |
| Vitest (unit only, `--exclude 'tests/*.integration.test.ts'`) | Pass — 13 files, 77 tests |
| Playwright | **Not run** — requires local dev server / Docker |
| Deferred cleanup migration | Not applied (`retire_legacy_join_queue.sql`) |

## Applied migrations (logical order)

Target state matches the six reviewed files under `supabase/migrations/`:

1. `20261213120000_charging_reservations.sql`
2. `20261213140000_fixed_reservation_cycles.sql`
3. `20261213160000_reconcile_skip_noop_writes.sql`
4. `20261213180000_estimated_charging_duration.sql`
5. `20261213190000_admin_dashboard_estimated_duration.sql`
6. `20261213200000_join_queue_legacy_compatibility.sql`

### Application notes

- Initial `apply_migration` calls via Supabase MCP recorded versions `20261213174436`–`20261213174440` with out-of-order partial history; three migrations were then applied with `execute_sql` to reach the correct schema.
- Final verification: reservations schema, `estimated_duration_minutes`, cycle functions, forecast RPC, both join contracts, reconciliation cron job, and data counts are correct.
- Remote `supabase_migrations` history may not list every logical filename version; schema and RPC contracts were verified directly.

## Data integrity verification (post-migration)

| Metric | Pre | Post | Status |
| --- | ---: | ---: | --- |
| `auth.users` | 30 | 30 | Match |
| `private.admin_users` | 2 | 2 | Match |
| `private.driver_profiles` | 29 | 29 | Match |
| `private.queue_entries` | 39 | 39 | Match |
| `private.charging_monthly_stats` | 7 | 7 | Match |
| `private.admin_audit_log` | 21 | 21 | Match |
| Approval: approved / pending | 16 / 13 | 16 / 13 | Match |
| Queue: charging / waiting | 1 / 6 | 1 / 6 | Match |

**Administrators (unchanged):**

- `7f7ae6c3-715b-489a-97a4-50f6a1b98d13`
- `a39d623a-0282-45d1-a5dd-0141ca5cdce6`

**Active queue (IDs, ranks, join_seq preserved):** seven rows (one charging, six waiting). All pre-existing waiting/charging rows have `estimated_duration_minutes IS NULL` (not fabricated).

**RPC contracts:**

- `public.join_queue(uuid)` — present
- `public.join_queue_with_estimated_duration(integer, uuid)` — present
- `public.join_queue(integer, uuid)` — absent

**Reconciliation:** `cron.job` entry `reconcile-charging-reservations` active, schedule `* * * * *`. `SELECT private.reconcile_reservations()` executed successfully post-migration.

**Reservation cycle at deployment:** cycle index `0`, `bookingOpen` true (anchor unchanged per plan).

## Git and Netlify

| Item | Value |
| --- | --- |
| Deployment branch | `main` |
| Git commit | `e4711ba361944fe13fbf0114d5ab22338b8e195d` |
| Commit message | Release charging reservations, duration forecast, and queue performance fixes. |
| Remote | `origin` → `github.com/nika-shvangiradze/Queue` |
| Netlify site | damteni (`damteni.netlify.app`) |
| Netlify status | **Published** — Production `main` @ `e4711ba`, deploy ~11s (observed on Netlify deploy list) |

**Production bundle checks (`/assets/index-D2yc4tyn.js`):**

- Contains `join_queue_with_estimated_duration` (new client)
- Contains production project ref `sbipqdzvmxenenmzsozh`
- No `VITE_LOCAL_BACKEND_ONLY`
- `127.0.0.1` appears only in dev-guard / client library strings, not as configured Supabase URL

## Production smoke tests (non-destructive)

| Test | Result |
| --- | --- |
| Application load | Pass — login page renders at `/login` |
| Authentication UI | Pass — email/password form, registration link |
| Protected route `/calendar` | Pass — redirect to `/login?next=%2Fcalendar` when unauthenticated |
| Queue / admin / profile (unauthenticated) | Not fully exercised — same auth gate expected |
| Queue snapshot RPC | Not called without session (by design) |
| Realtime | Not measured without authenticated session |
| Mobile layout | Not re-captured in this pass (design unchanged in release) |
| Console / failed HTTP on login idle ~90s | Pass — 0 Supabase RPC requests while idle on login page |

Authenticated checks (join with duration, calendar booking, admin dashboard, countdown RPC idle) require an approved driver or admin login; not executed to avoid mutating production data.

## Network measurements (production, unauthenticated)

| Measurement | Value |
| --- | --- |
| Login page initial resource entries | 195 (includes fonts/assets) |
| Supabase RPC while idle ~90s on `/login` | 0 |
| Countdown / charging UI | Not observed (no login) |

Re-run authenticated idle and 120s countdown measurements after operators confirm sessions in browser.

## Remaining limitations

1. **Backup:** Complete logical dump still recommended via operator `PROD_DB_URL` + `pg_dump` or confirmed Supabase Pro/Team dashboard backup before the next schema change.
2. **Migration history table** may not mirror local filenames; use schema/RPC verification for drift detection.
3. **Integration tests and Playwright** were not re-run in CI on this machine (Docker unavailable).
4. **Authenticated production smoke** pending operator spot-check (queue, calendar, duration join, admin).
5. Legacy clients may call `join_queue(uuid)` until users reload; supported intentionally.

## Rollback instructions

**Frontend only:** In Netlify, republish production deploy `2906fa0` (previous release). Legacy `join_queue(uuid)` remains on the database.

**Database:** Do not restore from backup without explicit approval. Prefer forward SQL fixes. If restore is approved: stop writes, take a fresh dump of current state, restore verified pre-migration dump to an isolated instance first, replay legitimate activity, then cut over.

**Stop conditions encountered during deployment:** partial MCP migration ordering required corrective `execute_sql`; resolved before Netlify publish. No user data loss detected by count/rank/id checks.

---

*End of report.*