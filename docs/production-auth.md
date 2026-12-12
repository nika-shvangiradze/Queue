# Production authentication configuration

The application uses the existing remote Supabase project. Do not reset the database.

## Migration

`supabase/migrations/20261212220000_email_auth_dashboard.sql` adds registered vehicle accounts, private statistics RPCs, and monthly aggregates.

Existing anonymous queue rows were preserved. A waiting or charging anonymous session may still start, finish, or leave its current entry so the charger is not left without an owner. New queue joins require a confirmed registered account.

Disable Anonymous Sign-Ins in the Supabase dashboard after those legacy active entries have finished.

## Required dashboard settings

1. Authentication → Providers: enable Email. Keep public email signup enabled for drivers.
2. Authentication → Providers: enable Confirm email so a new account cannot sign in before verification.
3. Authentication → Providers: set the minimum password length to 8.
4. Authentication → URL Configuration:
   - Site URL: the production Netlify origin.
   - Redirect URLs:
     - `http://localhost:5173/auth/callback`
     - `http://127.0.0.1:5173/auth/callback`
     - `http://localhost:5173/reset-password`
     - `http://127.0.0.1:5173/reset-password`
     - `https://<your-netlify-site>/auth/callback`
     - `https://<your-netlify-site>/reset-password`
5. Authentication → Email templates: paste the Georgian templates from `supabase/templates`.
6. Authentication → SMTP: configure a custom SMTP provider before production use. The built-in mailer is rate-limited and is not suitable for driver verification or password recovery.
7. Authentication → Attack Protection: enable Turnstile or hCaptcha, then set `VITE_CAPTCHA_SITE_KEY` and `VITE_CAPTCHA_PROVIDER`.
8. Review Auth rate limits for sign-up, sign-in, email sending, and token verification.
9. Keep the service role key out of the frontend and out of Netlify `VITE_` variables.

## Email delivery

Verification, password recovery, and email-change messages are sent by Supabase Auth. Delivery depends on SMTP configuration, sender identity, and the redirect allow-list. Until custom SMTP is configured, messages may be delayed, rejected, or limited.

## Retention

Detailed completed, left, and removed queue rows stay for 90 days. Monthly aggregates keep completed session counts and recorded duration after those details are purged. Account deletion is refused while the account is waiting or charging. After deletion, that account's profile, detailed history, and monthly aggregates are removed.

## Manual checks that depend on email

Open a verification link from the delivered message, then sign in. Password recovery must be completed from the emailed link. These steps need a reachable inbox and working SMTP.
