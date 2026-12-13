import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { supabase } from '../../../shared/lib/supabase';
import { createCoalescer } from '../../../shared/lib/coalesce';
import { scheduleSkippedRefresh, shouldSkipRealtime } from '../../../shared/lib/localSync';
import { useAuth } from '../../auth/useAuth';

export const reservationQueryKey = ['reservations'] as const;

let reservationRefreshTimer: number | null = null;

function invalidateReservations(queryClient: QueryClient) {
  if (reservationRefreshTimer !== null) window.clearTimeout(reservationRefreshTimer);
  reservationRefreshTimer = window.setTimeout(() => {
    reservationRefreshTimer = null;
    void queryClient.invalidateQueries({ queryKey: reservationQueryKey });
  }, 180);
}

type ReservationListener = () => void;

let reservationChannel: ReturnType<typeof supabase.channel> | null = null;
let reservationRefs = 0;
let reservationScope = '';
let releaseTimer: number | null = null;
const reservationListeners = new Set<ReservationListener>();

function emitReservationChange() {
  for (const listener of reservationListeners) listener();
}

function openReservationChannel(scope: string) {
  if (reservationChannel && reservationScope === scope) return;
  if (reservationChannel) {
    void supabase.removeChannel(reservationChannel);
    reservationChannel = null;
  }
  reservationScope = scope;
  reservationChannel = supabase
    .channel(`reservation-public-changes-${scope}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'reservation_public' }, () => {
      emitReservationChange();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'queue_public' }, () => {
      emitReservationChange();
    })
    .subscribe();
}

function retainReservationChannel(scope: string, listener: ReservationListener) {
  if (releaseTimer !== null) {
    window.clearTimeout(releaseTimer);
    releaseTimer = null;
  }
  reservationListeners.add(listener);
  reservationRefs += 1;
  openReservationChannel(scope);
  return () => {
    reservationListeners.delete(listener);
    reservationRefs = Math.max(0, reservationRefs - 1);
    if (reservationRefs > 0) return;
    releaseTimer = window.setTimeout(() => {
      releaseTimer = null;
      if (reservationRefs > 0 || !reservationChannel) return;
      void supabase.removeChannel(reservationChannel);
      reservationChannel = null;
      reservationScope = '';
    }, 250);
  };
}

export function useReservationSync() {
  const queryClient = useQueryClient();
  const { access, session } = useAuth();
  const allowed = access?.isAdmin === true || access?.approvalStatus === 'approved';
  const accessKey = `${session?.user.id ?? 'none'}:${access?.approvalStatus ?? 'none'}`;

  useEffect(() => {
    if (!allowed) {
      queryClient.removeQueries({ queryKey: reservationQueryKey });
      return;
    }

    const refresh = createCoalescer(() => {
      if (shouldSkipRealtime('reservations')) {
        scheduleSkippedRefresh(() => {
          invalidateReservations(queryClient);
        });
        return;
      }
      invalidateReservations(queryClient);
    });

    const release = retainReservationChannel(accessKey, () => {
      refresh.schedule();
    });

    return () => {
      refresh.cancel();
      release();
    };
  }, [accessKey, allowed, queryClient]);
}
