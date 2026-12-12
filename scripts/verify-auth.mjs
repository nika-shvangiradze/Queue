import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';

const env = Object.fromEntries(
  readFileSync('.env.local', 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.includes('='))
    .map((line) => {
      const index = line.indexOf('=');
      return [line.slice(0, index), line.slice(index + 1)];
    }),
);

const url = env.VITE_SUPABASE_URL;
const key = env.VITE_SUPABASE_PUBLISHABLE_KEY;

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

const email = 'rigis1797100278940@mailinator.com';
const password = 'ProbePass123';

const deviceA = client();
const deviceB = client();

const loginA = await deviceA.auth.signInWithPassword({ email, password });
record('login device A', !loginA.error && Boolean(loginA.data.session), loginA.error?.message);

const loginB = await deviceB.auth.signInWithPassword({ email, password });
record('simultaneous login device B', !loginB.error && Boolean(loginB.data.session), loginB.error?.message);

const profileA = await deviceA.rpc('get_my_profile');
record(
  'profile belongs to signed-in account',
  !profileA.error && profileA.data?.vehiclePlate === 'QB8940C' && profileA.data?.email === email,
  profileA.error?.message ?? JSON.stringify(profileA.data),
);

const dashboardA = await deviceA.rpc('get_my_dashboard', {});
record(
  'dashboard returns real account statistics',
  !dashboardA.error && dashboardA.data?.email === email && dashboardA.data?.completedSessions === 0,
  dashboardA.error?.message ?? JSON.stringify({
    completedSessions: dashboardA.data?.completedSessions,
    lifetime: dashboardA.data?.lifetimeCompletedSessions,
    chart: Array.isArray(dashboardA.data?.chart) ? dashboardA.data.chart.length : null,
  }),
);

const historyA = await deviceA.rpc('get_my_charging_history', { p_page: 1, p_page_size: 10 });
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

const admin = await deviceA.rpc('admin_dashboard');
record('registered driver cannot open admin dashboard', admin.error?.message?.includes('FORBIDDEN'), admin.error?.message);

const renamed = await deviceA.rpc('update_my_name', { p_first_name: 'ნინო', p_last_name: 'კაპანაძე' });
record('name update succeeds', !renamed.error && renamed.data?.lastName === 'კაპანაძე', renamed.error?.message);

const plateChanged = await deviceA.rpc('update_my_vehicle_plate', { p_vehicle_plate: 'qc-111-dd' });
record(
  'plate change normalizes and succeeds when idle',
  !plateChanged.error && plateChanged.data?.vehiclePlate === 'QC111DD',
  plateChanged.error?.message ?? plateChanged.data?.vehiclePlate,
);

const stamp = Date.now();
const duplicate = client();
const duplicateSignup = await duplicate.auth.signUp({
  email: `rigisdup${stamp}@mailinator.com`,
  password: 'ProbePass123',
  options: {
    data: { first_name: 'ლევან', last_name: 'კაპანაძე', vehicle_plate: 'qc 111 dd' },
  },
});
record('duplicate normalized plate is rejected', Boolean(duplicateSignup.error), duplicateSignup.error?.message);

const passwordChange = await deviceA.auth.updateUser({ password: 'ProbePass456' });
record('password change succeeds', !passwordChange.error, passwordChange.error?.message);

const oldPassword = await client().auth.signInWithPassword({ email, password: 'ProbePass123' });
record('old password is rejected after change', Boolean(oldPassword.error), oldPassword.error?.message);

const newPasswordLogin = await client().auth.signInWithPassword({ email, password: 'ProbePass456' });
record('new password signs in', !newPasswordLogin.error, newPasswordLogin.error?.message);

const recovery = await client().auth.resetPasswordForEmail(email, {
  redirectTo: 'http://localhost:5173/reset-password',
});
record('password recovery request is accepted', !recovery.error, recovery.error?.message);

const sessionA = await deviceA.auth.getSession();
await deviceA.auth.signOut({ scope: 'local' });
const stillB = await deviceB.auth.getUser();
record(
  'local sign-out leaves the other device signed in',
  Boolean(sessionA.data.session) && !stillB.error && stillB.data.user?.email === email,
  stillB.error?.message,
);

const globalOut = await deviceB.auth.signOut({ scope: 'global' });
record('sign out all devices succeeds', !globalOut.error, globalOut.error?.message);

const afterGlobal = await deviceB.auth.getUser();
record('global sign-out ends the current session', Boolean(afterGlobal.error) || !afterGlobal.data.user, afterGlobal.error?.message);

const deleter = client();
const deleterLogin = await deleter.auth.signInWithPassword({ email, password: 'ProbePass456' });
const deleted = await deleter.rpc('request_account_deletion');
record(
  'account deletion succeeds when the account is idle',
  !deleterLogin.error && !deleted.error && deleted.data?.deleted === true,
  deleted.error?.message ?? deleterLogin.error?.message,
);

const afterDelete = await client().auth.signInWithPassword({ email, password: 'ProbePass456' });
record('deleted account cannot sign in', Boolean(afterDelete.error), afterDelete.error?.message);

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
