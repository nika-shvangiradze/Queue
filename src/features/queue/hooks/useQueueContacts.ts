import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { fetchQueueContactFlags } from '../api/contactApi';

export function useQueueContacts(enabled: boolean, membershipKey = '') {
  const queryClient = useQueryClient();
  const previousMembership = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled) {
      previousMembership.current = null;
      return;
    }
    if (!membershipKey) return;
    if (previousMembership.current === null) {
      previousMembership.current = membershipKey;
      return;
    }
    if (previousMembership.current !== membershipKey) {
      previousMembership.current = membershipKey;
      const updatedAt = queryClient.getQueryState(['queue-contact-flags'])?.dataUpdatedAt ?? 0;
      if (Date.now() - updatedAt < 1000) return;
      void queryClient.invalidateQueries({ queryKey: ['queue-contact-flags'] });
    }
  }, [enabled, membershipKey, queryClient]);

  return useQuery({
    queryKey: ['queue-contact-flags'],
    queryFn: fetchQueueContactFlags,
    enabled,
    staleTime: 60_000,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
  });
}

export function contactFlagMap(
  flags: Array<{ id: string; hasPhone: boolean; isSelf: boolean }> | undefined,
): Map<string, { hasPhone: boolean; isSelf: boolean }> {
  return new Map((flags ?? []).map((flag) => [flag.id, { hasPhone: flag.hasPhone, isSelf: flag.isSelf }]));
}
