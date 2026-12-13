# Production Release Plan

Date: 2026-12-13  
Branch: `feature/charging-reservations`  
Base commit: `2906fa0 Add phone contacts and direct calling`  
Scope: local production-migration readiness only. No commit, push, merge, Netlify deploy, remote migration, or production data change was performed.

This plan stops before production deployment and waits for explicit production deployment approval.

## Verdict

`READY FOR CONTROLLED PRODUCTION DEPLOYMENT`

The previously breaking `join_queue` signature change is replaced by an unambiguous compatibility design. Existing deployed clients can keep calling `join_queue(uuid)`. New clients call `join_queue_with_estimated_duration(integer, uuid)`, which requires and validates estimated charging duration. Local upgrade rehearsal preserved production-like data, and both RPC contracts worked against the local Supabase API.

Deployment remains controlled: take and verify a production backup first, apply migrations before the new frontend, confirm `pg_cron`, then deploy the matching frontend.

## Exact migration order

Apply only migrations that are not already recorded on production. The currently deployed schema is represented by migrations through `20261213010000_driver_phone_contacts.sql`.

1. `20261213120000_charging_reservations.sql`
2. `20261213140000_fixed_reservation_cycles.sql`
3. `20261213160000_reconcile_skip_noop_writes.sql`
4. `20261213180000_estimated_charging_duration.sql`
5. `20261213190000_admin_dashboard_estimated_duration.sql`
6. `20261213200000_join_queue_legacy_compatibility.sql`

Do not apply `artifacts/audit/deferred-migrations/retire_legacy_join_queue.sql` in this release.

Do not reset, reseed, truncate, or recreate production tables. Do not copy local synthetic users or demo data to production.

Apply migrations with the Supabase migration history mechanism against the existing project database. Do not run `supabase db reset` against production.

## Expected production schema changes

- Reservation tables, public reservation projection, reservation RPCs, and reservation rules.
- Fixed 14-day cycle columns on `private.reservation_rules`, with anchor `2026-12-13 00:00:00+04`.
- Nullable `estimated_duration_minutes` on `private.queue_entries` and `public.queue_public`.
- Duration validation, duration update RPCs, forecast context RPC, and administrator duration updates.
- Administrator dashboard payload includes estimated duration.
- Legacy `public.join_queue(uuid)` remains available.
- New `public.join_queue_with_estimated_duration(integer, uuid)` is added.
- `public.join_queue(integer, uuid)` is not left in place.

Existing waiting rows receive a null estimated duration. No duration is fabricated for those rows.

## Backward compatibility strategy

The deployed frontend calls:

```ts
supabase.rpc('join_queue', { p_request_id: requestId })
```

The new frontend calls:

```ts
supabase.rpc('join_queue_with_estimated_duration', {
  p_request_id: requestId,
  p_estimated_duration_minutes: estimatedDurationMinutes,
})
```

These are different function names, so PostgREST does not need to choose between overloads.

Behavior:

- Legacy `join_queue(uuid)` keeps approval checks, advisory lock `742001`, rate limiting, request replay, duplicate-entry handling, and transaction safety.
- Legacy joins insert `estimated_duration_minutes = NULL`.
- The versioned RPC rejects a missing, zero, negative, non-step, or out-of-range duration with `INVALID_DURATION`.
- A call that sends duration arguments to `join_queue` is rejected by PostgREST argument matching and does not silently ignore the duration.
- Pending, suspended, and anonymous callers remain denied on both contracts.
- Legacy waiting entries with unknown duration remain valid.
- Snapshot JSON gained fields. The deployed parser ignores unknown fields, so open tabs can still read the queue.

Future cleanup, after old clients have transitioned and production logs show no remaining `join_queue(uuid)` calls, is defined in `artifacts/audit/deferred-migrations/retire_legacy_join_queue.sql`. That file is outside `supabase/migrations` and was not applied.

## Data preservation verification

A separate local database, `release_prod_rehearsal`, was created to represent the currently deployed production schema. It was migrated through `20261213010000`, seeded with synthetic production-like data, snapshotted, upgraded through `20261213200000`, and snapshotted again.

Seed included:

