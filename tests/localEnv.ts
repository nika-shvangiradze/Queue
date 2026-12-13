import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function loadEnvFile(path: string, override = false) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index === -1) continue;
    const key = trimmed.slice(0, index);
    const value = trimmed.slice(index + 1);
    if (override || !process.env[key]) process.env[key] = value;
  }
}

export function loadLocalTestEnv() {
  loadEnvFile(resolve('.env.development.local'), true);
  const url = process.env.VITE_SUPABASE_URL ?? '';
  if (url && !/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(url)) {
    throw new Error('Integration tests refuse to use a non-local database.');
  }
  return {
    url,
    key: process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '',
  };
}

export function assertLocalDatabaseUrl(url: string) {
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(url)) {
    throw new Error('Refusing to run against a non-local database.');
  }
}
