import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { fetchQueueSnapshot } from '../api/queueApi';
import { supabase } from '../../../shared/lib/supabase';
import { createCoalescer } from '../../../shared/lib/coalesce';
import { scheduleSkippedRefresh, shouldSkipRealtime } from '../../../shared/lib/localSync';
import { useAuth } from '../../auth/useAuth';
import type { QueueSnapshot } from '../model/types';

export const queueQueryKey = ['queue-snapshot'] as const;

type QueueListener = {
  onChange: () => void;
  onStatus: (status: string) => void;
};

let queueChannel: ReturnType<typeof supabase.channel> | null = null;
let queueRefs = 0;
let queueScope = '';
let releaseTimer: number | null = null;
const queueListeners = new Set<QueueListener>();

function emitQueueChange() {
  for (const listener of queueListeners) listener.onChange();
}

function emitQueueStatus(status: string) {
  for (const listener of queueListeners) listener.onStatus(status);
}

function openQueueChannel(scope: string) {
  if (queueChannel && queueScope === scope) return;
  if (queueChannel) {
    void supabase.removeChannel(queueChannel);
    queueChannel = null;
  }
  queueScope = scope;
  queueChannel = supabase
    .channel(`queue-public-changes-${scope}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'queue_public' }, () => {
      emitQueueChange();
    })
    .subscribe((status) => {
      emitQueueStatus(status);
    });
}

function retainQueueChannel(scope: string, listener: QueueListener) {
  if (releaseTimer !== null) {
    window.clearTimeout(releaseTimer);
    releaseTimer = null;
  }
  queueListeners.add(listener);
  queueRefs += 1;
  openQueueChannel(scope);
  return () => {
    queueListeners.delete(listener);
    queueRefs = Math.max(0, queueRefs - 1);
    if (queueRefs > 0) return;
    releaseTimer = window.setTimeout(() => {
      releaseTimer = null;
      if (queueRefs > 0 || !queueChannel) return;
      void supabase.removeChannel(queueChannel);
      queueChannel = null;
      queueScope = '';
    }, 250);
  };
}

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
    staleTime: 15_000,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
  });

  useEffect(() => {
    if (!allowed) {
      queryClient.removeQueries({ queryKey: queueQueryKey });
      return;
    }

    let active = true;
    let sawSubscribe = false;
    const subscribedAfter = Date.now();
    const refresh = createCoalescer(() => {
      const skipQueue = shouldSkipRealtime('queue');
      const skipContacts = shouldSkipRealtime('contacts');
      if (!skipQueue) {
        void queryClient.invalidateQueries({ queryKey: queueQueryKey });
      }
      if (!skipContacts) {
        void queryClient.invalidateQueries({ queryKey: ['queue-contact-flags'] });
      }
      if (skipQueue || skipContacts) {
        scheduleSkippedRefresh(() => {
          void queryClient.invalidateQueries({ queryKey: queueQueryKey });
          void queryClient.invalidateQueries({ queryKey: ['queue-contact-flags'] });
        });
      }
    });

    const release = retainQueueChannel(accessKey, {
      onChange: () => {
        refresh.schedule();
      },
      onStatus: (status) => {
        if (!active) return;
        if (status === 'SUBSCRIBED') {
          setConnected(true);
          if (sawSubscribe) {
            refresh.schedule();
          } else {
            sawSubscribe = true;
            const state = queryClient.getQueryState([...queueQueryKey, accessKey]);
            const fetching = state?.fetchStatus === 'fetching';
            const updatedAt = state?.dataUpdatedAt ?? 0;
            const missedGap = updatedAt > 0 && updatedAt < subscribedAfter;
            if (!fetching && (missedGap || state?.status === 'error')) {
              refresh.schedule();
            }
          }
        }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          setConnected(false);
          setStale(true);
        }
      },
    });

    let hidden = document.visibilityState === 'hidden';
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hidden = true;
        return;
      }
      if (!hidden) return;
      hidden = false;
      refresh.schedule();
    };

    const onOnline = () => {
      setConnected(true);
      refresh.schedule();
    };
    const onOffline = () => {
      setConnected(false);
      setStale(true);
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      active = false;
      refresh.cancel();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      release();
    };
  }, [accessKey, allowed, queryClient]);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') {
        void queryClient.invalidateQueries({ queryKey: queueQueryKey });
      }
    });
    return () => {
      data.subscription.unsubscribe();
    };
  }, [queryClient]);

  useEffect(() => {
    if (connected || !allowed) return;
    let delay = 5000;
    let timer = 0;
    let cancelled = false;

    const tick = () => {
      timer = window.setTimeout(() => {
        void queryClient.invalidateQueries({ queryKey: queueQueryKey });
        delay = Math.min(delay * 2, 30000);
        if (!cancelled) tick();
      }, delay);
    };
    tick();

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [allowed, connected, queryClient]);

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
