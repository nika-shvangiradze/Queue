import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '../../shared/lib/supabase';
import { fetchQueueSnapshot } from '../queue/api/queueApi';
import { AuthContext, type AuthContextValue } from './authContext';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;

    void supabase.auth.getSession().then(async ({ data }) => {
      if (!active) return;
      const current = data.session;
      if (current?.user.is_anonymous) {
        try {
          const snapshot = await fetchQueueSnapshot();
          if (!snapshot.me) {
            await supabase.auth.signOut({ scope: 'local' });
            if (active) setSession(null);
          } else if (active) {
            setSession(current);
          }
        } catch {
          if (active) setSession(current);
        }
      } else if (active) {
        setSession(current);
      }
      if (active) setReady(true);
    });

    const { data } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
      setReady(true);
    });

    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  const value = useMemo<AuthContextValue>(() => {
    const user = session?.user ?? null;
    return {
      session,
      user,
      ready,
      isRegistered: Boolean(user && !user.is_anonymous),
    };
  }, [ready, session]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}