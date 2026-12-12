import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { fetchQueueSnapshot } from '../api/queueApi';
import { supabase } from '../../../shared/lib/supabase';
import { useAuth } from '../../auth/useAuth';
import type { QueueSnapshot } from '../model/types';

export const queueQueryKey = ['queue-snapshot'] as const;

export function useQueueSnapshot() {
  const queryClient = useQueryClient();
  const { access, session } = useAuth();
  const [connected, setConnected] = useState(true);
  const [stale, setStale] = useState(false);
  const allowed = access?.isAdmin === true || access?.approvalStatus === 'approved';
  const accessKey = `${session?.user.id ?? 'none'}:${access?.approvalStatus ?? 'none'}:${access?.isAdmin === true ? 'admin' : 'driver'}`;

  const query = useQuery({
    queryKey: [...queueQueryKey, accessKey],
    queryFn: async () => {
      const snapshot = await fetchQueueSnapshot();
      setStale(false);
      return snapshot;
    },
    enabled: allowed,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });

  useEffect(() => {
    if (!allowed) {
      queryClient.removeQueries({ queryKey: queueQueryKey });
      return;
    }

    let active = true;
    const channel = supabase
      .channel(`queue-public-changes-${accessKey}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'queue_public' },
        () => {
          void queryClient.invalidateQueries({ queryKey: queueQueryKey });
        },
      )
      .subscribe((status) => {
        if (!active) return;
        if (status === 'SUBSCRIBED') {
          setConnected(true);
          void queryClient.invalidateQueries({ queryKey: queueQueryKey });
        }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          setConnected(false);
          setStale(true);
        }
      });

    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: queueQueryKey });
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', () => {
      setConnected(false);
      setStale(true);
    });

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', refresh);
      void supabase.removeChannel(channel);
    };
  }, [accessKey, allowed, queryClient]);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange(() => {
      void queryClient.invalidateQueries({ queryKey: queueQueryKey });
    });
    return () => {
      data.subscription.unsubscribe();
    };
  }, [queryClient]);

  const writeSnapshot = (snapshot: QueueSnapshot) => {
    queryClient.setQueryData([...queueQueryKey, accessKey], snapshot);
  };

  return {
    snapshot: allowed ? query.data : undefined,
    dataUpdatedAt: query.dataUpdatedAt,
    isLoading: allowed && query.isLoading,
    error: query.error,
    connected,
    stale: stale || query.isError,
    refetch: query.refetch,
    writeSnapshot,
  };
}
