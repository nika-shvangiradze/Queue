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

function clearQueue() {
  sql(`DELETE FROM private.queue_entries WHERE status IN ('waiting', 'charging', 'left', 'removed', 'completed');`);
  sql(`DELETE FROM private.rate_limits;`);
}

function entryState(email: string) {
  return sql(`
    SELECT queue_rank::text || '|' || joined_at::text || '|' || join_seq::text || '|' || COALESCE(estimated_duration_minutes::text, 'null') || '|' || status
    FROM private.queue_entries
    WHERE user_id = (SELECT id FROM auth.users WHERE email = '${email}')
      AND status = 'waiting'
    LIMIT 1;
  `);
}

describe('estimated charging duration', () => {
  beforeEach(() => {
    clearQueue();
    sql(`UPDATE private.app_clock SET frozen_at = NULL WHERE id;`);
  });

  afterAll(() => {
    clearQueue();
  });

  it('joins with a valid estimated duration', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    const joined = await driver.rpc('join_queue_with_estimated_duration', {
      p_request_id: crypto.randomUUID(),
      p_estimated_duration_minutes: 90,
    });
    expect(joined.error).toBeNull();
    const snapshot = joined.data as { me: { estimatedDurationMinutes: number; position: number } };
    expect(snapshot.me.estimatedDurationMinutes).toBe(90);
    expect(snapshot.me.position).toBe(1);
  });

  it('rejects missing, zero, negative, and excessive durations', async () => {
    const driver = await signIn('mariam.demo@damteni.local');
    for (const minutes of [0, -15, 10, 20, 1095]) {
      const result = await driver.rpc('join_queue_with_estimated_duration', {
        p_request_id: crypto.randomUUID(),
        p_estimated_duration_minutes: minutes,
      });
      expect(result.error?.message).toMatch(/INVALID_DURATION/);
    }
    const missing = await driver.rpc('join_queue_with_estimated_duration', { p_request_id: crypto.randomUUID() } as never);
    expect(missing.error).not.toBeNull();
  });

  it('updates duration without changing queue position', async () => {
    const first = await signIn('nino.demo@damteni.local');
    const second = await signIn('giorgi.demo@damteni.local');
    expect((await first.rpc('join_queue_with_estimated_duration', { p_request_id: crypto.randomUUID(), p_estimated_duration_minutes: 60 })).error).toBeNull();
    const joined = await second.rpc('join_queue_with_estimated_duration', { p_request_id: crypto.randomUUID(), p_estimated_duration_minutes: 120 });
    expect(joined.error).toBeNull();
    const positionBefore = (joined.data as { me: { position: number } }).me.position;
    const before = entryState('giorgi.demo@damteni.local');
    const updated = await second.rpc('update_estimated_duration', {
      p_estimated_duration_minutes: 45,
      p_request_id: crypto.randomUUID(),
    });
    expect(updated.error).toBeNull();
    const after = entryState('giorgi.demo@damteni.local');
    expect(after.split('|').slice(0, 3)).toEqual(before.split('|').slice(0, 3));
    expect(after.split('|')[3]).toBe('45');
    const snapshot = updated.data as { me: { position: number; estimatedDurationMinutes: number } };
    expect(snapshot.me.position).toBe(positionBefore);
    expect(snapshot.me.estimatedDurationMinutes).toBe(45);
  });

  it('rejects unauthorized duration modification', async () => {
    const owner = await signIn('ana.demo@damteni.local');
    const other = await signIn('luka.demo@damteni.local');
    expect((await owner.rpc('join_queue_with_estimated_duration', { p_request_id: crypto.randomUUID(), p_estimated_duration_minutes: 60 })).error).toBeNull();
    const denied = await other.rpc('update_estimated_duration', {
      p_estimated_duration_minutes: 30,
      p_request_id: crypto.randomUUID(),
    });
    expect(denied.error?.message).toMatch(/NOT_IN_QUEUE/);
    expect(entryState('ana.demo@damteni.local').split('|')[3]).toBe('60');

    const adminDenied = await other.rpc('admin_update_estimated_duration', {
      p_entry_id: (await owner.rpc('get_queue_snapshot')).data
        ? ((await owner.rpc('get_queue_snapshot')).data as { me: { id: string } }).me.id
        : crypto.randomUUID(),
      p_estimated_duration_minutes: 30,
      p_reason: 'არაადმინი',
    });
    expect(adminDenied.error?.message).toMatch(/FORBIDDEN/);
  });

  it('keeps legacy waiting entries without an estimate valid', async () => {
    sql(`
      INSERT INTO private.queue_entries (
        user_id, profile_id, first_name, last_name, display_name, vehicle_plate_normalized, status, joined_at, estimated_duration_minutes
      )
      SELECT user_id, id, first_name, last_name, first_name || ' ' || last_name, vehicle_plate_normalized, 'waiting', clock_timestamp(), NULL
      FROM private.driver_profiles
      WHERE user_id = (SELECT id FROM auth.users WHERE email = 'dato.demo@damteni.local');
    `);
    const viewer = await signIn('mariam.demo@damteni.local');
    const snapshot = await viewer.rpc('get_queue_snapshot');
    expect(snapshot.error).toBeNull();
    const waiting = (snapshot.data as { waiting: Array<{ estimatedDurationMinutes: number | null }> }).waiting;
    expect(waiting.some((item) => item.estimatedDurationMinutes === null)).toBe(true);
  });

  it('returns sanitized forecast intervals without private identifiers', async () => {
    const viewer = await signIn('mariam.demo@damteni.local');
    const context = await viewer.rpc('get_queue_forecast_context');
    expect(context.error).toBeNull();
    const text = JSON.stringify(context.data);
    expect(text).not.toMatch(/user_id|userId|phone|email|vehicle|plate|profile_id/);
    const anon = client();
    const denied = await anon.rpc('get_queue_forecast_context');
    expect(denied.error).not.toBeNull();
  });

  it('lets an administrator update another waiting duration and records an audit row', async () => {
    const owner = await signIn('ana.demo@damteni.local');
    const admin = await signIn('admin.demo@damteni.local');
    const joined = await owner.rpc('join_queue_with_estimated_duration', {
      p_request_id: crypto.randomUUID(),
      p_estimated_duration_minutes: 60,
    });
    expect(joined.error).toBeNull();
    const entryId = (joined.data as { me: { id: string } }).me.id;
    const before = entryState('ana.demo@damteni.local');
    const updated = await admin.rpc('admin_update_estimated_duration', {
      p_entry_id: entryId,
      p_estimated_duration_minutes: 75,
      p_reason: 'ადგილობრივი შემოწმება',
    });
    expect(updated.error).toBeNull();
    const after = entryState('ana.demo@damteni.local');
    expect(after.split('|').slice(0, 3)).toEqual(before.split('|').slice(0, 3));
    expect(after.split('|')[3]).toBe('75');
    const audit = sql(`
      SELECT COUNT(*)::text FROM private.admin_audit_log
      WHERE action = 'update_estimated_duration' AND target_entry_id = '${entryId}';
    `);
    expect(Number(audit)).toBeGreaterThan(0);
  });
});
