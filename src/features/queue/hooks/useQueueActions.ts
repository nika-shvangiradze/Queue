import { useMutation, useQueryClient } from '@tanstack/react-query';
import { finishCharging, joinQueue, leaveQueue, startCharging } from '../api/queueApi';
import { messageFromError } from '../lib/errors';
import { queueQueryKey } from './useQueueSnapshot';
import type { QueueSnapshot } from '../model/types';

export function useQueueActions(onSnapshot: (snapshot: QueueSnapshot) => void) {
  const queryClient = useQueryClient();

  const settle = async (snapshot: QueueSnapshot) => {
    onSnapshot(snapshot);
    await queryClient.invalidateQueries({ queryKey: queueQueryKey });
  };

  const join = useMutation({
    mutationFn: () => joinQueue(crypto.randomUUID()),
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

  const pending = join.isPending || start.isPending || finish.isPending || leave.isPending;
  const error = join.error ?? start.error ?? finish.error ?? leave.error;

  return {
    join,
    start,
    finish,
    leave,
    pending,
    errorMessage: error ? messageFromError(error) : null,
  };
}
