import { createClient } from '@supabase/supabase-js';
import { execFileSync } from 'node:child_process';

const url = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const serviceRole =
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU';

function assertLocal(target) {
  const parsed = new URL(target);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error('Refusing to seed a non-local database.');
  }
}

assertLocal(url);

const admin = createClient(url, serviceRole, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const password = 'DemoPass123!';

const people = [
  { email: 'admin.demo@damteni.local', first: 'ადმინი', last: 'დემო', plate: 'ADM100A', phone: '555100001', admin: true },
  { email: 'nino.demo@damteni.local', first: 'ნინო', last: 'ბერიძე', plate: 'NIN101A', phone: '555100002' },
  { email: 'giorgi.demo@damteni.local', first: 'გიორგი', last: 'კაპანაძე', plate: 'GIO102A', phone: '555100003' },
  { email: 'ana.demo@damteni.local', first: 'ანა', last: 'გელაშვილი', plate: 'ANA103A', phone: '555100004' },
  { email: 'luka.demo@damteni.local', first: 'ლუკა', last: 'მაისურაძე', plate: 'LUK104A', phone: '555100005' },
  { email: 'mariam.demo@damteni.local', first: 'მარიამ', last: 'ჩიქოვანი', plate: 'MAR105A', phone: '555100006' },
  { email: 'dato.demo@damteni.local', first: 'დათო', last: 'ლომიძე', plate: 'DAT106A', phone: '555100007' },
  { email: 'pending.demo@damteni.local', first: 'პეტრე', last: 'მოლოდინი', plate: 'PEN107A', phone: '555100008', status: 'pending' },
  { email: 'blocked.demo@damteni.local', first: 'ია', last: 'შეჩერებული', plate: 'SUS108A', phone: '555100009', status: 'suspended' },
];

async function ensureUser(person) {
  const created = await admin.auth.admin.createUser({
    email: person.email,
    password,
    email_confirm: true,
    user_metadata: {
      first_name: person.first,
      last_name: person.last,
      vehicle_plate: person.plate,
      phone: person.phone,
    },
  });

  let userId = created.data.user?.id;
  if (!userId) {
    const listed = await admin.auth.admin.listUsers({ perPage: 200 });
    userId = listed.data.users.find((user) => user.email === person.email)?.id;
  }
  if (!userId) {
    throw new Error(`Could not create ${person.email}: ${created.error?.message ?? 'unknown'}`);
  }
  return userId;
}

function sql(statement) {
  execFileSync(
    'docker',
    ['exec', '-i', 'supabase_db_rigis_martva', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    { stdio: 'inherit' },
  );
}

function lit(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

const ids = {};
for (const person of people) {
  ids[person.email] = await ensureUser(person);
  sql(`
    UPDATE private.driver_profiles
    SET approval_status = ${lit(person.status ?? 'approved')},
        approval_updated_at = clock_timestamp(),
        phone_e164 = ${lit('+995' + person.phone)}
    WHERE user_id = ${lit(ids[person.email])}::uuid;
  `);
  if (person.admin) {
    sql(`
      INSERT INTO private.admin_users (user_id)
      VALUES (${lit(ids[person.email])}::uuid)
      ON CONFLICT (user_id) DO NOTHING;
    `);
  }
}

const scenario = process.argv[2] ?? 'default';

sql(`
  DELETE FROM private.charging_reservations;
  DELETE FROM private.queue_entries;
  UPDATE private.app_clock SET frozen_at = NULL WHERE id;
`);

function profileId(email) {
  return `(SELECT id FROM private.driver_profiles WHERE user_id = ${lit(ids[email])}::uuid)`;
}

function insertReservation(email, startSql, endSql, status, extra = '') {
  const name = people.find((person) => person.email === email);
  sql(`
    INSERT INTO private.charging_reservations (
      user_id, profile_id, start_at, end_at, hold_start, hold_end, status, display_name, cooldown_until, cancelled_at, claimed_at, completed_at, blocked_at, blocked_reason
    )
    SELECT
      ${lit(ids[email])}::uuid,
      ${profileId(email)},
      ${startSql},
      ${endSql},
      ${startSql},
      CASE WHEN ${lit(status)} IN ('confirmed', 'blocked', 'active') THEN ${endSql} ELSE ${startSql} END,
      ${lit(status)},
      ${lit(`${name.first} ${name.last}`)},
      ${extra.includes('cooldown') ? `${startSql} + interval '14 days'` : 'NULL'},
      ${extra.includes('cancelled') ? 'clock_timestamp()' : 'NULL'},
      ${extra.includes('claimed') ? startSql : 'NULL'},
      ${extra.includes('completed') ? endSql : 'NULL'},
      ${status === 'blocked' ? 'clock_timestamp()' : 'NULL'},
      ${status === 'blocked' ? `'charger_occupied'` : 'NULL'};
  `);
}

if (scenario === 'empty' || scenario === 'available') {
  console.log('Scenario: available calendar');
} else if (scenario === 'active') {
  insertReservation(
    'luka.demo@damteni.local',
    `clock_timestamp() - interval '20 minutes'`,
    `clock_timestamp() + interval '2 hours'`,
    'active',
    'claimed',
  );
  sql(`
    INSERT INTO private.queue_entries (
      user_id, profile_id, first_name, last_name, display_name, vehicle_plate_normalized,
      status, joined_at, charging_started_at, planned_departure_at
    )
    SELECT user_id, id, first_name, last_name, first_name || ' ' || last_name, vehicle_plate_normalized,
      'charging', clock_timestamp() - interval '20 minutes', clock_timestamp() - interval '20 minutes', clock_timestamp() + interval '2 hours'
    FROM private.driver_profiles
    WHERE user_id = ${lit(ids['luka.demo@damteni.local'])}::uuid;
  `);
  sql(`
    UPDATE private.charging_reservations
    SET queue_entry_id = (SELECT id FROM private.queue_entries WHERE status = 'charging' LIMIT 1)
    WHERE status = 'active';
  `);
} else if (scenario === 'blocked') {
  sql(`
    INSERT INTO private.queue_entries (
      user_id, profile_id, first_name, last_name, display_name, vehicle_plate_normalized,
      status, joined_at, charging_started_at, planned_departure_at
    )
    SELECT user_id, id, first_name, last_name, first_name || ' ' || last_name, vehicle_plate_normalized,
      'charging', clock_timestamp() - interval '5 hours', clock_timestamp() - interval '5 hours', clock_timestamp() - interval '30 minutes'
    FROM private.driver_profiles
    WHERE user_id = ${lit(ids['dato.demo@damteni.local'])}::uuid;
  `);
  insertReservation(
    'nino.demo@damteni.local',
    `clock_timestamp() - interval '10 minutes'`,
    `clock_timestamp() + interval '3 hours'`,
    'blocked',
  );
} else if (scenario === 'limited') {
  insertReservation(
    'nino.demo@damteni.local',
    `clock_timestamp() + interval '3 hours'`,
    `clock_timestamp() + interval '6 hours'`,
    'confirmed',
  );
  sql(`
    INSERT INTO private.queue_entries (
      user_id, profile_id, first_name, last_name, display_name, vehicle_plate_normalized, status, joined_at
    )
    SELECT user_id, id, first_name, last_name, first_name || ' ' || last_name, vehicle_plate_normalized, 'waiting', clock_timestamp()
    FROM private.driver_profiles
    WHERE user_id = ${lit(ids['giorgi.demo@damteni.local'])}::uuid;
  `);
} else {
  insertReservation(
    'nino.demo@damteni.local',
    `((clock_timestamp() AT TIME ZONE 'Asia/Tbilisi')::date + 1)::timestamp AT TIME ZONE 'Asia/Tbilisi'`,
    `((clock_timestamp() AT TIME ZONE 'Asia/Tbilisi')::date + 1)::timestamp AT TIME ZONE 'Asia/Tbilisi' + interval '9 hours'`,
    'confirmed',
  );
  insertReservation(
    'ana.demo@damteni.local',
    `clock_timestamp() - interval '2 days'`,
    `clock_timestamp() - interval '2 days' + interval '2 hours'`,
    'cancelled_late',
    'cooldown cancelled',
  );
  insertReservation(
    'mariam.demo@damteni.local',
    `clock_timestamp() - interval '5 days'`,
    `clock_timestamp() - interval '5 days' + interval '1 hour'`,
    'cancelled_early',
    'cancelled',
  );
  insertReservation(
    'dato.demo@damteni.local',
    `clock_timestamp() - interval '3 days'`,
    `clock_timestamp() - interval '3 days' + interval '1 hour'`,
    'no_show',
    'cooldown',
  );
  insertReservation(
    'luka.demo@damteni.local',
    `clock_timestamp() - interval '8 days'`,
    `clock_timestamp() - interval '8 days' + interval '2 hours'`,
    'completed',
    'cooldown completed claimed',
  );
  insertReservation(
    'giorgi.demo@damteni.local',
    `((clock_timestamp() AT TIME ZONE 'Asia/Tbilisi')::date + 4)::timestamp AT TIME ZONE 'Asia/Tbilisi' + interval '10 hours'`,
    `((clock_timestamp() AT TIME ZONE 'Asia/Tbilisi')::date + 4)::timestamp AT TIME ZONE 'Asia/Tbilisi' + interval '13 hours'`,
    'confirmed',
  );
  sql(`
    INSERT INTO private.queue_entries (
      user_id, profile_id, first_name, last_name, display_name, vehicle_plate_normalized, status, joined_at
    )
    SELECT user_id, id, first_name, last_name, first_name || ' ' || last_name, vehicle_plate_normalized, 'waiting', clock_timestamp() - interval '20 minutes'
    FROM private.driver_profiles
    WHERE user_id = ${lit(ids['giorgi.demo@damteni.local'])}::uuid;
  `);
}

console.log(`Local reservation seed ready (${scenario}).`);
console.log('Demo password for synthetic accounts: DemoPass123!');
console.log('Accounts: admin.demo@damteni.local, nino.demo@damteni.local, giorgi.demo@damteni.local, ana.demo@damteni.local, luka.demo@damteni.local, mariam.demo@damteni.local');
