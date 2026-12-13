import { useMutation, useQueryClient } from '@tanstack/react-query';
import { finishCharging, joinQueue, leaveQueue, startCharging, updateEstimatedDuration } from '../api/queueApi';
import { messageFromError } from '../lib/errors';
import { markLocalSync } from '../../../shared/lib/localSync';
import type { QueueSnapshot } from '../model/types';

export function useQueueActions(onSnapshot: (snapshot: QueueSnapshot) => void) {
  const queryClient = useQueryClient();

  const settle = async (snapshot: QueueSnapshot) => {
    onSnapshot(snapshot);
    markLocalSync('queue');
    markLocalSync('contacts');
    markLocalSync('reservations');
    await queryClient.invalidateQueries({ queryKey: ['queue-contact-flags'] });
    await queryClient.invalidateQueries({ queryKey: ['reservations'] });
  };

  const join = useMutation({
    mutationFn: (estimatedDurationMinutes: number) => joinQueue(crypto.randomUUID(), estimatedDurationMinutes),
    onSuccess: settle,
  });

  const updateDuration = useMutation({
    mutationFn: (estimatedDurationMinutes: number) =>
      updateEstimatedDuration(estimatedDurationMinutes, crypto.randomUUID()),
    onSuccess: settle,
  });

  const start = useMutation({
    mutationFn: (plannedDepartureIso: string) => startCharging(plannedDepartureIso, crypto.randomUUID()),
    onSuccess: settle,
  });

  const finish = useMutation({
    mutationFn: () => finishCharging(crypto.randomUUID()),
    onSuccess: settle,
  });

  const leave = useMutation({
    mutationFn: () => leaveQueue(crypto.randomUUID()),
    onSuccess: settle,
  });

  const pending = join.isPending || start.isPending || finish.isPending || leave.isPending || updateDuration.isPending;
  const error = join.error ?? start.error ?? finish.error ?? leave.error ?? updateDuration.error;

  return {
    join,
    start,
    finish,
    leave,
    updateDuration,
    pending,
    errorMessage: error ? messageFromError(error) : null,
  };
}
