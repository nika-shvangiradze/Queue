# Final Pre-Production Audit

Date: 2026-12-13  
Branch: `feature/charging-reservations`  
HEAD at audit start: `2906fa0 Add phone contacts and direct calling`  
Scope: local audit only. No commit, push, Netlify deploy, or remote migration was performed.

## Executive summary

The Damteni EV charging application was audited against local Supabase only. Genuine defects were reproduced and fixed locally. Existing uncommitted work was preserved.

Overall status: the application is suitable for production review, with a coordinated deployment required because `join_queue` now requires an estimated duration.

Critical findings fixed in this audit:

- Duplicate initialization RPCs on production queue load.
- Development scripts that could read the remote project URL from `.env.local`.
- A production preview on localhost that could otherwise use the remote URL from `.env.local`.
- Escape did not close the estimated-duration, departure, and booking dialogs when focus remained on the opening control.
- The calendar information dialog scrolled its title out of view on a short mobile viewport.
- Opening an evening booking slot used a default end time that exceeded the 9-hour maximum.
- A slot start with seconds was truncated to the minute, so the first available minute could fail the 48-hour check.

No P0 issue remains open from the local checks.

Remaining risks:

- `join_queue` signature change can break the currently deployed frontend if migrations are applied before the matching frontend.
- Local load numbers do not guarantee production capacity.
- Arrival grace uses `>= start + 30 minutes`, so a reservation is marked no-show when exactly 30 minutes have elapsed. This boundary was left unchanged.
- Production hosting, remote backups, and live traffic were not exercised.

Verdict: `READY FOR PRODUCTION REVIEW`

## Environment protection

- Current branch is `feature/charging-reservations`.
- Working tree already contained modified and untracked feature work. Those changes were preserved.
- Development uses `.env.development.local`, which points at `http://127.0.0.1:54321` and sets `VITE_LOCAL_BACKEND_ONLY=1`.
- `.env.local` points at the remote project. It was not used for audit traffic.
- Vite development precedence loads `.env.development.local` over `.env.local`.
- Integration tests load `.env.development.local` and refuse a non-local URL.
- The browser client refuses a non-local URL in development, when `VITE_LOCAL_BACKEND_ONLY=1`, and when the page host is `localhost` or `127.0.0.1`.
- Production build used process environment values from `.env.development.local`. The built bundle does not contain the remote project ref.
- Measured browser hosts were only the local app origin and `127.0.0.1:54321`.
- `scripts/verify-auth.mjs` and `scripts/check-realtime-privacy.mjs` now load `.env.development.local` and exit for a non-local URL.
- `scripts/create-admin.mjs` exits when the configured host is not local.
- Local Supabase was used exclusively. Production accounts, queue entries, and charging history were not modified.

## Architecture review

The application is a React 19 + Vite client using React Router, TanStack Query, and one browser Supabase client for the signed-in driver session.

Reviewed areas:

- Entry point `src/main.tsx` keeps React StrictMode enabled.
- Routing and protected routes gate approved accounts.
- `AuthProvider` loads access, clears user caches on sign-out, and does not refetch unrelated data on token refresh.
- Queue, reservation, profile, statistics, and admin data are fetched by page-level hooks.
- Realtime channels are shared by scope and released when the last listener unmounts.
- Database access goes through SECURITY DEFINER RPCs. Private tables have RLS enabled.
- Forecast timestamps are derived on the client and are not persisted.
- Countdown values update from local timers.

No architectural rewrite was justified. StrictMode was not disabled.

## Network performance

Measurements distinguish RPC calls, CORS preflight, authentication requests, static assets, and WebSocket traffic. Local Supabase requests in these measurements produced 0 CORS preflight requests.

### Before-and-after measurements

Development idle baseline, origin `http://127.0.0.1:5174`, 120 seconds, captured before the initialization deduplication:

