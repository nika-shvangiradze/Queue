import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '../../shared/lib/supabase';
import { fetchOwnSession } from '../queue/api/queueApi';
import { fetchMyAccess } from './api/accessApi';
import type { AccountAccess } from './access';
import { AuthContext, type AuthContextValue } from './authContext';
import { messageFromError } from '../queue/lib/errors';

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [access, setAccess] = useState<AccountAccess | null>(null);
  const [accessReady, setAccessReady] = useState(false);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [accessFor, setAccessFor] = useState<string | null>(null);
  const [hasLegacySession, setHasLegacySession] = useState<boolean | null>(null);

  const refreshLegacySession = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    const current = data.session;
    if (!current?.user.is_anonymous) {
      setHasLegacySession(false);
      return;
    }
    try {
      const own = await fetchOwnSession();
      if (!own) {
        await supabase.auth.signOut({ scope: 'local' });
        setSession(null);
        setHasLegacySession(false);
        return;
      }
      setHasLegacySession(true);
    } catch {
      await supabase.auth.signOut({ scope: 'local' });
      setSession(null);
      setHasLegacySession(false);
    }
  }, []);

  const refreshAccess = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    const current = data.session;
    if (!current || current.user.is_anonymous) {
      setAccess(null);
      setAccessError(null);
      setAccessFor(current?.user.id ?? null);
      setAccessReady(true);
      return null;
    }
    try {
      const next = await fetchMyAccess();
      setAccess(next);
      setAccessError(null);
      setAccessFor(current.user.id);
      setAccessReady(true);
      if (!next.isAdmin && next.approvalStatus !== 'approved') {
        queryClient.removeQueries({ queryKey: ['queue-snapshot'] });
        queryClient.removeQueries({ queryKey: ['my-dashboard'] });
        queryClient.removeQueries({ queryKey: ['my-history'] });
      }
      return next;
    } catch (error) {
      const raw =
        typeof error === 'object' && error !== null && 'message' in error
          ? String((error as { message: unknown }).message)
          : String(error ?? '');
      if (raw.includes('NOT_AUTHENTICATED') || raw.includes('PROFILE_REQUIRED') || raw.includes('REGISTERED_ACCOUNT_REQUIRED')) {
        await supabase.auth.signOut({ scope: 'local' });
        setSession(null);
        setAccess(null);
        setAccessError(null);
        setAccessFor(null);
        setAccessReady(true);
        queryClient.clear();
        return null;
      }
      setAccessError(messageFromError(error));
      setAccessFor(current.user.id);
      setAccessReady(true);
      return null;
    }
  }, [queryClient]);

  useEffect(() => {
    let active = true;

    void supabase.auth.getSession().then(async ({ data }) => {
      if (!active) return;
      const current = data.session;
      if (current?.user.is_anonymous) {
        try {
          const own = await fetchOwnSession();
          if (!own) {
            await supabase.auth.signOut({ scope: 'local' });
            if (active) {
              setSession(null);
              setHasLegacySession(false);
            }
          } else if (active) {
            setSession(current);
            setHasLegacySession(true);
          }
        } catch {
          await supabase.auth.signOut({ scope: 'local' });
          if (active) {
            setSession(null);
            setHasLegacySession(false);
          }
        }
      } else if (active) {
        setSession(current);
        setHasLegacySession(false);
      }
      if (active) setReady(true);
    });

    const { data } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
      setAccessReady(false);
      if (!next) {
        setAccess(null);
        setHasLegacySession(false);
        queryClient.clear();
      } else if (next.user.is_anonymous) {
        setHasLegacySession(null);
        void refreshLegacySession();
      } else {
        setHasLegacySession(false);
      }
      setReady(true);
    });

    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [queryClient, refreshLegacySession]);

  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => {
      void refreshAccess();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [ready, refreshAccess, session?.user.id]);

  useEffect(() => {
    const userId = session?.user.id;
    if (!userId || session?.user.is_anonymous) return;

    const channel = supabase
      .channel(`account-status-${userId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'account_status', filter: `user_id=eq.${userId}` },
        () => {
          void refreshAccess();
        },
      )
      .subscribe();

    const refresh = () => {
      void refreshAccess();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    const timer = window.setInterval(refresh, 8000);

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', refresh);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', refresh);
      void supabase.removeChannel(channel);
    };
  }, [refreshAccess, session?.user.id, session?.user.is_anonymous]);

  const value = useMemo<AuthContextValue>(() => {
    const user = session?.user ?? null;
    return {
      session,
      user,
      ready,
      isRegistered: Boolean(user && !user.is_anonymous),
      isAnonymous: Boolean(user?.is_anonymous),
      hasLegacySession,
      access,
      accessReady: accessReady && accessFor === (session?.user.id ?? null),
      accessError,
      refreshAccess,
      refreshLegacySession,
    };
  }, [access, accessError, accessFor, accessReady, hasLegacySession, ready, refreshAccess, refreshLegacySession, session]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
