import { supabase } from '../../../shared/lib/supabase';
import { parseQueueSnapshot, type QueueSnapshot } from '../model/types';

export type OwnSession = {
  id: string;
  status: 'waiting' | 'charging';
  firstName: string;
  lastName: string;
  chargingStartedAt: string | null;
  plannedDepartureAt: string | null;
  canStart: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function parseOwnSession(value: unknown): OwnSession | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) throw new Error('SNAPSHOT_INVALID');
  const id = typeof value.id === 'string' ? value.id : null;
  const status = value.status === 'waiting' || value.status === 'charging' ? value.status : null;
  const firstName = typeof value.firstName === 'string' ? value.firstName : null;
  const lastName = typeof value.lastName === 'string' ? value.lastName : null;
  if (!id || !status || !firstName || !lastName) throw new Error('SNAPSHOT_INVALID');
  return {
    id,
    status,
    firstName,
    lastName,
    chargingStartedAt: typeof value.chargingStartedAt === 'string' ? value.chargingStartedAt : null,
    plannedDepartureAt: typeof value.plannedDepartureAt === 'string' ? value.plannedDepartureAt : null,
    canStart: value.canStart === true,
  };
}

export async function fetchQueueSnapshot(): Promise<QueueSnapshot> {
  const { data, error } = await supabase.rpc('get_queue_snapshot');
  if (error) throw error;
  return parseQueueSnapshot(data);
}

export async function fetchOwnSession(): Promise<OwnSession | null> {
  const { data, error } = await supabase.rpc('get_my_active_session');
  if (error) throw error;
  return parseOwnSession(data);
}

export async function joinQueue(requestId: string, estimatedDurationMinutes: number): Promise<QueueSnapshot> {
  const { data, error } = await supabase.rpc('join_queue_with_estimated_duration', {
    p_request_id: requestId,
    p_estimated_duration_minutes: estimatedDurationMinutes,
  });
  if (error) throw error;
  return parseQueueSnapshot(data);
}

export async function updateEstimatedDuration(
  estimatedDurationMinutes: number,
  requestId: string,
): Promise<QueueSnapshot> {
  const { data, error } = await supabase.rpc('update_estimated_duration', {
    p_estimated_duration_minutes: estimatedDurationMinutes,
    p_request_id: requestId,
  });
  if (error) throw error;
  return parseQueueSnapshot(data);
}

export type ForecastContext = {
  serverNow: string;
  reservations: Array<{
    id: string;
    startAt: string;
    endAt: string;
    holdStart: string;
    holdEnd: string;
    status: string;
    ownerEntryId: string | null;
  }>;
};

export async function fetchQueueForecastContext(): Promise<ForecastContext> {
  const { data, error } = await supabase.rpc('get_queue_forecast_context');
  if (error) throw error;
  if (!data || typeof data !== 'object') throw new Error('SNAPSHOT_INVALID');
  const record = data as { serverNow?: unknown; reservations?: unknown };
  const reservations = Array.isArray(record.reservations)
    ? record.reservations.flatMap((item) => {
        if (!item || typeof item !== 'object') return [];
        const row = item as Record<string, unknown>;
        if (
          typeof row.id !== 'string' ||
          typeof row.startAt !== 'string' ||
          typeof row.endAt !== 'string' ||
          typeof row.holdStart !== 'string' ||
          typeof row.holdEnd !== 'string' ||
          typeof row.status !== 'string'
        ) {
          return [];
        }
        return [
          {
            id: row.id,
            startAt: row.startAt,
            endAt: row.endAt,
            holdStart: row.holdStart,
            holdEnd: row.holdEnd,
            status: row.status,
            ownerEntryId: typeof row.ownerEntryId === 'string' ? row.ownerEntryId : null,
          },
        ];
      })
    : [];
  return {
    serverNow: typeof record.serverNow === 'string' ? record.serverNow : new Date().toISOString(),
    reservations,
  };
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

export async function startOwnCharging(plannedDepartureIso: string, requestId: string): Promise<void> {
  const { error } = await supabase.rpc('start_charging', {
    p_planned_departure: plannedDepartureIso,
    p_request_id: requestId,
  });
  if (error) throw error;
}

export async function finishOwnCharging(requestId: string): Promise<void> {
  const { error } = await supabase.rpc('finish_charging', {
    p_request_id: requestId,
  });
  if (error) throw error;
}

export async function leaveOwnQueue(requestId: string): Promise<void> {
  const { error } = await supabase.rpc('leave_queue', {
    p_request_id: requestId,
  });
  if (error) throw error;
}