| Page | Load HTTP | Load RPC | Load auth | Load CORS | Idle HTTP | Idle RPC | Idle requests/min |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Queue | 100 | 9 | 1 | 0 | 0 | 0 | 0 |
| Calendar | 186 | 10 | 1 | 0 | 0 | 0 | 0 |
| Profile | 188 | 10 | 1 | 0 | 0 | 0 | 0 |
| Statistics | 187 | 10 | 1 | 0 | 0 | 0 | 0 |
| Admin | 185 | 9 | 1 | 0 | 0 | 0 | 0 |

Development queue load RPCs before the fix: `get_my_access` 2, `get_queue_snapshot` 2, `get_active_queue_contact_flags` 2, `get_my_profile` 1, `get_queue_forecast_context` 1, `get_next_reservation` 1.

Production preview after fixes, origin `http://127.0.0.1:4173`, 120 seconds:

| Page | Load HTTP | Load RPC | Load auth | Load CORS | Load bytes | Idle HTTP | Idle RPC | Idle bytes | Idle requests/min | Realtime sockets |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Queue | 20 | 6 | 1 | 0 | 840591 | 0 | 0 | 0 | 0 | 1 |
| Calendar | 31 | 9 | 1 | 0 | 842778 | 0 | 0 | 0 | 0 | 2 |
| Profile | 33 | 9 | 1 | 0 | 840359 | 0 | 0 | 0 | 0 | 2 |
| Statistics | 32 | 9 | 1 | 0 | 841528 | 0 | 0 | 0 | 0 | 2 |
| Admin | 30 | 8 | 1 | 0 | 851441 | 0 | 0 | 0 | 0 | 2 |

Production queue load after fixes: one each of `get_my_access`, `get_queue_snapshot`, `get_active_queue_contact_flags`, `get_my_profile`, `get_queue_forecast_context`, and `get_next_reservation`.

Calendar, profile, statistics, and admin idle measurements used a full document navigation after login, so those loads include a second `get_my_access`. That is initialization after reload, not an idle loop. Admin reload also repeated contact flags, profile, and `admin_dashboard` once.

Client-side navigation after fixes:

| Step | RPCs |
| --- | --- |
| Login to queue | one each of access, snapshot, contact flags, profile, forecast context, next reservation |
| Calendar | `get_reservation_eligibility`, `get_reservation_calendar` |
| Profile | `get_my_reservation`; cached profile reused |
| Statistics | `get_my_dashboard`, `get_my_charging_history` |
| Return to queue | snapshot, contact flags, next reservation because `refetchOnMount: 'always'` |
| Second calendar visit | none |

Repeated navigation later also refetched statistics on each visit. Calendar was reused from cache on the second visit. Returning to the queue also refreshed forecast context on one of the later visits.

### Removed duplicate requests

- `fetchMyAccess` now shares one in-flight promise, so login and `AuthProvider` initialization no longer issue two concurrent `get_my_access` calls.
- The first queue Realtime `SUBSCRIBED` refresh is skipped when the initial snapshot fetch is already in flight or completed after the subscription effect started. A missed gap or error still refreshes.
- Opening and closing the join dialog produced 0 RPCs.
- Opening the departure dialog fetched `get_allowed_charging_end_time` once. The open dialog then made 0 RPCs for 3 seconds. Closing it made 0 RPCs. The closed dialog made 0 RPCs for the following 3 seconds.

### Remaining necessary requests

- Queue mutations refresh contact flags, forecast context, and next reservation. Duration update also refetched the snapshot once.
- Reservation create refreshed eligibility and calendar, including a follow-up refresh: `create_reservation`, then eligibility and calendar twice.
- Reservation cancel refreshed eligibility and calendar, including follow-up refreshes.
- Returning from a background tab on the calendar refreshed eligibility and calendar.
- Reconnect after offline mode issued `get_my_access`.
- A second session observed a queue join through Realtime and refetched snapshot, contact flags, forecast context, and next reservation. The second session saw the new waiting entry.
- Token refresh and WebSocket heartbeats are allowed. Idle pages produced no HTTP requests during the 120-second windows, so heartbeats did not appear as HTTP traffic.

### Countdown

Active charging countdown for 120 seconds changed elapsed time from `1 სთ 28 წთ` to `1 სთ 30 წთ` and remaining time into overdue `12 წმ`. RPCs during that window: 0.