- Two administrators.
- Approved, pending, and suspended accounts.
- Existing phone numbers, names, and vehicle plates.
- One active charging session.
- Two waiting entries.
- Completed charging history.
- Monthly statistics.
- Existing audit records.
- Authentication users, identities, and password hashes.

Before-and-after snapshots matched exactly for users, password hashes, identities, profiles, administrator memberships, approval statuses, names, plates, phone numbers, queue ids, statuses, join timestamps, ranks, charging start and planned departure, completed history, monthly statistics, and audit records.

After upgrade:

- Both existing waiting entries kept a null estimated duration.
- The charging session id, status, start time, and planned departure were unchanged.
- Reconciliation ran twice and left the charging row, waiting ids, statuses, and ranks unchanged.

Artifacts:

- `artifacts/audit/rehearsal-before.json`
- `artifacts/audit/rehearsal-after.json`
- `artifacts/audit/production-upgrade-rehearsal.txt`

The rehearsal database restore copied local auth rows into the isolated rehearsal database. Those rows are local only and were not written to production.

## Reservation activation

Approved rules remain encoded in the reservation migrations:

- Fixed 14-day booking cycles.
- Cycle anchor `2026-12-13T00:00:00+04:00`, stored as `2026-12-12 20:00:00+00`.
- Minimum 48-hour advance booking.
- Maximum 9-hour reservation duration.
- Personal 14-day cooldown.
- Free cancellation at least 3 hours before start.
- 30-minute arrival grace.
- Timezone `Asia/Tbilisi`.
- Reservation priority and existing FIFO behavior.

Local cycle state at review time, and at the planned window `2026-12-13 21:00:00+04`, was cycle index 0:

- Cycle start: `2026-12-12T20:00:00+00:00`
- Cycle end: `2026-12-26T20:00:00+00:00`
- Display dates: 2026-12-13 through 2026-12-26
- Booking open: true

Do not change the cycle anchor. Recompute `private.reservation_cycle_state(clock_timestamp())` at the actual deployment time. If deployment occurs after `2026-12-26T20:00:00Z`, the effective cycle index will have advanced from the same anchor.

Existing charging sessions and waiting entries remained valid after reservation objects were added. Reconciliation was idempotent for the rehearsed queue.

`pg_cron` can be installed only in the `postgres` database. The reservation migration catches schedule installation failure and continues. Local `postgres` currently has:

- job `reconcile-charging-reservations`
- schedule `* * * * *`
- command `SELECT private.reconcile_reservations()`

Production prerequisites:

- `pg_cron` must be available on the production project.
- `btree_gist` must be available for reservation exclusion constraints.
- After migration, confirm `cron.job` contains `reconcile-charging-reservations`. If the schedule is absent, install it before reservation traffic is relied upon:

```sql
SELECT cron.schedule(
  'reconcile-charging-reservations',
  '* * * * *',
  'SELECT private.reconcile_reservations()'
);
```

- Confirm the migration role can create the required extensions and schedule the job.

## Backup and recovery

No remote backup was created or restored.

The production Supabase plan was not queried, because this task used local Supabase exclusively. Confirm the plan in the Supabase dashboard before choosing the backup path.

### Plan behavior

- Free plan: no automatic daily backups and no PITR. A manual logical backup is required.
- Pro: daily backups retained for 7 days.
- Team: daily backups retained for 14 days.
- Enterprise: daily backups retained for up to 30 days.
- PITR is a paid add-on and replaces daily backups when enabled. Worst-case RPO is about two minutes.

A public-schema SQL export is not a complete backup. Authentication users and password hashes live in `auth`. Application data, grants, and functions live in `private` and `public`. Roles and privileges must be included.

### Backup creation

Immediately before migration, record the UTC timestamp and these counts from production:

- `auth.users`
- `auth.identities`
- `private.admin_users`
- `private.driver_profiles`, grouped by `approval_status`
- `private.queue_entries`, grouped by `status`
- `private.charging_monthly_stats`
- `private.admin_audit_log`

Then create a custom-format dump with a direct database connection string stored only in the operator environment:

```bash
pg_dump --dbname="$PROD_DB_URL" --format=custom --verbose --file="damteni-pre-migration.dump"
```

If the hosted role cannot dump every role definition, also export role and grant statements that the dashboard or `pg_dumpall --roles-only` can provide, and keep them with the dump.

