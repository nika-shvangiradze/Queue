import { supabase } from '../../../shared/lib/supabase';
import { parseAdminDashboard, type AdminDashboard } from '../../queue/model/types';

export type AdminUser = {
  userId: string;
  firstName: string;
  lastName: string;
  email: string;
  vehiclePlate: string;
  phoneE164: string | null;
  createdAt: string;
  approvalStatus: string;
  isAdmin: boolean;
  isSelf: boolean;
  completedSessions: number;
  totalDurationSeconds: number;
};

export type AdminHistoryItem = {
  id: string;
  chargingStartedAt: string;
  chargingEndedAt: string;
  plannedDepartureAt: string | null;
  durationSeconds: number;
  endedReason: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export async function adminDeleteUser(userId: string, reason: string): Promise<void> {
  const { error } = await supabase.rpc('admin_delete_user', {
    p_user_id: userId,
    p_reason: reason,
  });
  if (error) throw error;
}

export async function adminUpdatePlannedDeparture(
  entryId: string,
  expectedDeparture: string,
  plannedDeparture: string,
  reason: string,
): Promise<void> {
  const { error } = await supabase.rpc('admin_update_planned_departure', {
    p_entry_id: entryId,
    p_expected_departure: expectedDeparture,
    p_planned_departure: plannedDeparture,
    p_reason: reason,
  });
  if (error) throw error;
}

export async function adminUpdateEstimatedDuration(entryId: string, minutes: number, reason: string): Promise<void> {
  const { error } = await supabase.rpc('admin_update_estimated_duration', {
    p_entry_id: entryId,
    p_estimated_duration_minutes: minutes,
    p_reason: reason,
  });
  if (error) throw error;
}

export async function fetchAdminDashboard(): Promise<AdminDashboard> {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) {
    throw new Error('FORBIDDEN');
  }
  const { data, error } = await supabase.rpc('admin_dashboard');
  if (error) throw error;
  return parseAdminDashboard(data);
}

export async function fetchAdminUsers(search: string, status: string): Promise<AdminUser[]> {
  const { data, error } = await supabase.rpc('admin_list_users', {
    p_search: search,
    p_status: status,
  });
  if (error) throw error;
  if (!isRecord(data) || !Array.isArray(data.users)) throw new Error('SNAPSHOT_INVALID');
  return data.users.map((item) => {
    if (!isRecord(item)) throw new Error('SNAPSHOT_INVALID');
    return {
      userId: asString(item.userId),
      firstName: asString(item.firstName),
      lastName: asString(item.lastName),
      email: asString(item.email),
      vehiclePlate: asString(item.vehiclePlate),
      phoneE164: typeof item.phoneE164 === 'string' ? item.phoneE164 : null,
      createdAt: asString(item.createdAt),
      approvalStatus: asString(item.approvalStatus),
      isAdmin: item.isAdmin === true,
      isSelf: item.isSelf === true,
      completedSessions: asNumber(item.completedSessions),
      totalDurationSeconds: asNumber(item.totalDurationSeconds),
    };
  });
}

export async function fetchAdminUserHistory(userId: string): Promise<AdminHistoryItem[]> {
  const { data, error } = await supabase.rpc('admin_user_history', { p_user_id: userId });
  if (error) throw error;
  if (!isRecord(data) || !Array.isArray(data.items)) throw new Error('SNAPSHOT_INVALID');
  return data.items.map((item) => {
    if (!isRecord(item)) throw new Error('SNAPSHOT_INVALID');
    return {
      id: asString(item.id),
      chargingStartedAt: asString(item.chargingStartedAt),
      chargingEndedAt: asString(item.chargingEndedAt),
      plannedDepartureAt: typeof item.plannedDepartureAt === 'string' ? item.plannedDepartureAt : null,
      durationSeconds: asNumber(item.durationSeconds),
      endedReason: typeof item.endedReason === 'string' ? item.endedReason : null,
    };
  });
}

export async function adminSetAccountStatus(
  userId: string,
  status: string,
  reason: string,
): Promise<void> {
  const { error } = await supabase.rpc('admin_set_account_status', {
    p_user_id: userId,
    p_status: status,
    p_reason: reason,
  });
  if (error) throw error;
}

export async function adminRemoveWaiting(entryId: string, reason: string): Promise<AdminDashboard> {
  const { data, error } = await supabase.rpc('admin_remove_waiting', {
    p_entry_id: entryId,
    p_reason: reason,
  });
  if (error) throw error;
  return parseAdminDashboard(data);
}

export async function adminTerminateCharging(entryId: string, reason: string): Promise<AdminDashboard> {
  const { data, error } = await supabase.rpc('admin_terminate_charging', {
    p_entry_id: entryId,
    p_reason: reason,
  });
  if (error) throw error;
  return parseAdminDashboard(data);
}

export async function adminReorderWaiting(
  entryId: string,
  newPosition: number,
  expectedPosition: number,
  expectedRevision: number,
  reason: string,
): Promise<AdminDashboard> {
  const { data, error } = await supabase.rpc('admin_reorder_waiting', {
    p_entry_id: entryId,
    p_new_position: newPosition,
    p_expected_position: expectedPosition,
    p_expected_revision: expectedRevision,
    p_reason: reason,
  });
  if (error) throw error;
  return parseAdminDashboard(data);
}

export async function adminPurgeHistory(): Promise<AdminDashboard> {
  const { data, error } = await supabase.rpc('admin_purge_history');
  if (error) throw error;
  return parseAdminDashboard(data);
}
