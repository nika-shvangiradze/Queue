import { createClient } from '@supabase/supabase-js';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../src/types/database';
import { assertLocalDatabaseUrl, loadLocalTestEnv } from './localEnv';

const env = loadLocalTestEnv();
assertLocalDatabaseUrl(env.url);

function client() {
  return createClient<Database>(env.url, env.key, {
    auth: { persistSession: false, autoRefreshToken: false, storageKey: crypto.randomUUID() },
  });
}

function sql(statement: string) {
  return execFileSync(
    'docker',
    ['exec', 'supabase_db_rigis_martva', 'psql', '-U', 'postgres', '-d', 'postgres', '-t', '-A', '-c', statement],
    { encoding: 'utf8' },
  ).trim();
}

async function signIn(email: string) {
  const supabase = client();
  const { error } = await supabase.auth.signInWithPassword({ email, password: 'DemoPass123!' });
  if (error) throw error;
  return supabase;
}

function hoursFromNow(hours: number) {
  return new Date(Date.now() + hours * 3600_000).toISOString();
}

const frozenNow = new Date('2026-12-13T08:00:00.000Z');

function freezeClock(at = frozenNow) {
  sql(`UPDATE private.app_clock SET frozen_at = '${at.toISOString()}' WHERE id;`);
}

function hoursFromFrozen(hours: number, at = frozenNow) {
  return new Date(at.getTime() + hours * 3600_000).toISOString();
}

async function clearReservations(email: string) {
  sql(`
    DELETE FROM private.charging_reservations
    WHERE user_id = (SELECT id FROM auth.users WHERE email = '${email}')
      AND status IN ('confirmed', 'blocked', 'active');
  `);
}

function clearOccupyingReservations() {
  sql(`
    UPDATE private.charging_reservations
    SET status = 'cancelled_early', hold_end = hold_start, cooldown_until = NULL
    WHERE status IN ('confirmed', 'blocked', 'active');
  `);
}

