import { supabase } from '../../../shared/lib/supabase';
import { parseQueueSnapshot, type QueueSnapshot } from '../model/types';
export async function fetchQueueSnapshot(): Promise<QueueSnapshot> {
  const { data, error } = await supabase.rpc('get_queue_snapshot');
  if (error) throw error;
  return parseQueueSnapshot(data);
}

export async function joinQueue(requestId: string): Promise<QueueSnapshot> {
  const { data, error } = await supabase.rpc('join_queue', {
    p_request_id: requestId,
  });
  if (error) throw error;
  return parseQueueSnapshot(data);
}

export async function startCharging(
  plannedDepartureIso: string,
  requestId: string,
): Promise<QueueSnapshot> {
  const { data, error } = await supabase.rpc('start_charging', {
    p_planned_departure: plannedDepartureIso,
    p_request_id: requestId,
  });
  if (error) throw error;
  return parseQueueSnapshot(data);
}

export async function finishCharging(requestId: string): Promise<QueueSnapshot> {
  const { data, error } = await supabase.rpc('finish_charging', {
    p_request_id: requestId,
  });
  if (error) throw error;
  return parseQueueSnapshot(data);
}

export async function leaveQueue(requestId: string): Promise<QueueSnapshot> {
  const { data, error } = await supabase.rpc('leave_queue', {
    p_request_id: requestId,
  });
  if (error) throw error;
  return parseQueueSnapshot(data);
}
