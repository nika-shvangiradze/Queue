import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { fetchQueueSnapshot } from '../api/queueApi';
import { supabase } from '../../../shared/lib/supabase';
import type { QueueSnapshot } from '../model/types';

export const queueQueryKey = ['queue-snapshot'] as const;

export function useQueueSnapshot() {
  const queryClient = useQueryClient();
  const [connected, setConnected] = useState(true);
  const [stale, setStale] = useState(false);

  const query = useQuery({
    queryKey: queueQueryKey,
    queryFn: async () => {
      const snapshot = await fetchQueueSnapshot();
      setStale(false);
      return snapshot;
    },
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });

  useEffect(() => {
    let active = true;
    const channel = supabase
      .channel('queue-public-changes')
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
  }, [queryClient]);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange(() => {
      void queryClient.invalidateQueries({ queryKey: queueQueryKey });
    });
    return () => {
      data.subscription.unsubscribe();
    };
  }, [queryClient]);

  const writeSnapshot = (snapshot: QueueSnapshot) => {
    queryClient.setQueryData(queueQueryKey, snapshot);
  };

  return {
    snapshot: query.data,
    dataUpdatedAt: query.dataUpdatedAt,
    isLoading: query.isLoading,
    error: query.error,
    connected,
    stale: stale || query.isError,
    refetch: query.refetch,
    writeSnapshot,
  };
}
