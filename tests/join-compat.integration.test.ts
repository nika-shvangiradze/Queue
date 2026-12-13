import { createClient, type SupabaseClient } from '@supabase/supabase-js';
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

function clearQueue() {
  sql(`DELETE FROM private.queue_entries WHERE status IN ('waiting', 'charging', 'left', 'removed');`);
  sql(`DELETE FROM private.rate_limits;`);
}

function durationOf(email: string) {
  return sql(`
    SELECT COALESCE(estimated_duration_minutes::text, 'null')
    FROM private.queue_entries
    WHERE user_id = (SELECT id FROM auth.users WHERE email = '${email}')
      AND status = 'waiting'
    LIMIT 1;
  `);
}

async function legacyJoin(session: SupabaseClient<Database>, requestId = crypto.randomUUID()) {
  return session.rpc('join_queue', { p_request_id: requestId });
}

describe('join_queue compatibility contracts', () => {
  beforeEach(() => {
    clearQueue();
  });

  afterAll(() => {
    clearQueue();
  });

  it('keeps the deployed join_queue contract and stores an unknown duration', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    const joined = await legacyJoin(driver);
    expect(joined.error).toBeNull();
    expect(durationOf('mariam.demo@damteni.local')).toBe('null');
    const snapshot = joined.data as { me: { estimatedDurationMinutes: number | null; position: number } };
    expect(snapshot.me.estimatedDurationMinutes).toBeNull();
    expect(snapshot.me.position).toBe(1);
  });

  it('requires and validates duration on the versioned join contract', async () => {
    const driver = await signIn('nino.demo@damteni.local');
    const missing = await driver.rpc('join_queue_with_estimated_duration', {
      p_request_id: crypto.randomUUID(),
    } as never);
    expect(missing.error).not.toBeNull();
    expect(durationOf('nino.demo@damteni.local')).toBe('');

    const invalid = await driver.rpc('join_queue_with_estimated_duration', {
      p_request_id: crypto.randomUUID(),
      p_estimated_duration_minutes: 10,
    });
    expect(invalid.error?.message).toMatch(/INVALID_DURATION/);

    const joined = await driver.rpc('join_queue_with_estimated_duration', {
      p_request_id: crypto.randomUUID(),
      p_estimated_duration_minutes: 45,
    });
    expect(joined.error).toBeNull();
    expect(durationOf('nino.demo@damteni.local')).toBe('45');
  });

  it('does not accept duration arguments on the legacy contract', async () => {
    const driver = await signIn('giorgi.demo@damteni.local');
    const mismatched = await driver.rpc('join_queue', {
      p_request_id: crypto.randomUUID(),
      p_estimated_duration_minutes: 60,
    } as never);
    expect(mismatched.error).not.toBeNull();
    expect(durationOf('giorgi.demo@damteni.local')).toBe('');
  });

  it('lets legacy and versioned clients coexist without duplicate ranks', async () => {
    const legacy = await signIn('ana.demo@damteni.local');
    const modern = await signIn('luka.demo@damteni.local');
    const [legacyResult, modernResult] = await Promise.all([
      legacyJoin(legacy),
      modern.rpc('join_queue_with_estimated_duration', {
        p_request_id: crypto.randomUUID(),
        p_estimated_duration_minutes: 90,
      }),
    ]);
    expect(legacyResult.error).toBeNull();
    expect(modernResult.error).toBeNull();
    expect(durationOf('ana.demo@damteni.local')).toBe('null');
    expect(durationOf('luka.demo@damteni.local')).toBe('90');
    const ranks = sql(`
      SELECT count(*)::text || ',' || count(DISTINCT queue_rank)::text || ',' || count(*) FILTER (WHERE status = 'charging')::text
      FROM private.queue_entries
      WHERE status = 'waiting';
    `);
    expect(ranks).toBe('2,2,0');
  });

  it('rejects pending, suspended, and anonymous callers on both contracts', async () => {
    const pending = await signIn('pending.demo@damteni.local');
    const suspended = await signIn('blocked.demo@damteni.local');
    const anon = client();

    const pendingLegacy = await legacyJoin(pending);
    const pendingModern = await pending.rpc('join_queue_with_estimated_duration', {
      p_request_id: crypto.randomUUID(),
      p_estimated_duration_minutes: 60,
    });
    const suspendedLegacy = await legacyJoin(suspended);
    const suspendedModern = await suspended.rpc('join_queue_with_estimated_duration', {
      p_request_id: crypto.randomUUID(),
      p_estimated_duration_minutes: 60,
    });
    const anonLegacy = await anon.rpc('join_queue', { p_request_id: crypto.randomUUID() });
    const anonModern = await anon.rpc('join_queue_with_estimated_duration', {
      p_request_id: crypto.randomUUID(),
      p_estimated_duration_minutes: 60,
    });

    expect(pendingLegacy.error?.message).toMatch(/ACCOUNT_PENDING/);
    expect(pendingModern.error?.message).toMatch(/ACCOUNT_PENDING/);
    expect(suspendedLegacy.error?.message).toMatch(/ACCOUNT_SUSPENDED|ACCOUNT_PENDING|FORBIDDEN/);
    expect(suspendedModern.error?.message).toMatch(/ACCOUNT_SUSPENDED|ACCOUNT_PENDING|FORBIDDEN/);
    expect(anonLegacy.error).not.toBeNull();
    expect(anonModern.error).not.toBeNull();
    expect(sql(`SELECT count(*)::text FROM private.queue_entries WHERE status IN ('waiting', 'charging');`)).toBe('0');
  });

  it('exposes exactly one legacy join_queue signature', () => {
    const signatures = sql(`
      SELECT COALESCE(string_agg(pg_get_function_identity_arguments(p.oid), ' | ' ORDER BY pg_get_function_identity_arguments(p.oid)), '')
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'join_queue';
    `);
    expect(signatures).toBe('p_request_id uuid');
    const versioned = sql(`
      SELECT pg_get_function_identity_arguments(p.oid)
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'join_queue_with_estimated_duration';
    `);
    expect(versioned).toBe('p_estimated_duration_minutes integer, p_request_id uuid');
  });
});