The Playwright idle queue test also waited 120 seconds and passed.

### RPC inventory

Called by the client:

- Auth and access: `get_my_access`, `validate_registration_input`, `update_my_email`
- Queue: `get_queue_snapshot`, `get_my_active_session`, `join_queue`, `update_estimated_duration`, `get_queue_forecast_context`, `start_charging`, `finish_charging`, `leave_queue`
- Contacts: `get_active_queue_contact_flags`, `get_queue_contact`
- Reservations: `get_reservation_calendar`, `get_my_reservation`, `get_reservation_eligibility`, `get_next_reservation`, `get_allowed_charging_end_time`, `create_reservation`, `cancel_reservation`, `claim_reservation`, `admin_list_reservations`, `admin_cancel_reservation`
- Profile and statistics: `get_my_profile`, `update_my_name`, `update_my_phone`, `update_my_vehicle_plate`, `request_account_deletion`, `get_my_dashboard`, `get_my_charging_history`
- Administration: `admin_dashboard`, `admin_list_users`, `admin_user_history`, `admin_set_account_status`, `admin_remove_waiting`, `admin_terminate_charging`, `admin_reorder_waiting`, `admin_purge_history`, `admin_update_estimated_duration`

`get_allowed_charging_end_time` is enabled only while the departure dialog is open.

Administrator datasets are requested from the admin page. Driver security probes confirmed admin RPCs return `FORBIDDEN`.

### Realtime subscription inventory

- `account-status-<userId>` from `AuthProvider`
- `queue-public-changes-<scope>` shared by queue listeners
- `reservation-public-changes-<scope>` shared by reservation listeners, also watching `queue_public`
- `admin-queue-public-changes` on the admin page

Production queue login joined 3 channels. Admin login joined 2 channels. No duplicate channel joins were observed on the production queue load after the fix.

The no-op public reservation write skip remains in place, so unchanged published rows do not emit a new Realtime update.

## Database

All 16 local migrations are applied, from `20261212120000` through `20261213190000`.

EXPLAIN ANALYZE on the current local dataset used sequential scans because the tables are small:

- Waiting queue order: execution time 0.122 ms
- Active reservation ranges: execution time 0.126 ms
- Completed history for one user, after 40 synthetic completed rows: execution time 0.381 ms

No index was added. The current plans do not show a missing-index problem at this size.

Queue and reservation mutations use advisory lock `742001`. Concurrent joins, starts, duration updates, and overlapping reservations kept one charging row, unique waiting ranks, and one successful overlapping create.

Reconciliation is scheduled every minute as `reconcile-charging-reservations`. The public reservation sync skips writes when published values are unchanged.

Synthetic completed history created by the load probe was removed after identification. Monthly stats for that synthetic batch were removed with those rows. Real history was not deleted.

### Migration readiness

Clean install on a separate local database applied all 16 migrations in order. The clean database contained the restored auth users and no profiles, because restoring existing auth rows does not replay signup triggers.

Upgrade rehearsal cloned the local database, removed reservation and duration objects to represent the previous schema, then applied migrations from `20261213120000` through `20261213190000`.

Preserved after upgrade:

- 9 users
- 9 profiles
- 1 queue entry
- 9 profiles with phone numbers
- 1 administrator row
- 1 legacy waiting entry with a null estimated duration

`pg_cron` can be installed only in the `postgres` database. The reservation migration catches that failure and continues. The live local `postgres` database has the minute schedule installed.

The temporary rehearsal databases were dropped afterwards. The working local database was not reset.

Deployment order constraint: `20261213180000_estimated_charging_duration.sql` drops `join_queue(uuid)` and creates `join_queue(integer, uuid)`. A frontend that still calls the old signature will fail after that migration and before the matching frontend is deployed.

## Security

Read-only probes against local Supabase:

- Anonymous calls to private queue, reservation, profile, contact, and admin RPCs were denied.
- `admin_register_local` is denied for anonymous and driver callers.
- A pending account cannot join, read the calendar, read the snapshot, or read contacts.
- A regular driver cannot call admin dashboard, user list, reservation list, or history purge.
- Snapshot and public projections did not expose phone, email, plate, or user id.
- Duration update while not waiting returned `NOT_IN_QUEUE`.
- Duration `10` returned `INVALID_DURATION`.

