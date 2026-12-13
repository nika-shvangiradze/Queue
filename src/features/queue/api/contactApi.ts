import { supabase } from '../../../shared/lib/supabase';

export type QueueContactFlag = {
  id: string;
  hasPhone: boolean;
  isSelf: boolean;
};

export type QueueContact = {
  entryId: string;
  hasPhone: boolean;
  phoneE164: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export async function fetchQueueContactFlags(): Promise<QueueContactFlag[]> {
  const { data, error } = await supabase.rpc('get_active_queue_contact_flags');
  if (error) throw error;
  if (!isRecord(data) || !Array.isArray(data.flags)) throw new Error('SNAPSHOT_INVALID');
  return data.flags.flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== 'string') return [];
    return [{ id: item.id, hasPhone: item.hasPhone === true, isSelf: item.isSelf === true }];
  });
}

export async function fetchQueueContact(entryId: string): Promise<QueueContact> {
  const { data, error } = await supabase.rpc('get_queue_contact', { p_entry_id: entryId });
  if (error) throw error;
  if (!isRecord(data) || typeof data.entryId !== 'string') throw new Error('SNAPSHOT_INVALID');
  return {
    entryId: data.entryId,
    hasPhone: data.hasPhone === true,
    phoneE164: typeof data.phoneE164 === 'string' ? data.phoneE164 : null,
  };
}
