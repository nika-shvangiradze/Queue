import { supabase } from '../../../shared/lib/supabase';
import { isApprovalStatus, type AccountAccess } from '../access';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function parseAccess(value: unknown): AccountAccess {
  if (!isRecord(value) || !isApprovalStatus(value.approvalStatus)) {
    throw new Error('SNAPSHOT_INVALID');
  }
  return {
    approvalStatus: value.approvalStatus,
    isAdmin: value.isAdmin === true,
    profileComplete: value.profileComplete === true,
    firstName: typeof value.firstName === 'string' ? value.firstName : '',
    lastName: typeof value.lastName === 'string' ? value.lastName : '',
    vehiclePlate: typeof value.vehiclePlate === 'string' ? value.vehiclePlate : '',
    pendingApprovals: typeof value.pendingApprovals === 'number' ? value.pendingApprovals : null,
  };
}

let accessInflight: Promise<AccountAccess> | null = null;

export async function fetchMyAccess(): Promise<AccountAccess> {
  if (accessInflight) return accessInflight;
  accessInflight = (async () => {
    const { data, error } = await supabase.rpc('get_my_access');
    if (error) throw error;
    return parseAccess(data);
  })().finally(() => {
    accessInflight = null;
  });
  return accessInflight;
}