Additional checks:

- Every SECURITY DEFINER function in `public` and `private` has a configured `search_path`.
- Application tables have RLS enabled.
- `validate_registration_input` is executable by `anon`, which is required for registration validation.
- Administrator authorization is database-backed through `private.admin_users`.
- The browser bundle does not contain a service-role key.
- Source files under `src` do not write application data to `console`.
- `npm audit --omit=dev` reported 0 vulnerabilities. No dependency upgrade was applied.

## Functional correctness

Queue and charging behavior is covered by integration and Playwright tests, plus the concurrency probe.

Concurrency results:

- Simultaneous joins succeeded, waiting ranks stayed unique, and duplicate joins left one entry for the same driver.
- Simultaneous starts produced one success, one `NOT_YOUR_TURN`, and two `CHARGER_BUSY`, with one charging row.
- Simultaneous duration updates succeeded and ranks stayed unique.
- Overlapping reservations produced one create and one `RESERVATION_OVERLAP`.
- A replayed leave succeeded twice and left the driver out of the queue.

Forecast unit and integration tests cover FIFO order, reservation gaps, overnight charging, adjacent and blocked reservations, early completion uncertainty, overdue uncertainty, legacy unknown duration, reservation owner not counted twice, admin order, and cancelled holds.

Reservation integration tests cover:

- 47 hours 59 minutes rejected and exactly 48 hours accepted
- exactly 9 hours accepted and longer ranges rejected
- cancellation exactly 3 hours before start treated as free
- cancellation at 2 hours 59 minutes recorded as late with cooldown
- no-show after the grace window
- reservation starting exactly 14 days after the previous consuming start accepted, and one minute earlier rejected
- cycle index 0 on the anchor date, still cycle 0 at `2026-12-26T19:59:00.000Z`, and cycle 1 at `2026-12-26T20:00:00.000Z`
- next-cycle rejection, bookings closed in the final 48 hours of a cycle
- cooldown surviving cycle change
- early cancellation restoring eligibility
- occupied overdue charger leaving the reservation blocked rather than marking the charger free
- adjacent reservations allowed
- overnight reservations accepted

The occupied-charger test confirms a reservation is blocked while the previous driver still occupies the charger, and no cooldown is applied in that blocked state.

## Frontend

Responsive overflow was measured at 320, 360, 375, 390, 414, 430, 768, 1024, 1440, and 1920 pixels, with root overflow temporarily set to visible. Login, registration, queue, join dialog, calendar, profile, statistics, admin, and admin queue had overflow count 0 at every width.

Duration edit, calendar information, and booking dialogs had overflow count 0 at 320, 390, and 1440. The cancellation dialog was inspected at 390 and remained readable, with dark text on a light dialog.

Screenshots are in `artifacts/audit/`, including queue, status card, join dialog, calendar, profile, admin, booking, duration edit, and calendar information views.

The approved active charging card kept the dark green treatment, driver name, phone button, charger illustration, progress bar, and elapsed/remaining indicators. `StatusCard` changed only to own its local clock through `useNow`. Before-and-after screenshots differ because the session progressed into the overdue state during the 120-second countdown measurement. The card structure, colors, and layout remain the approved design.

Compact waiting cards, light-green current-user highlighting, forecast text, and far-right phone buttons remain. The removed Upcoming Reservation and My Reservation cards were not restored on the queue page.

Bundle results:

- Earlier production build: JS 673.87 kB, gzip 185.51 kB
- After request deduplication: JS 674.07 kB, gzip 185.57 kB
- Final production build: `index-Dw-8KWUY.js` 674.98 kB, gzip 185.79 kB
- CSS `index-CMYpqegE.css` 66.57 kB, gzip 16.90 kB

The build reports a chunk larger than 500 kB. Route splitting was not added because a measured runtime problem was not demonstrated.

React render counts were not instrumented with a profiler. Countdown updates are isolated in `useNow` consumers, and the 120-second countdown produced no network requests.

