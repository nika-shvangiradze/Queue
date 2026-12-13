import { useQuery } from '@tanstack/react-query';
import { fetchQueueContactFlags } from '../api/contactApi';

export function useQueueContacts(enabled: boolean) {
  return useQuery({
    queryKey: ['queue-contact-flags'],
    queryFn: fetchQueueContactFlags,
    enabled,
    refetchOnWindowFocus: true,
    refetchInterval: 8000,
  });
}

export function contactFlagMap(
  flags: Array<{ id: string; hasPhone: boolean; isSelf: boolean }> | undefined,
): Map<string, { hasPhone: boolean; isSelf: boolean }> {
  return new Map((flags ?? []).map((flag) => [flag.id, { hasPhone: flag.hasPhone, isSelf: flag.isSelf }]));
}
