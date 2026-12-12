import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Database } from '../src/types/database';

function loadEnvFile(path: string) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index === -1) continue;
    const key = trimmed.slice(0, index);
    const value = trimmed.slice(index + 1);
    if (!process.env[key]) process.env[key] = value;
  }
}

loadEnvFile(resolve('.env.local'));

const url = process.env.VITE_SUPABASE_URL ?? '';
const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '';
const configured = Boolean(url && key);
const created: SupabaseClient<Database>[] = [];

function client(): SupabaseClient<Database> {
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, storageKey: crypto.randomUUID() },
  });
}

function assertNoPrivateIds(payload: unknown) {
  const text = JSON.stringify(payload);
  expect(text).not.toMatch(/user_id|userId|admin_user_id|profile_id/);
}

async function registeredDriver(label: string): Promise<SupabaseClient<Database> | null> {
  const supabase = client();
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const plate = `T${stamp.slice(-5)}A`.slice(0, 8);
  const email = `queue.test.${label}.${stamp}@example.com`;
  const { data, error } = await supabase.auth.signUp({
    email,
    password: 'TestPass123',
    options: {
      data: {
        first_name: 'ნინო',
        last_name: 'ბერიძე',
        vehicle_plate: plate,
      },
    },
  });
  if (error) {
    if (error.message.toLowerCase().includes('rate limit')) return null;
    throw error;
  }
  if (!data.session) {
    const signedIn = await supabase.auth.signInWithPassword({
      email,
      password: 'TestPass123',
    });
    if (signedIn.error || !signedIn.data.session) return null;
  }
  created.push(supabase);
  return supabase;
}

async function releaseOwnEntries() {
  for (const driver of created.splice(0)) {
    await driver.rpc('finish_charging');
    await driver.rpc('leave_queue');
    await driver.rpc('request_account_deletion');
  }
}

async function queueIsIdle(): Promise<boolean> {
  const snapshot = await client().rpc('get_queue_snapshot');
  expect(snapshot.error).toBeNull();
  const data = snapshot.data as { active: unknown; waiting: unknown[] };
  return data.active === null && data.waiting.length === 0;
}

