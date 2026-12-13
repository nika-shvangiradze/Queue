import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';

const env = Object.fromEntries(
  readFileSync('.env.development.local', 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.includes('='))
    .map((line) => {
      const index = line.indexOf('=');
      return [line.slice(0, index), line.slice(index + 1)];
    }),
);

const url = env.VITE_SUPABASE_URL;
const key = env.VITE_SUPABASE_PUBLISHABLE_KEY;
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(url ?? '')) {
  console.error('check-realtime-privacy refuses to run against a non-local database.');
  process.exit(1);
}
const client = createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const payload = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('realtime timeout')), 15000);
  const channel = client
    .channel('privacy-check')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'queue_public' }, (event) => {
      clearTimeout(timer);
      resolve(event);
      void client.removeChannel(channel);
    })
    .subscribe(async (status) => {
      if (status !== 'SUBSCRIBED') return;
      const driver = createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { error: signError } = await driver.auth.signInAnonymously();
      if (signError) {
        reject(signError);
        return;
      }
      const { error } = await driver.rpc('join_queue', {
        p_first_name: 'რეალ',
        p_last_name: 'ტაიმი',
      });
      if (error) reject(error);
    });
});

const serialized = JSON.stringify(payload);
if (/user_id|userId|admin_user_id|profile_id/.test(serialized)) {
  console.error(serialized);
  process.exit(1);
}

console.log('Realtime payload has no private identifiers');
console.log(serialized);
