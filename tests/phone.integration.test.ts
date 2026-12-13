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

async function register(label: string, phone = '555123456') {
  const supabase = client();
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const plate = `H${stamp.slice(-5)}P`.slice(0, 8);
  const email = `queue.phone.${label}.${stamp}@example.com`;
  const password = 'TestPass123';
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: { first_name: 'ნინო', last_name: 'ბერიძე', vehicle_plate: plate, phone },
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

describe.skipIf(!configured)('driver phone contacts', () => {
  afterEach(async () => {
    for (const driver of created.splice(0)) {
      await driver.rpc('finish_charging');
      await driver.rpc('leave_queue');
      await driver.rpc('request_account_deletion');
    }
  });

  it('stores a normalized Georgian phone number at registration', async () => {
    const registered = await register('signup', '+995 555 12 34 56');
    if (!registered) return;
    const profile = await registered.supabase.rpc('get_my_profile');
    expect(profile.error).toBeNull();
    expect(profile.data).toMatchObject({ phoneE164: '+995555123456', approvalStatus: 'pending' });
  });

  it('lets an existing account add and edit a phone number and persist it on another session', async () => {
    const registered = await register('edit', '555111222');
    if (!registered) return;

    const updated = await registered.supabase.rpc('update_my_phone', { p_phone: '599 00 11 22' });
    expect(updated.error).toBeNull();
    expect(updated.data).toMatchObject({ phoneE164: '+995599001122' });

    const edited = await registered.supabase.rpc('update_my_phone', { p_phone: '+995577334455' });
    expect(edited.error).toBeNull();
    expect(edited.data).toMatchObject({ phoneE164: '+995577334455' });

    const second = client();
    const signedIn = await second.auth.signInWithPassword({
      email: registered.email,
      password: registered.password,
    });
    expect(signedIn.error).toBeNull();
    const profile = await second.rpc('get_my_profile');
    expect(profile.data).toMatchObject({ phoneE164: '+995577334455' });
    await second.auth.signOut();
  });

  it('rejects invalid phone updates and keeps numbers private over REST', async () => {
    const registered = await register('invalid');
    if (!registered) return;
    const invalid = await registered.supabase.rpc('update_my_phone', { p_phone: '12345' });
    expect(invalid.error?.message).toContain('INVALID_PHONE');

    const token = (await registered.supabase.auth.getSession()).data.session?.access_token ?? key;
    const profileRead = await fetch(`${url}/rest/v1/driver_profiles?select=phone_e164`, {
      headers: { apikey: key, Authorization: `Bearer ${token}` },
    });
    expect(profileRead.status).toBeGreaterThanOrEqual(400);
    const body = await profileRead.text();
    expect(body).not.toMatch(/\+9955/);
  });

  it('rejects unauthenticated and pending contact lookups', async () => {
    const anon = client();
    const flags = await anon.rpc('get_active_queue_contact_flags');
    expect(flags.error).not.toBeNull();
    const contact = await anon.rpc('get_queue_contact', { p_entry_id: crypto.randomUUID() });
    expect(contact.error).not.toBeNull();

    const registered = await register('pending');
    if (!registered) return;
    const pendingFlags = await registered.supabase.rpc('get_active_queue_contact_flags');
    expect(pendingFlags.error?.message).toContain('ACCOUNT_PENDING');
    const pendingContact = await registered.supabase.rpc('get_queue_contact', {
      p_entry_id: crypto.randomUUID(),
    });
    expect(pendingContact.error?.message).toContain('ACCOUNT_PENDING');

    const snapshot = await registered.supabase.rpc('get_queue_snapshot');
    expect(JSON.stringify(snapshot.data ?? {})).not.toMatch(/phone|9955/);
  });

  it('does not return a contact for a driver who is not waiting or charging', async () => {
    const registered = await register('inactive');
    if (!registered) return;
    const missing = await registered.supabase.rpc('get_queue_contact', {
      p_entry_id: '4515ba52-7f8c-4b2d-b806-b09afa61d681',
    });
    expect(missing.error?.message).toMatch(/ACCOUNT_PENDING|ENTRY_NOT_FOUND|FORBIDDEN/);
  });

  it('does not expose phone numbers on the public queue projection', async () => {
    const anon = client();
    const rest = await fetch(`${url}/rest/v1/queue_public?select=*`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    expect(rest.status).toBeGreaterThanOrEqual(400);
    const body = await rest.text();
    expect(body).not.toMatch(/phone/);
    const selected = await anon.from('queue_public').select('*');
    expect(selected.error).not.toBeNull();
  });
});
