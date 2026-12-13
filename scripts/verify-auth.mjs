import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';

const env = Object.fromEntries(
  readFileSync('.env.development.local', 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.includes('='))
    .map((line) => {
      const index = line.indexOf('=');
      return [line.slice(0, index), line.slice(index + 1)];
    }),
);

const url = env.VITE_SUPABASE_URL;
const key = env.VITE_SUPABASE_PUBLISHABLE_KEY;
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(url ?? '')) {
  console.error('verify-auth refuses to run against a non-local database.');
  process.exit(1);
}

function client() {
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const stamp = Date.now();
const email = `rigis${stamp}@mailinator.com`;
const password = 'ProbePass123';
const plate = `QV${String(stamp).slice(-4)}D`;

const deviceA = client();
const signup = await deviceA.auth.signUp({
  email,
  password,
  options: {
    data: { first_name: 'ნინო', last_name: 'ბერიძე', vehicle_plate: plate },
  },
});
record(
  'registration signs the user in immediately',
  !signup.error && Boolean(signup.data.session) && Boolean(signup.data.user?.email_confirmed_at),
  signup.error?.message,
);

const deviceB = client();
const loginB = await deviceB.auth.signInWithPassword({ email, password });
record('simultaneous login device B', !loginB.error && Boolean(loginB.data.session), loginB.error?.message);

const laterLogin = client();
await deviceA.auth.signOut({ scope: 'local' });
const loginA = await laterLogin.auth.signInWithPassword({ email, password });
record('login succeeds without email verification', !loginA.error && Boolean(loginA.data.session), loginA.error?.message);

const profileA = await laterLogin.rpc('get_my_profile');
record(
  'profile belongs to signed-in account',
  !profileA.error && profileA.data?.vehiclePlate === plate && profileA.data?.email === email,
  profileA.error?.message ?? JSON.stringify(profileA.data),
);

const dashboardA = await laterLogin.rpc('get_my_dashboard', {});
record(
  'dashboard returns real account statistics',
  !dashboardA.error && dashboardA.data?.email === email && dashboardA.data?.completedSessions === 0,
  dashboardA.error?.message ?? JSON.stringify({
    completedSessions: dashboardA.data?.completedSessions,
    lifetime: dashboardA.data?.lifetimeCompletedSessions,
    chart: Array.isArray(dashboardA.data?.chart) ? dashboardA.data.chart.length : null,
  }),
);

const historyA = await laterLogin.rpc('get_my_charging_history', { p_page: 1, p_page_size: 10 });
record(
  'private history is limited to the signed-in account',
  !historyA.error && Array.isArray(historyA.data?.items) && historyA.data.items.length === 0,
  historyA.error?.message,
);

const anon = client();
const anonDashboard = await anon.rpc('get_my_dashboard', {});
record('anonymous dashboard access is rejected', Boolean(anonDashboard.error), anonDashboard.error?.message);

const anonJoin = await anon.rpc('join_queue', {});
record('unauthenticated join is rejected', Boolean(anonJoin.error), anonJoin.error?.message);

const admin = await laterLogin.rpc('admin_dashboard');
record('registered driver cannot open admin dashboard', admin.error?.message?.includes('FORBIDDEN'), admin.error?.message);

const renamed = await laterLogin.rpc('update_my_name', { p_first_name: 'ნინო', p_last_name: 'კაპანაძე' });
record('name update succeeds', !renamed.error && renamed.data?.lastName === 'კაპანაძე', renamed.error?.message);

const nextPlate = `QW${String(stamp).slice(-4)}E`;
const plateChanged = await laterLogin.rpc('update_my_vehicle_plate', { p_vehicle_plate: nextPlate.toLowerCase() });
record(
  'plate change normalizes and succeeds when idle',
  !plateChanged.error && plateChanged.data?.vehiclePlate === nextPlate,
  plateChanged.error?.message ?? plateChanged.data?.vehiclePlate,
);

const duplicate = client();
const duplicateSignup = await duplicate.auth.signUp({
  email: `rigisdup${stamp}@mailinator.com`,
  password: 'ProbePass123',
  options: {
    data: { first_name: 'ლევან', last_name: 'კაპანაძე', vehicle_plate: nextPlate.toLowerCase() },
  },
});
record('duplicate normalized plate is rejected', Boolean(duplicateSignup.error), duplicateSignup.error?.message);
if (duplicateSignup.data.session) {
  await duplicate.rpc('request_account_deletion');
}

const sessionA = await laterLogin.auth.getSession();
await laterLogin.auth.signOut({ scope: 'local' });
const stillB = await deviceB.auth.getUser();
record(
  'local sign-out leaves the other device signed in',
  Boolean(sessionA.data.session) && !stillB.error && stillB.data.user?.id === signup.data.user?.id,
  stillB.error?.message,
);
const signedBack = await laterLogin.auth.signInWithPassword({ email, password });
record('device A can sign in again after local sign-out', !signedBack.error, signedBack.error?.message);

const emailChanged = await laterLogin.rpc('update_my_email', { p_email: `rigismail${stamp}@mailinator.com` });
record(
  'email change succeeds without verification mail',
  !emailChanged.error && emailChanged.data?.email === `rigismail${stamp}@mailinator.com`,
  emailChanged.error?.message,
);
const changedEmail = `rigismail${stamp}@mailinator.com`;

const reauth = await laterLogin.auth.signInWithPassword({ email: changedEmail, password });
record('reauthentication succeeds before password change', !reauth.error, reauth.error?.message);
const passwordChange = await laterLogin.auth.updateUser({ password: 'ProbePass456' });
record('password change succeeds', !passwordChange.error, passwordChange.error?.message);

const oldPassword = await client().auth.signInWithPassword({ email: changedEmail, password: 'ProbePass123' });
record('old password is rejected after change', Boolean(oldPassword.error), oldPassword.error?.message);

const newPasswordLogin = await client().auth.signInWithPassword({ email: changedEmail, password: 'ProbePass456' });
record('new password signs in', !newPasswordLogin.error, newPasswordLogin.error?.message);

const globalOut = await deviceB.auth.signOut({ scope: 'global' });
record('sign out all devices succeeds', !globalOut.error, globalOut.error?.message);

const afterGlobal = await deviceB.auth.getUser();
record('global sign-out ends the current session', Boolean(afterGlobal.error) || !afterGlobal.data.user, afterGlobal.error?.message);

const deleter = client();
const deleterLogin = await deleter.auth.signInWithPassword({ email: changedEmail, password: 'ProbePass456' });
const deleted = await deleter.rpc('request_account_deletion');
record(
  'account deletion succeeds when the account is idle',
  !deleterLogin.error && !deleted.error && deleted.data?.deleted === true,
  deleted.error?.message ?? deleterLogin.error?.message,
);

const afterDelete = await client().auth.signInWithPassword({ email: changedEmail, password: 'ProbePass456' });
record('deleted account cannot sign in', Boolean(afterDelete.error), afterDelete.error?.message);

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
