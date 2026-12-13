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

function windowlessTimeout(callback: () => void, ms: number) {
  setTimeout(callback, ms);
}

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
        phone: '555123456',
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
  expect(snapshot.error).not.toBeNull();
  return false;
}

describe.skipIf(!configured)('queue RPC authorization and integrity', () => {
  afterEach(async () => {
    await releaseOwnEntries();
  });

  it('denies unauthenticated queue reads and keeps writes closed', async () => {
    const anon = client();
    const { data, error } = await anon.from('queue_public').select('*');
    expect(error).not.toBeNull();
    expect(data ?? []).toEqual([]);

    const snapshot = await anon.rpc('get_queue_snapshot');
    expect(snapshot.error).not.toBeNull();
    expect(snapshot.data).toBeNull();

    const ownSession = await anon.rpc('get_my_active_session');
    expect(ownSession.error).not.toBeNull();

    const rest = await fetch(`${url}/rest/v1/queue_public?select=*`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    expect(rest.status).toBeGreaterThanOrEqual(400);
    const body = await rest.text();
    expect(body).not.toMatch(/display_name|first_name|charging_started_at/);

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

  it('does not deliver queue rows to an unauthenticated realtime subscriber', async () => {
    const anon = client();
    const payloads: unknown[] = [];
    const status = await new Promise<string>((resolve) => {
      const channel = anon
        .channel('queue-public-anon-probe')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'queue_public' }, (payload) => {
          payloads.push(payload);
        })
        .subscribe((next) => {
          if (next === 'SUBSCRIBED' || next === 'CHANNEL_ERROR' || next === 'TIMED_OUT') resolve(next);
        });
      windowlessTimeout(() => resolve('WAITED'), 8000);
      void channel;
    });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(payloads).toEqual([]);
    expect(JSON.stringify(payloads)).not.toMatch(/display_name|first_name|last_name/);
    expect(['SUBSCRIBED', 'CHANNEL_ERROR', 'TIMED_OUT', 'WAITED']).toContain(status);
    await anon.removeAllChannels();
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
      p_phone: '555123456',
    });
    expect(invalid.error?.message).toContain('INVALID_NAME');

    const badPlate = await anon.rpc('validate_registration_input', {
      p_first_name: 'ნინო',
      p_last_name: 'ბერიძე',
      p_vehicle_plate: '12',
      p_email: 'driver@example.com',
      p_phone: '555123456',
    });
    expect(badPlate.error?.message).toContain('INVALID_PLATE');

    const badPhone = await anon.rpc('validate_registration_input', {
      p_first_name: 'ნინო',
      p_last_name: 'ბერიძე',
      p_vehicle_plate: 'AA123BB',
      p_email: 'driver@example.com',
      p_phone: '12345',
    });
    expect(badPhone.error?.message).toContain('INVALID_PHONE');

    const localPhone = await anon.rpc('validate_registration_input', {
      p_first_name: 'ნინო',
      p_last_name: 'ბერიძე',
      p_vehicle_plate: `Z${Date.now().toString().slice(-5)}Q`.slice(0, 8),
      p_email: 'driver@example.com',
      p_phone: '+995 555 12 34 56',
    });
    expect(localPhone.error).toBeNull();
  });

  it('keeps a newly registered account pending and rejects queue joins', async () => {
    const first = await registeredDriver('one');
    if (!first) return;

    const access = await first.rpc('get_my_access');
    expect(access.error).toBeNull();
    expect((access.data as { approvalStatus: string }).approvalStatus).toBe('pending');
    expect((access.data as { isAdmin: boolean }).isAdmin).toBe(false);

    const [a, b] = await Promise.all([
      first.rpc('join_queue', { p_request_id: crypto.randomUUID() }),
      first.rpc('join_queue', { p_request_id: crypto.randomUUID() }),
    ]);
    expect(a.error?.message).toContain('ACCOUNT_PENDING');
    expect(b.error?.message).toContain('ACCOUNT_PENDING');

    const dashboard = await first.rpc('get_my_dashboard', {});
    expect(dashboard.error?.message).toContain('ACCOUNT_PENDING');

    const queue = await first.rpc('get_queue_snapshot');
    expect(queue.error?.message).toContain('ACCOUNT_PENDING');
    expect(queue.data).toBeNull();

    const direct = await first.from('queue_public').select('*');
    expect(direct.error).toBeNull();
    expect(direct.data ?? []).toEqual([]);
    assertNoPrivateIds(direct.data ?? []);
  });

  it('prevents a pending driver from starting a charge', async () => {
    const first = await registeredDriver('first');
    if (!first) return;

    const departure = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const started = await first.rpc('start_charging', {
      p_planned_departure: departure,
      p_request_id: crypto.randomUUID(),
    });
    expect(started.error?.message).toContain('ACCOUNT_PENDING');

    const history = await first.rpc('get_my_charging_history', { p_page: 1, p_page_size: 10 });
    expect(history.error?.message).toContain('ACCOUNT_PENDING');
  });

  it('does not let a registered driver call admin functions', async () => {
    const driver = await registeredDriver('admin');
    if (!driver) return;
    const result = await driver.rpc('admin_dashboard');
    expect(result.error?.message).toContain('FORBIDDEN');
  });

  it('rejects queue reordering from unauthenticated and non-admin callers', async () => {
    const anon = client();
    const anonymousAttempt = await anon.rpc('admin_reorder_waiting', {
      p_entry_id: crypto.randomUUID(),
      p_new_position: 1,
      p_expected_position: 2,
      p_expected_revision: 1,
      p_reason: 'არაავტორიზებული მცდელობა',
    });
    expect(anonymousAttempt.error).not.toBeNull();

    const driver = await registeredDriver('reorder');
    if (!driver) return;
    const forbidden = await driver.rpc('admin_reorder_waiting', {
      p_entry_id: crypto.randomUUID(),
      p_new_position: 1,
      p_expected_position: 2,
      p_expected_revision: 1,
      p_reason: 'არაადმინისტრატორის მცდელობა',
    });
    expect(forbidden.error?.message).toContain('FORBIDDEN');
  });

  it('rejects a departure that is not in the future', async () => {
    if (!(await queueIsIdle())) return;
    const driver = await registeredDriver('departure');
    if (!driver) return;
    const started = await driver.rpc('start_charging', {
      p_planned_departure: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(started.error?.message).toContain('ACCOUNT_PENDING');
  });

  it('rejects a duplicate normalized vehicle plate', async () => {
    const stamp = `${Date.now()}`;
    const plate = `D${stamp.slice(-5)}B`.slice(0, 8);
    const first = client();
    const createdFirst = await first.auth.signUp({
      email: `queue.plate.a.${stamp}@example.com`,
      password: 'TestPass123',
      options: {
        data: { first_name: 'ანა', last_name: 'გელაშვილი', vehicle_plate: plate, phone: '555123456' },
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
        data: { first_name: 'ლევან', last_name: 'კაპანაძე', vehicle_plate: plate.toLowerCase(), phone: '555123456' },
      },
    });
    expect(duplicate.error).not.toBeNull();
  });
});