If the project is on Pro or higher, also confirm that the latest dashboard backup completed before the migration window. Keep the logical dump even when a platform backup exists, because the logical dump is the immediate pre-migration copy.

Store the dump off the application host. Do not commit it.

### Backup verification

```bash
pg_restore --list damteni-pre-migration.dump
```

Confirm the listing includes:

- `auth.users` and `auth.identities`
- `private.driver_profiles`
- `private.admin_users`
- `private.queue_entries`
- `private.charging_monthly_stats`
- `private.admin_audit_log`
- application functions, including `public.join_queue`
- grants and policies

Restore the dump into an isolated non-production database only if a restore rehearsal is approved separately. Compare the recorded counts and a sample of password hashes, administrator ids, phone numbers, and queue timestamps.

### Restore procedure

Use restoration only when a forward corrective migration cannot recover the database.

1. Stop writes by taking the frontend offline or enabling a maintenance page.
2. Take a fresh dump of the current database so activity after the pre-migration backup is not discarded blindly.
3. Prefer restoring into a new isolated database or project for inspection.
4. Restore the verified pre-migration dump only after confirming the failure cannot be corrected forward.
5. Reconcile legitimate activity that occurred after the backup from the fresh dump or from application evidence: new registrations, approvals, phone changes, queue joins, charging starts and finishes, and audit rows.
6. Reinstall the reconciliation schedule if the restored state predates it and the release is still intended to stay live.
7. Verify login, administrator membership, queue state, and history before reopening writes.

Dashboard restore of a platform backup makes the project inaccessible until restoration completes.

### Expected recovery time

For this single-station database, logical dump verification should take minutes. A full restore and reconciliation is expected to take under one hour for the current data volume, plus the time needed to replay legitimate later activity. Dashboard restoration downtime depends on database size and must be treated as a maintenance window.

### Recovery limitations

- A restore returns the database to the backup timestamp. Later legitimate activity is lost unless it is captured and replayed.
- Storage object contents are not restored by a database backup.
- Auth provider settings, API keys, and Realtime settings are project configuration, not dump contents.
- Daily platform backups do not store passwords for custom roles.
- PITR is unavailable unless it is enabled on a paid plan.
- Restoring over production is destructive and requires explicit approval.

### Migration rollback strategy

Prefer a forward-compatible corrective migration.

- If the new frontend fails after migration, keep the migrated schema and redeploy the previous frontend. Legacy `join_queue(uuid)` remains available, so the previous frontend can join the queue again.
- If a migration fails, stop, inspect the migration history, and apply a corrective migration. Do not truncate or reseed.
- If a function grant or schedule is missing, restore that object with a forward SQL change.
- Restore the database only if schema or data is damaged and a corrective migration cannot preserve later activity.

### Frontend rollback strategy

In Netlify, republish the previous production deploy. After this migration, the previous frontend remains compatible with the database because the legacy join contract is preserved. Ask users with open tabs to reload after either deploy or rollback.

### Avoiding loss of later activity

Take the backup immediately before migration. If a restore becomes necessary, dump the live database first and replay post-backup registrations, profile changes, queue transitions, charging history, reservations created after release, and audit records. Do not restore over production while users can still write.

## Netlify configuration requirements

Repository configuration in `netlify.toml`:

- Build command: `npm run build`
- Publish directory: `dist`
- Node version: `24`
- SPA redirect: `/*` to `/index.html` with status 200

`public/_redirects` contains the same SPA fallback and is copied into `dist/_redirects`.

Required Netlify production environment variables:

- `VITE_SUPABASE_URL` set to the existing production project URL
- `VITE_SUPABASE_PUBLISHABLE_KEY` set to the production publishable key
- `VITE_CAPTCHA_SITE_KEY` and `VITE_CAPTCHA_PROVIDER` if captcha remains enabled

Do not set `VITE_LOCAL_BACKEND_ONLY` on Netlify. That variable is present only in gitignored `.env.development.local`. If it were set to `1` in production, the browser client would refuse the remote Supabase URL.

Do not set a service-role key in any `VITE_` variable.

Local production build result, using the gitignored local production env file present on this machine:

