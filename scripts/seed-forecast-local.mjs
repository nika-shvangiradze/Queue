import { execFileSync } from 'node:child_process';

function sql(statement) {
  execFileSync(
    'docker',
    ['exec', '-i', 'supabase_db_rigis_martva', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    { stdio: 'inherit' },
  );
}

sql(`
  DELETE FROM private.charging_reservations;
  DELETE FROM private.queue_entries;
  UPDATE private.app_clock SET frozen_at = NULL WHERE id;
`);

function insertWaiting(email, minutesSql, joinedOffset) {
  sql(`
    INSERT INTO private.queue_entries (
      user_id, profile_id, first_name, last_name, display_name, vehicle_plate_normalized,
      status, joined_at, estimated_duration_minutes
    )
    SELECT user_id, id, first_name, last_name, first_name || ' ' || last_name, vehicle_plate_normalized,
      'waiting', clock_timestamp() - interval '${joinedOffset}', ${minutesSql}
    FROM private.driver_profiles
    WHERE user_id = (SELECT id FROM auth.users WHERE email = '${email}');
  `);
}

sql(`
  INSERT INTO private.queue_entries (
    user_id, profile_id, first_name, last_name, display_name, vehicle_plate_normalized,
    status, joined_at, charging_started_at, planned_departure_at, estimated_duration_minutes
  )
  SELECT user_id, id, first_name, last_name, first_name || ' ' || last_name, vehicle_plate_normalized,
    'charging', clock_timestamp() - interval '40 minutes', clock_timestamp() - interval '40 minutes',
    clock_timestamp() + interval '50 minutes', 90
  FROM private.driver_profiles
  WHERE user_id = (SELECT id FROM auth.users WHERE email = 'luka.demo@damteni.local');
`);

insertWaiting('nino.demo@damteni.local', '180', '30 minutes');
insertWaiting('ana.demo@damteni.local', '120', '20 minutes');
insertWaiting('giorgi.demo@damteni.local', 'NULL', '15 minutes');
insertWaiting('dato.demo@damteni.local', '240', '10 minutes');

sql(`
  INSERT INTO private.charging_reservations (
    user_id, profile_id, start_at, end_at, hold_start, hold_end, status, display_name
  )
  SELECT
    user_id,
    id,
    clock_timestamp() + interval '6 hours',
    clock_timestamp() + interval '12 hours',
    clock_timestamp() + interval '6 hours',
    clock_timestamp() + interval '12 hours',
    'confirmed',
    first_name || ' ' || last_name
  FROM private.driver_profiles
  WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local');
`);

console.log('Local forecast demo scenario ready.');
console.log('Sign in as mariam.demo@damteni.local / DemoPass123! to join, or nino.demo@damteni.local to see a waiting forecast.');
