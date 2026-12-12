import { adminSupabase } from '../../../shared/lib/supabase';
import { parseAdminDashboard, type AdminDashboard } from '../../queue/model/types';

export async function signInAdmin(email: string, password: string): Promise<void> {
  const { error } = await adminSupabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
}

export async function signOutAdmin(): Promise<void> {
  const { error } = await adminSupabase.auth.signOut();
  if (error) throw error;
}

export async function fetchAdminDashboard(): Promise<AdminDashboard> {
  const { data: sessionData } = await adminSupabase.auth.getSession();
  if (!sessionData.session) {
    throw new Error('FORBIDDEN');
  }
  const { data, error } = await adminSupabase.rpc('admin_dashboard');
  if (error) throw error;
  return parseAdminDashboard(data);
}

export async function adminRemoveWaiting(entryId: string): Promise<AdminDashboard> {
  const { data, error } = await adminSupabase.rpc('admin_remove_waiting', {
    p_entry_id: entryId,
  });
  if (error) throw error;
  return parseAdminDashboard(data);
}

export async function adminTerminateCharging(entryId: string): Promise<AdminDashboard> {
  const { data, error } = await adminSupabase.rpc('admin_terminate_charging', {
    p_entry_id: entryId,
  });
  if (error) throw error;
  return parseAdminDashboard(data);
}

export async function adminPurgeHistory(): Promise<AdminDashboard> {
  const { data, error } = await adminSupabase.rpc('admin_purge_history');
  if (error) throw error;
  return parseAdminDashboard(data);
}