describe.skipIf(!configured)('queue RPC authorization and integrity', () => {
  afterEach(async () => {
    await releaseOwnEntries();
  });

  it('exposes only public queue fields', async () => {
    const anon = client();
    const { data, error } = await anon.from('queue_public').select('*');
    expect(error).toBeNull();
    assertNoPrivateIds(data ?? []);
    if ((data ?? []).length > 0) {
      expect(Object.keys(data![0]!).sort()).toEqual(
        [
          'charging_started_at',
          'display_name',
          'first_name',
          'id',
          'join_seq',
          'joined_at',
          'last_name',
          'planned_departure_at',
          'status',
          'updated_at',
        ].sort(),
      );
    }

    const denied = await anon.from('queue_public').insert({
      id: crypto.randomUUID(),
      display_name: 'X Y',
      first_name: 'X',
      last_name: 'Y',
      status: 'waiting',
      joined_at: new Date().toISOString(),
      join_seq: 1,
    });
    expect(denied.error).not.toBeNull();
  });

  it('rejects unauthenticated joins, private reads, and private statistics', async () => {
    const anon = client();
    const join = await anon.rpc('join_queue', {});
    expect(join.error).not.toBeNull();

    const dashboard = await anon.rpc('get_my_dashboard', {});
    expect(dashboard.error).not.toBeNull();

    const history = await anon.rpc('get_my_charging_history', {});
    expect(history.error).not.toBeNull();

    const profile = await anon.rpc('get_my_profile');
    expect(profile.error).not.toBeNull();

    const privateRead = await fetch(`${url}/rest/v1/queue_entries?select=*`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    expect(privateRead.status).toBeGreaterThanOrEqual(400);

    const profileRead = await fetch(`${url}/rest/v1/driver_profiles?select=*`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    expect(profileRead.status).toBeGreaterThanOrEqual(400);
  });

  it('rejects invalid registration input on the server', async () => {
    const anon = client();
    const invalid = await anon.rpc('validate_registration_input', {
      p_first_name: 'ნინო2',
      p_last_name: 'ბერიძე',
      p_vehicle_plate: 'AA123BB',
      p_email: 'driver@example.com',
    });
    expect(invalid.error?.message).toContain('INVALID_NAME');

    const badPlate = await anon.rpc('validate_registration_input', {
      p_first_name: 'ნინო',
      p_last_name: 'ბერიძე',
      p_vehicle_plate: '12',
      p_email: 'driver@example.com',
    });
    expect(badPlate.error?.message).toContain('INVALID_PLATE');
  });

  it('keeps one active entry per registered account', async () => {
    if (!(await queueIsIdle())) return;
    const first = await registeredDriver('one');
    if (!first) return;

    const [a, b] = await Promise.all([
      first.rpc('join_queue', { p_request_id: crypto.randomUUID() }),
      first.rpc('join_queue', { p_request_id: crypto.randomUUID() }),
    ]);
    expect(a.error).toBeNull();
    expect(b.error).toBeNull();
    assertNoPrivateIds(a.data);

    const snapshot = a.data as { waiting: Array<{ displayName: string }>; me: { status: string } | null };
    expect(snapshot.waiting.filter((row) => row.displayName === 'ნინო ბერიძე')).toHaveLength(1);
    expect(snapshot.me?.status).toBe('waiting');

    const dashboard = await first.rpc('get_my_dashboard', {});
    expect(dashboard.error).toBeNull();
    assertNoPrivateIds(dashboard.data);
    const history = await first.rpc('get_my_charging_history', { p_page: 1, p_page_size: 10 });
    expect(history.error).toBeNull();
  });

  it('prevents a second registered driver from starting out of turn', async () => {
    if (!(await queueIsIdle())) return;
    const first = await registeredDriver('first');
    const second = await registeredDriver('second');
    if (!first || !second) return;

    await first.rpc('join_queue', { p_request_id: crypto.randomUUID() });
    await second.rpc('join_queue', { p_request_id: crypto.randomUUID() });

    const departure = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const stolen = await second.rpc('start_charging', { p_planned_departure: departure });
    expect(stolen.error?.message).toContain('NOT_YOUR_TURN');

    const started = await first.rpc('start_charging', {
      p_planned_departure: departure,
      p_request_id: crypto.randomUUID(),
    });
    expect(started.error).toBeNull();

    const otherFinish = await second.rpc('finish_charging');
    expect(otherFinish.error?.message).toContain('NOT_CHARGING');

    const otherDashboard = await second.rpc('get_my_dashboard', {});
    expect(otherDashboard.error).toBeNull();
    const otherHistory = otherDashboard.data as { completedSessions: number };
    expect(otherHistory.completedSessions).toBe(0);
  });

  it('does not let a registered driver call admin functions', async () => {
    const driver = await registeredDriver('admin');
    if (!driver) return;
    const result = await driver.rpc('admin_dashboard');
    expect(result.error?.message).toContain('FORBIDDEN');
  });

  it('rejects a departure that is not in the future', async () => {
    if (!(await queueIsIdle())) return;
    const driver = await registeredDriver('departure');
    if (!driver) return;
    await driver.rpc('join_queue', { p_request_id: crypto.randomUUID() });
    const started = await driver.rpc('start_charging', {
      p_planned_departure: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(started.error?.message).toContain('INVALID_DEPARTURE');
  });

  it('rejects a duplicate normalized vehicle plate', async () => {
    const stamp = `${Date.now()}`;
    const plate = `D${stamp.slice(-5)}B`.slice(0, 8);
    const first = client();
    const createdFirst = await first.auth.signUp({
      email: `queue.plate.a.${stamp}@example.com`,
      password: 'TestPass123',
      options: {
        data: { first_name: 'ანა', last_name: 'გელაშვილი', vehicle_plate: plate },
      },
    });
    if (createdFirst.error) {
      if (createdFirst.error.message.toLowerCase().includes('rate limit')) return;
      throw createdFirst.error;
    }
    if (createdFirst.data.session) created.push(first);

    const second = client();
    const duplicate = await second.auth.signUp({
      email: `queue.plate.b.${stamp}@example.com`,
      password: 'TestPass123',
      options: {
        data: { first_name: 'ლევან', last_name: 'კაპანაძე', vehicle_plate: plate.toLowerCase() },
      },
    });
    expect(duplicate.error).not.toBeNull();
  });
});