## Testing

| Check | Result |
| --- | --- |
| `npm run lint` | passed |
| `npm run typecheck` | passed |
| `npm run build` | passed |
| Vitest | 18 files passed, 134 passed, 0 failed, 0 skipped |
| Playwright | 19 passed, 0 failed, 0 skipped |

`npm run test:e2e` could not start its own Vite server because the existing local development server holds the Vite command lock. The same suite was executed with `artifacts/audit/playwright.audit.config.ts` against `http://127.0.0.1:5174`.

Regression coverage added for:

- Escape closing the estimated-duration dialog
- Calendar information title remaining visible at 320×640
- Evening booking slot opening with a valid default duration

Concurrency and load results are in `artifacts/audit/concurrency-load-current.json`.

Snapshot load, local only:

| Concurrent users | Wall time | p95 | Errors |
| ---: | ---: | ---: | ---: |
| 10 | 108.6 ms | 108.3 ms | 0 |
| 25 | 277.9 ms | 272.0 ms | 0 |
| 50 | 612.8 ms | 608.5 ms | 0 |

10 concurrent joins succeeded with unique ranks. These local numbers are not a production capacity claim. No immediate scaling change is required for the current single-station workload, but production capacity must be confirmed separately.

## Issues

### P1 — Duplicate initialization requests

- Root cause: login and `AuthProvider` both requested access, and the first Realtime subscribe refreshed the snapshot while the initial fetch was still current.
- Affected files: `src/features/auth/api/accessApi.ts`, `src/features/queue/hooks/useQueueSnapshot.ts`
- Reproduction: production queue load requested access, snapshot, and contact flags twice.
- Fix: share the in-flight access request, and skip the first subscribe refresh when the initial snapshot is already current.
- Regression: production queue load measured one call each. The existing idle Playwright test still passes.
- Result: production queue load RPCs reduced from the duplicated initialization set to 6 calls.

### P1 — Local development could be pointed at the remote project by helper scripts

- Root cause: auth verification scripts read `.env.local`, and admin creation accepted any configured URL.
- Affected files: `scripts/verify-auth.mjs`, `scripts/check-realtime-privacy.mjs`, `scripts/create-admin.mjs`, `src/shared/lib/supabase.ts`
- Reproduction: those scripts previously loaded the remote URL from `.env.local`.
- Fix: load local development env, refuse non-local hosts, and refuse a non-local URL when the browser host is local.
- Regression: isolation checks during measurement observed only local hosts.
- Result: audit traffic stayed on `127.0.0.1`.

### P2 — Escape did not close dialogs when focus stayed outside the form

- Root cause: Escape handling lived on the form, and opening the dialog left focus on the button.
- Affected files: `DurationDialog.tsx`, `DepartureDialog.tsx`, `BookingSheet.tsx`
- Reproduction: after opening the join dialog, Escape left the dialog open.
- Fix: focus the dialog and listen for Escape on `window` while it is open.
- Regression: `estimated duration dialog closes with Escape`
- Result: Escape closed the duration dialog, and booking Escape also closed the booking dialog.

### P2 — Calendar information dialog hid its title on a short mobile viewport

- Root cause: opening the dialog focused the close button, which scrolled the title above the visible area.
- Affected file: `src/features/reservations/pages/CalendarPage.tsx`
- Reproduction: at 320×640, title top was -290 and `scrollTop` was 345.
- Fix: focus the dialog with `preventScroll`.
- Regression: `calendar info dialog keeps its title visible on a short mobile viewport`
- Result: title top became 55 and `scrollTop` became 0.

### P2 — Evening booking slot opened with an invalid default duration

- Root cause: the booking sheet defaulted the end time to 09:00. A start of 20:44 with end 09:00 was treated as overnight and exceeded 9 hours.
- Affected file: `src/features/reservations/components/BookingSheet.tsx`
- Reproduction: opening the 20:44–24:00 slot showed the 9-hour error and disabled confirmation.
- Fix: default the end time to one hour after the selected start. An 08:00 start still defaults to 09:00.
- Regression: unit expectations for `addMinutesToClock`, and `evening booking slot opens with a valid default duration`
- Result: the evening dialog opened with a 1-hour range. Confirmation still depends on the other booking rules.

