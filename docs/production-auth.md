# Production authentication configuration

The application uses the existing remote Supabase project. Do not reset the database.

## Authentication

Drivers sign in with native Supabase Email and Password Authentication. The email address is a unique login identifier. Email verification and email delivery are not required.

Registration requires first name, last name, vehicle registration plate, email address, and password. A successful registration signs the user in immediately.

Forgotten passwords cannot be recovered automatically. An authenticated user can change the password after re-entering the current password.

Do not configure Resend, SMTP, or another email delivery service for this application.

## Migration

`supabase/migrations/20261212220000_email_auth_dashboard.sql` adds registered vehicle accounts, private statistics RPCs, and monthly aggregates.

`supabase/migrations/20261212231000_simplify_email_auth.sql` marks registered accounts usable without email confirmation and removes the email-verification requirement from driver authorization checks.

Existing anonymous queue rows were preserved. A waiting or charging anonymous session may still start, finish, or leave its current entry so the charger is not left without an owner. New queue joins require a valid, non-anonymous registered account.

Disable Anonymous Sign-Ins in the Supabase dashboard after those legacy active entries have finished.

## Required dashboard settings

1. Authentication → Providers: enable Email. Keep public email signup enabled for drivers.
2. Authentication → Providers: Confirm email may stay enabled. New registered accounts are marked usable immediately and do not depend on email delivery.
3. Authentication → Providers: set the minimum password length to 8.
4. Authentication → Attack Protection: enable Turnstile or hCaptcha, then set `VITE_CAPTCHA_SITE_KEY` and `VITE_CAPTCHA_PROVIDER`.
5. Review Auth rate limits for sign-up and sign-in.
6. Keep the service role key out of the frontend and out of Netlify `VITE_` variables.

## Retention

Detailed completed, left, and removed queue rows stay for 90 days. Monthly aggregates keep completed session counts and recorded duration after those details are purged. Account deletion is refused while the account is waiting or charging. After deletion, that account's profile, detailed history, and monthly aggregates are removed.
