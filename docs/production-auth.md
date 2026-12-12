# Production authentication configuration

The application uses the existing remote Supabase project. Do not reset the database.

## Authentication

Drivers sign in with native Supabase Email and Password Authentication. The email address is a unique login identifier. Email verification and email delivery are not required.

Registration requires first name, last name, vehicle registration plate, email address, and password. A successful registration signs the user in immediately with the default `pending` approval status.

All users, including administrators, sign in through the same email and password form. Unauthenticated visitors can open only the sign-in and registration pages. After authentication, the application loads the role and approval status from `get_my_access`. Administrators enter the administration dashboard. Approved drivers enter the charging queue. Pending, rejected, and suspended accounts see their status and cannot read queue data.

`public.queue_public` is readable only by approved registered drivers and administrators. `get_queue_snapshot` rejects unauthenticated callers and accounts that are not approved. Pending users keep access to their own account status. A driver whose approval is revoked loses queue reads. Legacy anonymous sessions, and registered owners who are no longer approved, can still release only their own active session through `get_my_active_session`, `finish_charging`, `leave_queue`, and the legacy start action.

New drivers cannot join the queue or start charging until an administrator approves the account. Approval is stored on the account and applies on every device.

The designated administrator is stored in `private.admin_users` and is approved automatically. Other existing registered accounts are not approved by the migration. Administrator identifiers are not hardcoded in the frontend.

Forgotten passwords cannot be recovered automatically. An authenticated user can change the password after re-entering the current password.

Do not configure Resend, SMTP, or another email delivery service for this application.

## Migration

`supabase/migrations/20261212220000_email_auth_dashboard.sql` adds registered vehicle accounts, private statistics RPCs, and monthly aggregates.

`supabase/migrations/20261212231000_simplify_email_auth.sql` marks registered accounts usable without email confirmation and removes the email-verification requirement from driver authorization checks.

`supabase/migrations/20261212240000_admin_approval.sql` adds account approval statuses, grants administrator access to the designated existing account, and adds secured administration RPCs. Existing profiles, active sessions, waiting entries, history, and audit records are preserved. Only the designated administrator is approved automatically. Other registered accounts remain pending until an administrator approves them. Legacy anonymous sessions can finish their current queue entry.

`supabase/migrations/20261212250000_private_queue_access.sql` removes anonymous queue reads, restricts `queue_public` and `get_queue_snapshot` to approved drivers and administrators, and keeps owner-only release for an existing active session.

Existing anonymous queue rows were preserved. A waiting or charging anonymous session may still start, finish, or leave its current entry so the charger is not left without an owner. New queue joins require a valid, non-anonymous registered account.

Disable Anonymous Sign-Ins in the Supabase dashboard after those legacy active entries have finished.

## Required dashboard settings

1. Authentication → Providers: enable Email. Keep public email signup enabled for drivers.
2. Authentication → Providers: Confirm email may stay enabled. New registered accounts are marked usable immediately and do not depend on email delivery.
3. Authentication → Providers: set the minimum password length to 8.
4. Authentication → Attack Protection: enable Turnstile or hCaptcha, then set `VITE_CAPTCHA_SITE_KEY` and `VITE_CAPTCHA_PROVIDER`.
5. Review Auth rate limits for sign-up and sign-in.
6. Keep the service role key out of the frontend and out of Netlify `VITE_` variables.
7. Deploy the updated frontend after the database migration so the shared login and administration screens match the new RPC signatures.
8. Production build uses `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` for the existing remote project. Do not commit `.env.local`.

## Retention

Detailed completed, left, and removed queue rows stay for 90 days. Monthly aggregates keep completed session counts and recorded duration after those details are purged. Account deletion is refused while the account is waiting or charging. After deletion, that account's profile, detailed history, and monthly aggregates are removed.