- Output: `dist/assets/index-D2yc4tyn.js` 675.02 kB, gzip 185.81 kB
- CSS: `dist/assets/index-CMYpqegE.css` 66.57 kB, gzip 16.90 kB
- Production project URL present
- Local Supabase URL absent
- Publishable key present
- Service-role key absent. The only `sb_secret_` match is the Supabase client library prefix check.
- Demo passwords and demo emails absent
- `VITE_LOCAL_BACKEND_ONLY` absent from the bundle
- Audit artifacts and seed scripts absent from `dist`
- `_redirects` present

`.env.local` and `.env.development.local` are ignored by `.env.*` and are not tracked. `.env.example` is tracked and contains placeholders only.

Netlify dashboard values were not changed and were not deployed. Confirm them immediately before the approved deployment.

## Deployment sequence

Perform these steps only after explicit production deployment approval.

1. Confirm the Supabase plan and create the pre-migration backup.
2. Verify the backup listing and record production counts.
3. Record the effective reservation cycle from the unchanged anchor.
4. Apply the six migrations in the order above.
5. Confirm migration history includes `20261213200000`.
6. Confirm existing user counts, administrator memberships, approval statuses, phone numbers, charging session, waiting entries, history, monthly statistics, and audit records match the pre-migration counts, allowing only legitimate activity that occurred during the window.
7. Confirm waiting rows created before duration support still have null estimated duration.
8. Confirm `join_queue(uuid)` and `join_queue_with_estimated_duration(integer, uuid)` exist, and `join_queue(integer, uuid)` does not.
9. Confirm the reconcile schedule exists.
10. Confirm Netlify build settings and environment variables.
11. Deploy the frontend that calls `join_queue_with_estimated_duration`.
12. Run production smoke tests.
13. Monitor errors, Realtime connections, and reconciliation logs.

Deploy the frontend after the migrations. The new frontend requires the versioned RPC. The previous frontend continues to work after the migrations because the legacy RPC remains.

## Production smoke tests

- Sign in with an existing approved driver.
- Load the queue and confirm the current charging session and waiting order.
- Join with an estimated duration and confirm the stored duration.
- Update the waiting duration and confirm queue position is unchanged.
- Confirm a legacy join from a still-open previous frontend creates a waiting entry with unknown duration.
- Start, finish, and leave according to the current queue state, without disturbing an unrelated active session.
- Open the calendar, create a reservation that satisfies the approved rules, and cancel it when the free-cancellation window allows.
- Open profile, statistics, and administrator dashboard.
- Confirm a pending account cannot join.
- Confirm a regular driver cannot call administrator RPCs.
- Confirm anonymous private RPC calls remain denied.
- Confirm phone buttons still appear for active queue contacts.

## Post-deployment monitoring

- Watch PostgREST errors for `join_queue` and `join_queue_with_estimated_duration`.
- Watch authorization failures that differ from the expected pending, suspended, and forbidden responses.
- Watch Realtime connection failures.
- Watch `cron.job_run_details` for `reconcile-charging-reservations` failures.
- Confirm idle queue pages do not produce repeated RPC traffic.
- Confirm legacy joins stop after clients have reloaded, before any later cleanup release.

## Rollback conditions

- Migration fails or production counts show unexpected loss of users, administrators, queue rows, history, statistics, or audit records.
- Existing charging session or waiting order changes without a user action.
- Both join contracts fail for approved drivers.
- New joins succeed without a valid estimated duration.
- Administrator authorization checks fail open.
- Reconciliation schedule cannot be installed and reservation state cannot advance.
- Frontend deploy serves a bundle that points at a local Supabase URL or contains a service-role key.

If only the frontend deploy fails, republish the previous frontend and leave the compatible schema in place.

## Remaining risks

- Production backup, restore, Netlify deploy, and live traffic were not exercised.
- The production Supabase plan still needs dashboard confirmation before the backup path is chosen.
- `pg_cron` installation can be skipped by the migration exception handler, so the schedule must be verified after migration.
- Legacy clients can create unknown-duration waiting entries until the deferred cleanup is approved later.
- Arrival grace still treats a reservation as no-show when exactly 30 minutes have elapsed. That boundary was left unchanged.
- Local load numbers are not a production capacity measurement.
- The effective cycle must be recomputed at the actual deployment time. The anchor must stay unchanged.
- Open browser tabs keep the previous frontend until reload. That is supported by the legacy RPC during this release.
- The first concurrent start probe ran while a local charging session from the countdown setup was still present and recorded zero charging rows. The later isolated run produced one charging row and three `CHARGER_BUSY` results.