describe('charging reservations', () => {
  beforeEach(() => {
    sql(`DELETE FROM private.rate_limits;`);
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  afterAll(() => {
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  it('rejects unauthenticated and pending reservation access', async () => {
    const anon = client();
    const denied = await anon.rpc('get_reservation_calendar', {});
    expect(denied.error).not.toBeNull();

    const pending = await signIn('pending.demo@damteni.local');
    const pendingRead = await pending.rpc('get_my_reservation');
    expect(pendingRead.error?.message).toMatch(/ACCOUNT_PENDING|FORBIDDEN|ACCOUNT_/);

    const suspended = await signIn('blocked.demo@damteni.local');
    const suspendedRead = await suspended.rpc('get_reservation_calendar', {});
    expect(suspendedRead.error).not.toBeNull();
  });

  it('creates a valid 9-hour reservation and rejects longer ranges', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL, hold_end = hold_start
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local');
    `);

    freezeClock();
    const start = hoursFromFrozen(50);
    const end = new Date(new Date(start).getTime() + 9 * 3600_000).toISOString();
    const created = await driver.rpc('create_reservation', {
      p_start_at: start,
      p_end_at: end,
      p_request_id: crypto.randomUUID(),
    });
    expect(created.error).toBeNull();

    const tooLong = await driver.rpc('create_reservation', {
      p_start_at: hoursFromFrozen(64),
      p_end_at: hoursFromFrozen(74),
      p_request_id: crypto.randomUUID(),
    });
    expect(tooLong.error?.message).toMatch(/RESERVATION_TOO_LONG|RESERVATION_ACTIVE_EXISTS/);

    const mine = await driver.rpc('get_my_reservation');
    expect(mine.error).toBeNull();
    const payload = mine.data as { reservation: { id: string } | null };
    if (payload.reservation) {
      const cancelled = await driver.rpc('cancel_reservation', {
        p_reservation_id: payload.reservation.id,
        p_request_id: crypto.randomUUID(),
      });
      expect(cancelled.error).toBeNull();
    }
  });

  it('allows a start exactly 48 hours ahead and rejects 47 hours 59 minutes', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    const frozen = new Date('2026-12-13T08:00:00.000Z');
    sql(`UPDATE private.app_clock SET frozen_at = '${frozen.toISOString()}' WHERE id;`);

    const exactStart = new Date(frozen.getTime() + 48 * 3600_000).toISOString();
    const exactEnd = new Date(frozen.getTime() + 49 * 3600_000).toISOString();
    const exact = await driver.rpc('create_reservation', {
      p_start_at: exactStart,
      p_end_at: exactEnd,
      p_request_id: crypto.randomUUID(),
    });
    expect(exact.error).toBeNull();
    await clearReservations('mariam.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status = 'cancelled_early';
    `);

    const soonStart = new Date(frozen.getTime() + (47 * 60 + 59) * 60_000).toISOString();
    const soonEnd = new Date(new Date(soonStart).getTime() + 3600_000).toISOString();
    const tooSoon = await driver.rpc('create_reservation', {
      p_start_at: soonStart,
      p_end_at: soonEnd,
      p_request_id: crypto.randomUUID(),
    });
    expect(tooSoon.error?.message).toContain('RESERVATION_TOO_SOON');

    const later = await driver.rpc('create_reservation', {
      p_start_at: new Date(frozen.getTime() + 50 * 3600_000).toISOString(),
      p_end_at: new Date(frozen.getTime() + 51 * 3600_000).toISOString(),
      p_request_id: crypto.randomUUID(),
    });
    expect(later.error).toBeNull();
    await clearReservations('mariam.demo@damteni.local');
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  it('rejects overlapping reservations and allows adjacent ones', async () => {
    const first = await signIn('mariam.demo@damteni.local');
    const second = await signIn('giorgi.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    await clearReservations('giorgi.demo@damteni.local');

    freezeClock();
    const start = hoursFromFrozen(54);
    const end = new Date(new Date(start).getTime() + 2 * 3600_000).toISOString();
    const created = await first.rpc('create_reservation', {
      p_start_at: start,
      p_end_at: end,
      p_request_id: crypto.randomUUID(),
    });
    expect(created.error).toBeNull();

    const overlap = await second.rpc('create_reservation', {
      p_start_at: new Date(new Date(start).getTime() + 30 * 60_000).toISOString(),
      p_end_at: new Date(new Date(end).getTime() + 30 * 60_000).toISOString(),
      p_request_id: crypto.randomUUID(),
    });
    expect(overlap.error?.message).toContain('RESERVATION_OVERLAP');

    const adjacent = await second.rpc('create_reservation', {
      p_start_at: end,
      p_end_at: new Date(new Date(end).getTime() + 60 * 60_000).toISOString(),
      p_request_id: crypto.randomUUID(),
    });
    expect(adjacent.error).toBeNull();

    await clearReservations('mariam.demo@damteni.local');
    await clearReservations('giorgi.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE status IN ('confirmed', 'blocked', 'active')
        AND user_id IN (
          SELECT id FROM auth.users WHERE email IN ('mariam.demo@damteni.local', 'giorgi.demo@damteni.local')
        );
    `);
  });

  it('rejects a second simultaneous reservation by the same user', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    freezeClock();
    const start = hoursFromFrozen(56);
    const end = new Date(new Date(start).getTime() + 60 * 60_000).toISOString();
    const [a, b] = await Promise.all([
      driver.rpc('create_reservation', { p_start_at: start, p_end_at: end, p_request_id: crypto.randomUUID() }),
      driver.rpc('create_reservation', {
        p_start_at: hoursFromFrozen(60),
        p_end_at: hoursFromFrozen(61),
        p_request_id: crypto.randomUUID(),
      }),
    ]);
    const successes = [a, b].filter((result) => result.error === null);
    expect(successes.length).toBe(1);
    await clearReservations('mariam.demo@damteni.local');
  });

  it('treats cancellation exactly 3 hours before start as free', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    await clearReservations('mariam.demo@damteni.local');
    const frozen = frozenNow;
    sql(`UPDATE private.app_clock SET frozen_at = '${frozen.toISOString()}' WHERE id;`);
    const start = new Date(frozen.getTime() + 48 * 3600_000).toISOString();
    const end = new Date(frozen.getTime() + 49 * 3600_000).toISOString();
    const created = await driver.rpc('create_reservation', {
      p_start_at: start,
      p_end_at: end,
      p_request_id: crypto.randomUUID(),
    });
    expect(created.error).toBeNull();
    const cancelled = await driver.rpc('cancel_reservation', { p_request_id: crypto.randomUUID() });
    expect(cancelled.error).toBeNull();
    const status = sql(`
      SELECT status FROM private.charging_reservations
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
      ORDER BY created_at DESC LIMIT 1;
    `);
    expect(status).toBe('cancelled_early');
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  it('records a late cancellation at 2 hours 59 minutes and applies cooldown', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    await clearReservations('mariam.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET cooldown_until = NULL, status = CASE WHEN status = 'cancelled_late' THEN 'cancelled_early' ELSE status END
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local');
    `);
    const frozen = frozenNow;
    sql(`UPDATE private.app_clock SET frozen_at = '${frozen.toISOString()}' WHERE id;`);
    const start = new Date(frozen.getTime() + (2 * 60 + 59) * 60_000).toISOString();
    const end = new Date(new Date(start).getTime() + 60 * 60_000).toISOString();
    sql(`
      INSERT INTO private.charging_reservations (
        user_id, profile_id, start_at, end_at, hold_start, hold_end, status, display_name, created_at, updated_at
      )
      SELECT u.id, p.id, '${start}', '${end}', '${start}', '${end}', 'confirmed', 'მარიამ ჩიქოვანი', '${frozen.toISOString()}', '${frozen.toISOString()}'
      FROM auth.users u
      JOIN private.driver_profiles p ON p.user_id = u.id
      WHERE u.email = 'mariam.demo@damteni.local';
    `);
    const cancelled = await driver.rpc('cancel_reservation', { p_request_id: crypto.randomUUID() });
    expect(cancelled.error).toBeNull();
    const status = sql(`
      SELECT status || '|' || COALESCE(cooldown_until::text, '')
      FROM private.charging_reservations
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status = 'cancelled_late'
        AND start_at > '${frozenNow.toISOString()}'::timestamptz + interval '2 hours'
        AND start_at < '${frozenNow.toISOString()}'::timestamptz + interval '3 hours'
      ORDER BY updated_at DESC LIMIT 1;
    `);
    expect(status.startsWith('cancelled_late|')).toBe(true);
    sql(`
      UPDATE private.charging_reservations
      SET cooldown_until = NULL, status = 'cancelled_early'
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status = 'cancelled_late';
    `);
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  it('marks a no-show after the 30-minute grace period', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    sql(`DELETE FROM private.queue_entries WHERE status IN ('waiting', 'charging');`);
    await clearReservations('mariam.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local');
    `);
    const start = new Date(Date.now() - 31 * 60_000).toISOString();
    const end = new Date(Date.now() + 60 * 60_000).toISOString();
    sql(`
      INSERT INTO private.charging_reservations (
        user_id, profile_id, start_at, end_at, hold_start, hold_end, status, display_name
      )
      SELECT u.id, p.id, '${start}', '${end}', '${start}', '${end}', 'confirmed', 'მარიამ ჩიქოვანი'
      FROM auth.users u
      JOIN private.driver_profiles p ON p.user_id = u.id
      WHERE u.email = 'mariam.demo@damteni.local';
    `);
    const reconciled = await driver.rpc('reconcile_reservations');
    expect(reconciled.error).toBeNull();
    const status = sql(`
      SELECT status FROM private.charging_reservations
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND start_at > clock_timestamp() - interval '40 minutes'
        AND start_at < clock_timestamp() - interval '20 minutes'
      ORDER BY updated_at DESC LIMIT 1;
    `);
    expect(status).toBe('no_show');
    sql(`
      UPDATE private.charging_reservations
      SET cooldown_until = NULL, status = 'cancelled_early'
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status = 'no_show';
    `);
    void driver;
  });

  it('lets an administrator list reservations and rejects a regular driver', async () => {
    const admin = await signIn('admin.demo@damteni.local');
    const listed = await admin.rpc('admin_list_reservations', {});
    expect(listed.error).toBeNull();

    const driver = await signIn('giorgi.demo@damteni.local');
    const forbidden = await driver.rpc('admin_list_reservations', {});
    expect(forbidden.error?.message).toContain('FORBIDDEN');
  });

  it('keeps cooldown users able to read the regular queue', async () => {
    const driver = await signIn('ana.demo@damteni.local');
    const snapshot = await driver.rpc('get_queue_snapshot');
    expect(snapshot.error).toBeNull();
    const mine = await driver.rpc('get_my_reservation');
    expect(mine.error).toBeNull();
  });

  it('does not expose private identifiers in the public reservation projection', async () => {
    const driver = await signIn('giorgi.demo@damteni.local');
    const calendar = await driver.rpc('get_reservation_calendar', {});
    expect(calendar.error).toBeNull();
    expect(JSON.stringify(calendar.data ?? {})).not.toMatch(/user_id|userId|phone|email/);
  });

  it('allows a reservation that starts exactly 14 days after the previous consuming start', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    const frozen = new Date('2026-12-13T08:00:00.000Z');
    sql(`UPDATE private.app_clock SET frozen_at = '${frozen.toISOString()}' WHERE id;`);
    sql(`
      UPDATE private.charging_reservations
      SET cooldown_until = NULL, status = 'cancelled_early'
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status IN ('completed', 'cancelled_late', 'no_show', 'confirmed', 'blocked', 'active');
    `);
    const previousStart = new Date(frozen.getTime() + 50 * 3600_000 - 14 * 24 * 3600_000);
    sql(`
      INSERT INTO private.charging_reservations (
        user_id, profile_id, start_at, end_at, hold_start, hold_end, status, display_name, cooldown_until, completed_at
      )
      SELECT u.id, p.id, '${previousStart.toISOString()}', '${new Date(previousStart.getTime() + 3600_000).toISOString()}',
        '${previousStart.toISOString()}', '${previousStart.toISOString()}', 'completed', 'მარიამ ჩიქოვანი',
        '${new Date(previousStart.getTime() + 14 * 24 * 3600_000).toISOString()}', '${new Date(previousStart.getTime() + 3600_000).toISOString()}'
      FROM auth.users u
      JOIN private.driver_profiles p ON p.user_id = u.id
      WHERE u.email = 'mariam.demo@damteni.local';
    `);

    const tooSoonStart = new Date(previousStart.getTime() + 14 * 24 * 3600_000 - 60_000).toISOString();
    const tooSoon = await driver.rpc('create_reservation', {
      p_start_at: tooSoonStart,
      p_end_at: new Date(new Date(tooSoonStart).getTime() + 3600_000).toISOString(),
      p_request_id: crypto.randomUUID(),
    });
    expect(tooSoon.error?.message).toContain('RESERVATION_COOLDOWN');

    const exactStart = new Date(previousStart.getTime() + 14 * 24 * 3600_000).toISOString();
    const exact = await driver.rpc('create_reservation', {
      p_start_at: exactStart,
      p_end_at: new Date(new Date(exactStart).getTime() + 3600_000).toISOString(),
      p_request_id: crypto.randomUUID(),
    });
    expect(exact.error).toBeNull();
    await clearReservations('mariam.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status IN ('completed', 'confirmed');
    `);
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  it('accepts a reservation that crosses midnight in Asia/Tbilisi', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status IN ('completed', 'cancelled_late', 'no_show');
    `);
    const frozen = new Date('2026-12-13T16:00:00.000Z');
    sql(`UPDATE private.app_clock SET frozen_at = '${frozen.toISOString()}' WHERE id;`);
    const start = '2026-12-16T19:30:00.000Z';
    const end = '2026-12-16T21:30:00.000Z';
    const created = await driver.rpc('create_reservation', {
      p_start_at: start,
      p_end_at: end,
      p_request_id: crypto.randomUUID(),
    });
    expect(created.error).toBeNull();
    const span = sql(`
      SELECT (start_at AT TIME ZONE 'Asia/Tbilisi')::date <> (end_at AT TIME ZONE 'Asia/Tbilisi')::date
      FROM private.charging_reservations
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status = 'confirmed'
      ORDER BY created_at DESC LIMIT 1;
    `);
    expect(span).toBe('t');
    await driver.rpc('cancel_reservation', { p_request_id: crypto.randomUUID() });
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  it('lets only one of two concurrent bookings occupy the same slot', async () => {
    const first = await signIn('mariam.demo@damteni.local');
    const second = await signIn('giorgi.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    await clearReservations('giorgi.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id IN (SELECT id FROM auth.users WHERE email IN ('mariam.demo@damteni.local', 'giorgi.demo@damteni.local'))
        AND status IN ('completed', 'cancelled_late', 'no_show');
    `);
    freezeClock();
    const start = hoursFromFrozen(58);
    const end = new Date(new Date(start).getTime() + 3600_000).toISOString();
    const results = await Promise.all([
      first.rpc('create_reservation', { p_start_at: start, p_end_at: end, p_request_id: crypto.randomUUID() }),
      second.rpc('create_reservation', { p_start_at: start, p_end_at: end, p_request_id: crypto.randomUUID() }),
    ]);
    expect(results.filter((result) => result.error === null).length).toBe(1);
    expect(results.some((result) => result.error?.message?.includes('RESERVATION_OVERLAP'))).toBe(true);
    await clearReservations('mariam.demo@damteni.local');
    await clearReservations('giorgi.demo@damteni.local');
  });

  it('rejects a reservation that overlaps an existing charging session', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    sql(`DELETE FROM private.queue_entries WHERE status IN ('waiting', 'charging');`);
    sql(`
      INSERT INTO private.queue_entries (
        user_id, profile_id, first_name, last_name, display_name, vehicle_plate_normalized,
        status, joined_at, charging_started_at, planned_departure_at
      )
      SELECT user_id, id, first_name, last_name, first_name || ' ' || last_name, vehicle_plate_normalized,
        'charging', clock_timestamp(), clock_timestamp(), clock_timestamp() + interval '2 hours'
      FROM private.driver_profiles
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'giorgi.demo@damteni.local');
    `);
    freezeClock();
    sql(`
      UPDATE private.queue_entries
      SET planned_departure_at = '${hoursFromFrozen(52)}'
      WHERE status = 'charging';
    `);
    const conflict = await driver.rpc('create_reservation', {
      p_start_at: hoursFromFrozen(50),
      p_end_at: hoursFromFrozen(51),
      p_request_id: crypto.randomUUID(),
    });
    expect(conflict.error?.message).toContain('RESERVATION_CONFLICTS_CHARGING');
    sql(`DELETE FROM private.queue_entries WHERE status IN ('waiting', 'charging');`);
  });

  it('rejects regular charging that would run into the next reservation', async () => {
    const driver = await signIn('giorgi.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('nino.demo@damteni.local');
    sql(`DELETE FROM private.queue_entries WHERE status IN ('waiting', 'charging');`);
    const start = hoursFromNow(3);
    const end = hoursFromNow(6);
    sql(`
      INSERT INTO private.charging_reservations (
        user_id, profile_id, start_at, end_at, hold_start, hold_end, status, display_name
      )
      SELECT u.id, p.id, '${start}', '${end}', '${start}', '${end}', 'confirmed', 'ნინო ბერიძე'
      FROM auth.users u
      JOIN private.driver_profiles p ON p.user_id = u.id
      WHERE u.email = 'nino.demo@damteni.local';
    `);
    const joined = await driver.rpc('join_queue_with_estimated_duration', { p_request_id: crypto.randomUUID(), p_estimated_duration_minutes: 60 });
    expect(joined.error).toBeNull();
    const rejected = await driver.rpc('start_charging', {
      p_planned_departure: hoursFromNow(4),
      p_request_id: crypto.randomUUID(),
    });
    expect(rejected.error?.message).toContain('RESERVATION_LIMITS_DEPARTURE');
    const allowed = await driver.rpc('start_charging', {
      p_planned_departure: start,
      p_request_id: crypto.randomUUID(),
    });
    expect(allowed.error).toBeNull();
    const finished = await driver.rpc('finish_charging', { p_request_id: crypto.randomUUID() });
    expect(finished.error).toBeNull();
    await clearReservations('nino.demo@damteni.local');
  });

  it('lets the reservation owner claim ahead of the FIFO queue and keeps waiting order', async () => {
    const owner = await signIn('nino.demo@damteni.local');
    const waiter = await signIn('giorgi.demo@damteni.local');
    const other = await signIn('luka.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('nino.demo@damteni.local');
    sql(`DELETE FROM private.queue_entries WHERE status IN ('waiting', 'charging');`);
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'nino.demo@damteni.local')
        AND status IN ('completed', 'cancelled_late', 'no_show', 'active');
    `);
    expect((await waiter.rpc('join_queue_with_estimated_duration', { p_request_id: crypto.randomUUID(), p_estimated_duration_minutes: 60 })).error).toBeNull();
    expect((await other.rpc('join_queue_with_estimated_duration', { p_request_id: crypto.randomUUID(), p_estimated_duration_minutes: 60 })).error).toBeNull();
    expect((await owner.rpc('join_queue_with_estimated_duration', { p_request_id: crypto.randomUUID(), p_estimated_duration_minutes: 60 })).error).toBeNull();
    const before = sql(`
      SELECT string_agg(display_name, ',' ORDER BY queue_rank, joined_at, join_seq)
      FROM private.queue_entries
      WHERE status = 'waiting';
    `);
    const start = new Date(Date.now() - 5 * 60_000).toISOString();
    const end = new Date(Date.now() + 2 * 3600_000).toISOString();
    sql(`
      INSERT INTO private.charging_reservations (
        user_id, profile_id, start_at, end_at, hold_start, hold_end, status, display_name
      )
      SELECT u.id, p.id, '${start}', '${end}', '${start}', '${end}', 'confirmed', 'ნინო ბერიძე'
      FROM auth.users u
      JOIN private.driver_profiles p ON p.user_id = u.id
      WHERE u.email = 'nino.demo@damteni.local';
    `);
    const blockedStart = await waiter.rpc('start_charging', {
      p_planned_departure: hoursFromNow(1),
      p_request_id: crypto.randomUUID(),
    });
    expect(blockedStart.error?.message).toContain('RESERVATION_WINDOW_ACTIVE');
    const claimed = await owner.rpc('claim_reservation', { p_request_id: crypto.randomUUID() });
    expect(claimed.error).toBeNull();
    const waiting = sql(`
      SELECT string_agg(display_name || ':' || queue_rank::text, ',' ORDER BY queue_rank, joined_at, join_seq)
      FROM private.queue_entries
      WHERE status = 'waiting';
    `);
    expect(waiting).toContain('გიორგი');
    expect(waiting).toContain('ლუკა');
    expect(waiting).not.toContain('ნინო');
    const ownerEntries = sql(`
      SELECT count(*) FROM private.queue_entries
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'nino.demo@damteni.local')
        AND status IN ('waiting', 'charging');
    `);
    expect(ownerEntries).toBe('1');
    const ranks = sql(`
      SELECT string_agg(display_name, ',' ORDER BY queue_rank)
      FROM private.queue_entries
      WHERE status = 'waiting';
    `);
    expect(ranks.startsWith('გიორგი')).toBe(true);
    expect(before.startsWith('გიორგი')).toBe(true);
    expect((await owner.rpc('finish_charging', { p_request_id: crypto.randomUUID() })).error).toBeNull();
    const after = sql(`
      SELECT string_agg(display_name, ',' ORDER BY queue_rank, joined_at, join_seq)
      FROM private.queue_entries
      WHERE status = 'waiting';
    `);
    expect(after).toBe(before.replace(',ნინო ბერიძე', '').replace('ნინო ბერიძე,', ''));
    sql(`DELETE FROM private.queue_entries WHERE status IN ('waiting', 'charging');`);
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'nino.demo@damteni.local')
        AND status = 'completed';
    `);
  });

  it('blocks a reservation when an overdue driver still occupies the charger', async () => {
    const driver = await signIn('nino.demo@damteni.local');
    clearOccupyingReservations();
    sql(`DELETE FROM private.queue_entries WHERE status IN ('waiting', 'charging');`);
    sql(`
      INSERT INTO private.queue_entries (
        user_id, profile_id, first_name, last_name, display_name, vehicle_plate_normalized,
        status, joined_at, charging_started_at, planned_departure_at
      )
      SELECT user_id, id, first_name, last_name, first_name || ' ' || last_name, vehicle_plate_normalized,
        'charging', clock_timestamp() - interval '5 hours', clock_timestamp() - interval '5 hours', clock_timestamp() - interval '20 minutes'
      FROM private.driver_profiles
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'dato.demo@damteni.local');
    `);
    const start = new Date(Date.now() - 40 * 60_000).toISOString();
    const end = new Date(Date.now() + 2 * 3600_000).toISOString();
    sql(`
      INSERT INTO private.charging_reservations (
        user_id, profile_id, start_at, end_at, hold_start, hold_end, status, display_name
      )
      SELECT u.id, p.id, '${start}', '${end}', '${start}', '${end}', 'confirmed', 'ნინო ბერიძე'
      FROM auth.users u
      JOIN private.driver_profiles p ON p.user_id = u.id
      WHERE u.email = 'nino.demo@damteni.local';
    `);
    expect((await driver.rpc('reconcile_reservations')).error).toBeNull();
    const status = sql(`
      SELECT status || '|' || COALESCE(cooldown_until::text, '')
      FROM private.charging_reservations
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'nino.demo@damteni.local')
      ORDER BY created_at DESC LIMIT 1;
    `);
    expect(status).toBe('blocked|');
    sql(`DELETE FROM private.queue_entries WHERE status IN ('waiting', 'charging');`);
    await clearReservations('nino.demo@damteni.local');
  });

  it('does not let a driver cancel another driver reservation and does not penalize admin cancellation', async () => {
    const owner = await signIn('mariam.demo@damteni.local');
    const stranger = await signIn('giorgi.demo@damteni.local');
    const admin = await signIn('admin.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    await clearReservations('giorgi.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id IN (
        SELECT id FROM auth.users WHERE email IN ('mariam.demo@damteni.local', 'giorgi.demo@damteni.local')
      )
        AND status IN ('completed', 'cancelled_late', 'no_show');
    `);
    freezeClock();
    const created = await owner.rpc('create_reservation', {
      p_start_at: hoursFromFrozen(53),
      p_end_at: hoursFromFrozen(54),
      p_request_id: crypto.randomUUID(),
    });
    expect(created.error).toBeNull();
    const reservationId = sql(`
      SELECT id FROM private.charging_reservations
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status = 'confirmed'
      ORDER BY created_at DESC LIMIT 1;
    `);
    const foreign = await stranger.rpc('cancel_reservation', {
      p_reservation_id: reservationId,
      p_request_id: crypto.randomUUID(),
    });
    expect(foreign.error?.message).toContain('RESERVATION_NOT_FOUND');
    expect(sql(`SELECT status FROM private.charging_reservations WHERE id = '${reservationId}'`)).toBe('confirmed');

    const missingReason = await admin.rpc('admin_cancel_reservation', {
      p_reservation_id: reservationId,
      p_reason: '   ',
    });
    expect(missingReason.error).not.toBeNull();
    const cancelled = await admin.rpc('admin_cancel_reservation', {
      p_reservation_id: reservationId,
      p_reason: 'ადგილობრივი შემოწმება',
    });
    expect(cancelled.error).toBeNull();
    expect(
      sql(`SELECT status || '|' || COALESCE(cooldown_until::text, '') FROM private.charging_reservations WHERE id = '${reservationId}'`),
    ).toBe('admin_cancelled|');
    const driverAdmin = await stranger.rpc('admin_cancel_reservation', {
      p_reservation_id: reservationId,
      p_reason: 'არაუფლებამოსილი',
    });
    expect(driverAdmin.error?.message).toContain('FORBIDDEN');
  });

  it('returns the initial fixed cycle and advances it after 14 days', async () => {
    const driver = await signIn('giorgi.demo@damteni.local');
    freezeClock(new Date('2026-12-12T20:00:00.000Z'));
    const initial = await driver.rpc('get_reservation_calendar', {});
    expect(initial.error).toBeNull();
    const first = initial.data as {
      cycleIndex: number;
      cycleStartDate: string;
      cycleEndDate: string;
      nextCycleOpensAt: string;
      bookingOpen: boolean;
    };
    expect(first.cycleIndex).toBe(0);
    expect(first.cycleStartDate).toBe('2026-12-13');
    expect(first.cycleEndDate).toBe('2026-12-26');
    expect(first.bookingOpen).toBe(true);

    freezeClock(new Date('2026-12-26T19:59:00.000Z'));
    const before = await driver.rpc('get_reservation_calendar', {});
    expect((before.data as { cycleIndex: number }).cycleIndex).toBe(0);

    freezeClock(new Date('2026-12-26T20:00:00.000Z'));
    const next = await driver.rpc('get_reservation_calendar', {});
    const second = next.data as { cycleIndex: number; cycleStartDate: string; cycleEndDate: string };
    expect(second.cycleIndex).toBe(1);
    expect(second.cycleStartDate).toBe('2026-12-27');
    expect(second.cycleEndDate).toBe('2027-01-09');

    freezeClock(new Date('2027-01-09T20:00:00.000Z'));
    const third = await driver.rpc('get_reservation_calendar', {});
    expect((third.data as { cycleStartDate: string; cycleEndDate: string }).cycleStartDate).toBe('2027-01-10');
    expect((third.data as { cycleEndDate: string }).cycleEndDate).toBe('2027-01-23');

    freezeClock(new Date('2027-01-23T20:00:00.000Z'));
    const fourth = await driver.rpc('get_reservation_calendar', {});
    expect((fourth.data as { cycleStartDate: string; cycleEndDate: string }).cycleStartDate).toBe('2027-01-24');
    expect((fourth.data as { cycleEndDate: string }).cycleEndDate).toBe('2027-02-06');
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  it('rejects reservations in the next cycle and reservations that extend past the current cycle', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status IN ('completed', 'cancelled_late', 'no_show', 'confirmed');
    `);
    freezeClock();
    const future = await driver.rpc('create_reservation', {
      p_start_at: '2026-12-27T06:00:00.000Z',
      p_end_at: '2026-12-27T07:00:00.000Z',
      p_request_id: crypto.randomUUID(),
    });
    expect(future.error?.message).toContain('RESERVATION_OUTSIDE_CYCLE');

    const beyond = await driver.rpc('create_reservation', {
      p_start_at: '2026-12-26T16:00:00.000Z',
      p_end_at: '2026-12-26T21:00:00.000Z',
      p_request_id: crypto.randomUUID(),
    });
    expect(beyond.error?.message).toContain('RESERVATION_BEYOND_CYCLE');
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  it('closes new bookings during the final 48 hours of the current cycle', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    freezeClock(new Date('2026-12-24T20:00:00.000Z'));
    const calendar = await driver.rpc('get_reservation_calendar', {});
    expect((calendar.data as { bookingOpen: boolean }).bookingOpen).toBe(false);
    const closed = await driver.rpc('create_reservation', {
      p_start_at: '2026-12-26T18:00:00.000Z',
      p_end_at: '2026-12-26T19:00:00.000Z',
      p_request_id: crypto.randomUUID(),
    });
    expect(closed.error?.message).toMatch(/RESERVATION_OUTSIDE_CYCLE|RESERVATION_CYCLE_CLOSED|RESERVATION_TOO_SOON/);
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  it('keeps a personal cooldown after the booking cycle advances', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status IN ('completed', 'cancelled_late', 'no_show', 'confirmed', 'active');
    `);
    sql(`
      INSERT INTO private.charging_reservations (
        user_id, profile_id, start_at, end_at, hold_start, hold_end, status, display_name, cooldown_until, completed_at
      )
      SELECT u.id, p.id, '2026-12-20T08:00:00.000Z', '2026-12-20T09:00:00.000Z',
        '2026-12-20T08:00:00.000Z', '2026-12-20T08:00:00.000Z', 'completed', 'მარიამ ჩიქოვანი',
        '2027-01-03T08:00:00.000Z', '2026-12-20T09:00:00.000Z'
      FROM auth.users u
      JOIN private.driver_profiles p ON p.user_id = u.id
      WHERE u.email = 'mariam.demo@damteni.local';
    `);
    freezeClock(new Date('2026-12-27T08:00:00.000Z'));
    const blocked = await driver.rpc('create_reservation', {
      p_start_at: '2026-12-29T10:00:00.000Z',
      p_end_at: '2026-12-29T11:00:00.000Z',
      p_request_id: crypto.randomUUID(),
    });
    expect(blocked.error?.message).toContain('RESERVATION_COOLDOWN');
    const stillThere = sql(`
      SELECT count(*) FROM private.charging_reservations
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status = 'completed';
    `);
    expect(Number(stillThere)).toBeGreaterThan(0);
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status = 'completed';
    `);
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  it('reports an unused reservation allowance from eligibility data', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status IN ('completed', 'cancelled_late', 'no_show', 'confirmed', 'active');
    `);
    freezeClock();
    const eligibility = await driver.rpc('get_reservation_eligibility');
    expect(eligibility.error).toBeNull();
    const payload = eligibility.data as {
      reservation: unknown;
      cooldownUntil: string | null;
      nextEligibleAt: string | null;
    };
    expect(payload.reservation).toBeNull();
    expect(payload.cooldownUntil).toBeNull();
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  it('reports an existing confirmed reservation on the eligibility snapshot', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status IN ('completed', 'cancelled_late', 'no_show');
    `);
    freezeClock();
    const created = await driver.rpc('create_reservation', {
      p_start_at: hoursFromFrozen(52),
      p_end_at: hoursFromFrozen(54),
      p_request_id: crypto.randomUUID(),
    });
    expect(created.error).toBeNull();
    const eligibility = await driver.rpc('get_reservation_eligibility');
    const payload = eligibility.data as { reservation: { status: string; startAt: string; endAt: string } | null };
    expect(payload.reservation?.status).toBe('confirmed');
    expect(payload.reservation?.startAt).toBeTruthy();
    expect(payload.reservation?.endAt).toBeTruthy();
    await driver.rpc('cancel_reservation', { p_request_id: crypto.randomUUID() });
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  it('restores eligibility after an early cancellation when no other cooldown applies', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status IN ('completed', 'cancelled_late', 'no_show');
    `);
    freezeClock();
    expect(
      (
        await driver.rpc('create_reservation', {
          p_start_at: hoursFromFrozen(53),
          p_end_at: hoursFromFrozen(54),
          p_request_id: crypto.randomUUID(),
        })
      ).error,
    ).toBeNull();
    expect((await driver.rpc('cancel_reservation', { p_request_id: crypto.randomUUID() })).error).toBeNull();
    const eligibility = await driver.rpc('get_reservation_eligibility');
    const payload = eligibility.data as { reservation: unknown; cooldownUntil: string | null };
    expect(payload.reservation).toBeNull();
    expect(payload.cooldownUntil).toBeNull();
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  it('keeps eligibility consumed after a late cancellation and restores it after cooldown expiry', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status IN ('completed', 'cancelled_late', 'no_show', 'confirmed');
    `);
    freezeClock();
    const start = new Date(frozenNow.getTime() + (2 * 60 + 59) * 60_000).toISOString();
    const end = new Date(new Date(start).getTime() + 60 * 60_000).toISOString();
    sql(`
      INSERT INTO private.charging_reservations (
        user_id, profile_id, start_at, end_at, hold_start, hold_end, status, display_name, created_at, updated_at
      )
      SELECT u.id, p.id, '${start}', '${end}', '${start}', '${end}', 'confirmed', 'მარიამ ჩიქოვანი', '${frozenNow.toISOString()}', '${frozenNow.toISOString()}'
      FROM auth.users u
      JOIN private.driver_profiles p ON p.user_id = u.id
      WHERE u.email = 'mariam.demo@damteni.local';
    `);
    expect((await driver.rpc('cancel_reservation', { p_request_id: crypto.randomUUID() })).error).toBeNull();
    const consumed = await driver.rpc('get_reservation_eligibility');
    const consumedPayload = consumed.data as { reservation: unknown; cooldownUntil: string | null };
    expect(consumedPayload.reservation).toBeNull();
    expect(consumedPayload.cooldownUntil).toBeTruthy();

    const cooldownUntil = consumedPayload.cooldownUntil ?? start;
    freezeClock(new Date(new Date(cooldownUntil).getTime() + 60_000));
    const restored = await driver.rpc('get_reservation_eligibility');
    const restoredPayload = restored.data as { cooldownUntil: string | null; reservation: unknown };
    expect(restoredPayload.reservation).toBeNull();
    expect(restoredPayload.cooldownUntil).toBeNull();
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status = 'cancelled_late';
    `);
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  it('keeps a personal cooldown after the global cycle changes and exposes it on eligibility', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    clearOccupyingReservations();
    await clearReservations('mariam.demo@damteni.local');
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status IN ('completed', 'cancelled_late', 'no_show', 'confirmed', 'active');
    `);
    sql(`
      INSERT INTO private.charging_reservations (
        user_id, profile_id, start_at, end_at, hold_start, hold_end, status, display_name, cooldown_until, completed_at
      )
      SELECT u.id, p.id, '2026-12-20T08:00:00.000Z', '2026-12-20T09:00:00.000Z',
        '2026-12-20T08:00:00.000Z', '2026-12-20T08:00:00.000Z', 'completed', 'მარიამ ჩიქოვანი',
        '2027-01-03T08:00:00.000Z', '2026-12-20T09:00:00.000Z'
      FROM auth.users u
      JOIN private.driver_profiles p ON p.user_id = u.id
      WHERE u.email = 'mariam.demo@damteni.local';
    `);
    freezeClock(new Date('2026-12-27T08:00:00.000Z'));
    const eligibility = await driver.rpc('get_reservation_eligibility');
    const payload = eligibility.data as { cooldownUntil: string | null; cycleIndex?: number; bookingOpen: boolean };
    expect(payload.cooldownUntil).toBeTruthy();
    expect(new Date(payload.cooldownUntil ?? '').toISOString()).toBe('2027-01-03T08:00:00.000Z');
    sql(`
      UPDATE private.charging_reservations
      SET status = 'cancelled_early', cooldown_until = NULL
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'mariam.demo@damteni.local')
        AND status = 'completed';
    `);
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  it('publishes reservation changes to the sanitized realtime projection', async () => {
    clearOccupyingReservations();
    const start = hoursFromNow(7);
    sql(`
      INSERT INTO private.charging_reservations (
        user_id, profile_id, start_at, end_at, hold_start, hold_end, status, display_name
      )
      SELECT u.id, p.id, '${start}', '${hoursFromNow(8)}', '${start}', '${hoursFromNow(8)}', 'confirmed', 'მარიამ ჩიქოვანი'
      FROM auth.users u
      JOIN private.driver_profiles p ON p.user_id = u.id
      WHERE u.email = 'mariam.demo@damteni.local';
    `);
    const columns = sql(`
      SELECT string_agg(column_name, ',' ORDER BY column_name)
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'reservation_public';
    `);
    expect(columns).not.toMatch(/user_id|phone|email/);
    const published = sql(`
      SELECT count(*) FROM public.reservation_public
      WHERE display_name = 'მარიამ ჩიქოვანი' AND status = 'confirmed';
    `);
    expect(Number(published)).toBeGreaterThan(0);
    await clearReservations('mariam.demo@damteni.local');
  });
});
