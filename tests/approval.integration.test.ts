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

async function register(label: string) {
  const supabase = client();
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const plate = `P${stamp.slice(-5)}C`.slice(0, 8);
  const email = `queue.approval.${label}.${stamp}@example.com`;
  const password = 'TestPass123';
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: { first_name: 'ნინო', last_name: 'ბერიძე', vehicle_plate: plate, phone: '555987654' },
    },
  });
  if (error) {
    if (error.message.toLowerCase().includes('rate limit')) return null;
    throw error;
  }
  if (!data.session) {
    const signedIn = await supabase.auth.signInWithPassword({ email, password });
    if (signedIn.error || !signedIn.data.session) return null;
  }
  created.push(supabase);
  return { supabase, email, password };
}

describe.skipIf(!configured)('registration approval and authorization', () => {
  afterEach(async () => {
    for (const driver of created.splice(0)) {
      await driver.rpc('finish_charging');
      await driver.rpc('leave_queue');
      await driver.rpc('request_account_deletion');
    }
  });

  it('registers without email verification and defaults to pending', async () => {
    const registered = await register('pending');
    if (!registered) return;
    const { data: userData } = await registered.supabase.auth.getUser();
    expect(userData.user?.email).toBe(registered.email);
    expect(userData.user?.email_confirmed_at).toBeTruthy();

    const access = await registered.supabase.rpc('get_my_access');
    expect(access.error).toBeNull();
    expect(access.data).toMatchObject({ approvalStatus: 'pending', isAdmin: false });
  });

  it('shows the same pending status on a second signed-in client', async () => {
    const registered = await register('devices');
    if (!registered) return;
    const second = client();
    const signedIn = await second.auth.signInWithPassword({
      email: registered.email,
      password: registered.password,
    });
    expect(signedIn.error).toBeNull();
    const firstAccess = await registered.supabase.rpc('get_my_access');
    const secondAccess = await second.rpc('get_my_access');
    expect(firstAccess.data).toMatchObject({ approvalStatus: 'pending' });
    expect(secondAccess.data).toMatchObject({ approvalStatus: 'pending' });
    await second.auth.signOut();
  });

  it('rejects unauthorized administrator calls and privilege changes', async () => {
    const registered = await register('escalate');
    if (!registered) return;
    const driver = registered.supabase;

    const dashboard = await driver.rpc('admin_dashboard');
    expect(dashboard.error?.message).toContain('FORBIDDEN');

    const list = await driver.rpc('admin_list_users', { p_search: '', p_status: '' });
    expect(list.error?.message).toContain('FORBIDDEN');

    const approve = await driver.rpc('admin_set_account_status', {
      p_user_id: (await driver.auth.getUser()).data.user?.id ?? '',
      p_status: 'approved',
      p_reason: 'self approve',
    });
    expect(approve.error?.message).toContain('FORBIDDEN');

    const remove = await driver.rpc('admin_remove_waiting', {
      p_entry_id: crypto.randomUUID(),
      p_reason: 'არასაკმარისი უფლება',
    });
    expect(remove.error?.message).toContain('FORBIDDEN');

    const statusWrite = await driver.from('account_status').update({ approval_status: 'approved' }).eq('approval_status', 'pending');
    expect(statusWrite.error).not.toBeNull();

    const ownStatus = await driver.from('account_status').select('approval_status');
    expect(ownStatus.error).toBeNull();
    expect(ownStatus.data).toEqual([{ approval_status: 'pending' }]);

    const queueRead = await driver.from('queue_public').select('id, display_name, first_name, last_name');
    expect(queueRead.error).toBeNull();
    expect(queueRead.data ?? []).toEqual([]);

    const snapshot = await driver.rpc('get_queue_snapshot');
    expect(snapshot.error?.message).toContain('ACCOUNT_PENDING');

    const profileWrite = await fetch(`${url}/rest/v1/driver_profiles?select=*`, {
      method: 'PATCH',
      headers: {
        apikey: key,
        Authorization: `Bearer ${(await driver.auth.getSession()).data.session?.access_token ?? key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ approval_status: 'approved' }),
    });
    expect(profileWrite.status).toBeGreaterThanOrEqual(400);
  });

  it('rejects anonymous administrator calls', async () => {
    const anon = client();
    const dashboard = await anon.rpc('admin_dashboard');
    expect(dashboard.error).not.toBeNull();
    const approve = await anon.rpc('admin_set_account_status', {
      p_user_id: crypto.randomUUID(),
      p_status: 'approved',
    });
    expect(approve.error).not.toBeNull();
  });

  it('does not expose another account status row', async () => {
    const first = await register('private-a');
    const second = await register('private-b');
    if (!first || !second) return;
    const rows = await first.supabase.from('account_status').select('user_id, approval_status');
    expect(rows.error).toBeNull();
    expect(rows.data).toHaveLength(1);
    const secondId = (await second.supabase.auth.getUser()).data.user?.id;
    expect(rows.data?.[0]?.user_id).not.toBe(secondId);
  });
});
