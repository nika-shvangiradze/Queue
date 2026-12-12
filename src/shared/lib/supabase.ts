import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../types/database';

const url = import.meta.env.VITE_SUPABASE_URL;
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

export const isSupabaseConfigured = Boolean(url && publishableKey);

export const REMEMBER_KEY = 'charging-queue-remember';
export const DRIVER_STORAGE_KEY = 'charging-queue-driver';

export function isRememberMeEnabled(): boolean {
  if (typeof localStorage === 'undefined') return true;
  return localStorage.getItem(REMEMBER_KEY) !== '0';
}

export function setRememberMe(enabled: boolean): void {
  localStorage.setItem(REMEMBER_KEY, enabled ? '1' : '0');
  if (enabled) {
    const sessionValue = sessionStorage.getItem(DRIVER_STORAGE_KEY);
    if (sessionValue && !localStorage.getItem(DRIVER_STORAGE_KEY)) {
      localStorage.setItem(DRIVER_STORAGE_KEY, sessionValue);
    }
    sessionStorage.removeItem(DRIVER_STORAGE_KEY);
  } else {
    const localValue = localStorage.getItem(DRIVER_STORAGE_KEY);
    if (localValue && !sessionStorage.getItem(DRIVER_STORAGE_KEY)) {
      sessionStorage.setItem(DRIVER_STORAGE_KEY, localValue);
    }
    localStorage.removeItem(DRIVER_STORAGE_KEY);
  }
}

const driverStorage = {
  getItem(key: string): string | null {
    if (isRememberMeEnabled()) {
      return localStorage.getItem(key) ?? sessionStorage.getItem(key);
    }
    return sessionStorage.getItem(key);
  },
  setItem(key: string, value: string): void {
    if (isRememberMeEnabled()) {
      localStorage.setItem(key, value);
      sessionStorage.removeItem(key);
      return;
    }
    sessionStorage.setItem(key, value);
    localStorage.removeItem(key);
  },
  removeItem(key: string): void {
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
  },
};

function createBrowserClient(
  storageKey: string,
  storage?: typeof driverStorage,
): SupabaseClient<Database> {
  return createClient<Database>(url ?? '', publishableKey ?? '', {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      flowType: 'pkce',
      storageKey,
      ...(storage ? { storage } : {}),
    },
  });
}

export const supabase = createBrowserClient(DRIVER_STORAGE_KEY, driverStorage);
export const adminSupabase = createBrowserClient('charging-queue-admin');