## Local validation results

| Check | Result |
| --- | --- |
| `npm run lint` | passed |
| `npm run typecheck` | passed |
| `npm run build` | passed |
| Vitest | 19 files passed, 140 passed, 0 failed, 0 skipped |
| Playwright | 19 passed, 0 failed, 0 skipped |
| Upgrade rehearsal | preservation snapshot matched; legacy join stored null duration; versioned join stored 75; null duration rejected; pending and suspended joins rejected |
| Old-client API contract | `join_queue` with `p_request_id` succeeded and stored a null duration |
| New-client API contract | versioned join required duration, rejected invalid duration, and stored the supplied duration |
| Coexistence | mixed concurrent legacy and versioned joins succeeded with unique ranks; legacy rows stayed null; versioned rows stored 60 and 90 |
| Authorization | anonymous, pending, suspended, and non-admin calls were denied |
| Concurrent mutations | simultaneous joins kept unique ranks; simultaneous starts left one charging row; simultaneous duration updates succeeded; one overlapping reservation create succeeded; replayed leave left the driver out of the queue; 10 concurrent joins succeeded with unique ranks |
| Idle pages, 120 seconds each | queue 0 idle RPCs, calendar 0, profile 0, statistics 0, admin 0 |
| Charging countdown, 120 seconds | metrics changed from 19 seconds elapsed to 2 minutes 19 seconds elapsed; RPC count 0 |

Compatibility coverage is in `tests/join-compat.integration.test.ts`. Playwright ran against the existing local development server at `http://localhost:5173` because a second Vite process cannot start while that server holds the project lock.

## Files changed during this task

- `supabase/migrations/20261213180000_estimated_charging_duration.sql` — keep the legacy join contract and add the versioned duration RPC.
- `supabase/migrations/20261213200000_join_queue_legacy_compatibility.sql` — restore compatibility on databases that already applied the breaking local migration, and keep the release schema unambiguous.
- `artifacts/audit/deferred-migrations/retire_legacy_join_queue.sql` — future cleanup, not applied.
- `src/features/queue/api/queueApi.ts` — new clients call the versioned RPC.
- `src/types/database.ts` — typed contracts for both RPCs.
- `tests/forecast.integration.test.ts` — new-client duration calls use the versioned RPC.
- `tests/reservations.integration.test.ts` — same contract update.
- `tests/queue.integration.test.ts` — same contract update.
- `tests/join-compat.integration.test.ts` — old-client, new-client, coexistence, and authorization checks.
- `artifacts/audit/probe-concurrency-load.mjs`, `artifacts/audit/probe-security-readonly.mjs`, `artifacts/audit/probe-local.mjs` — local probes use the versioned RPC for the new contract.
- `artifacts/audit/rehearse-production-upgrade.mjs` — production-like upgrade rehearsal.
- `artifacts/audit/release-concurrency.mjs`, `artifacts/audit/release-idle.mjs`, `artifacts/audit/release-countdown.mjs`, `artifacts/audit/release-countdown-setup.mjs` — release verification scripts.
- `artifacts/audit/playwright.release.config.ts` — Playwright against the existing local server.
- `artifacts/audit/rename-join-rpc.mjs` — local rename helper used while updating the new-client contract calls.
- `artifacts/audit/rehearsal-before.json`, `artifacts/audit/rehearsal-after.json`, `artifacts/audit/production-upgrade-rehearsal.txt`
- `artifacts/audit/release-concurrency.json`, `artifacts/audit/release-idle.json`, `artifacts/audit/release-countdown.json`
- `artifacts/audit/PRODUCTION_RELEASE_PLAN.md`

Existing uncommitted feature work was preserved. The approved UI was not redesigned.

## Approval gate

Stop here. Do not commit, push, merge, deploy to Netlify, apply remote migrations, or modify production accounts or data until explicit production deployment approval is given.