### P2 — Slot start seconds were dropped, so the first available minute could be too soon

- Root cause: the picker stores minute precision. A range starting at 20:45:30 was offered as 20:45, which can be earlier than the 48-hour boundary.
- Affected file: `src/features/reservations/pages/CalendarPage.tsx`
- Reproduction: the evening available slot opened at the truncated minute and failed the 48-hour check.
- Fix: if the slot start has seconds or milliseconds, select the next minute.
- Regression: the evening booking regression now opens with confirmation enabled when the slot is otherwise bookable.
- Result: booking dialog opened at 20:52–21:52 and created successfully.

### P3 — Optional improvements not implemented

- Split the production bundle by route.
- Reduce the extra eligibility/calendar refresh that follows create and cancel.
- Add Escape handling to confirmation dialogs that currently close with explicit buttons.
- Confirmation dialogs remain usable without Escape.

## Changed files

Audit changes:

- `src/features/auth/api/accessApi.ts` — deduplicate concurrent access requests.
- `src/features/queue/hooks/useQueueSnapshot.ts` — avoid the duplicate first-subscribe refresh.
- `src/shared/lib/supabase.ts` — refuse a non-local backend on localhost.
- `scripts/verify-auth.mjs` — use local development env and refuse remote URLs.
- `scripts/check-realtime-privacy.mjs` — same isolation guard.
- `scripts/create-admin.mjs` — refuse a non-local target.
- `src/features/queue/components/DurationDialog.tsx` — Escape closes the dialog from outside the form.
- `src/features/queue/components/DepartureDialog.tsx` — same Escape handling.
- `src/features/reservations/components/BookingSheet.tsx` — Escape handling and a one-hour default duration.
- `src/features/reservations/pages/CalendarPage.tsx` — keep the information dialog title visible, and round a fractional slot start up to the next minute.
- `src/features/reservations/lib/timePicker.test.ts` — cover the one-hour default clock math.
- `e2e/audit-regressions.spec.ts` — regression coverage for Escape, calendar information visibility, and evening booking defaults.
- `artifacts/audit/**` — measurement scripts, results, screenshots, and this report.

Other modified and untracked files were already present as uncommitted feature work and were preserved.

## Remaining limitations

- Production capacity, Netlify behavior, and remote backup restore were not tested.
- Render counts were not collected with a React profiler.
- The default `npm run test:e2e` command cannot start a second Vite process while the local development server is running. The suite itself passed against the local audit server.
- Charging departure dialog measurement succeeded later in the flow run. The first dialog pass found departure unavailable because the charger was occupied.
- Exact 30-minute grace behavior was reviewed in SQL. The existing test marks a no-show after 31 minutes. The exact-instant policy was not changed.
- A physically occupied charger is not marked free merely because the declared departure time has passed. This was verified by the blocked-reservation test.
- Multiple-tab suspension for several minutes was approximated by visibility and offline/reconnect checks, not by an actual long browser sleep.

## Deployment plan

1. Take a production database backup and confirm it can be restored.
2. Put the release in a short maintenance window, or accept that joins will fail between the duration migration and the frontend deploy.
3. Apply migrations in chronological order, ending with `20261213190000_admin_dashboard_estimated_duration.sql`.
4. Confirm existing administrators, phone numbers, charging history, statistics, and legacy waiting rows remain.
5. Confirm the reconcile schedule exists.
6. Deploy the matching frontend immediately afterwards.
7. Smoke test login, queue snapshot, join with duration, duration update, calendar, booking, cancellation, profile, statistics, and admin access.
8. Confirm anonymous and regular-driver admin calls remain denied.
9. Watch RPC errors, Realtime connections, and reconcile logs after release.
10. If the frontend deploy fails, keep the previous frontend offline until the matching build is available, or restore the database backup if a migration must be reversed. The duration migration changes the join signature, so rolling back only the frontend is not sufficient after that migration.

## Final verdict

`READY FOR PRODUCTION REVIEW`
