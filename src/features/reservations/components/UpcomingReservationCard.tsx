import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { formatCalendarDate, formatReservationSpan, formatTime, tbilisiDateKey } from '../../queue/lib/time';
import { fetchNextReservation } from '../api/reservationApi';
import { reservationQueryKey, useReservationSync } from '../hooks/useReservationSync';
import { formatCountdown } from '../lib/time';
import { useNow } from '../../queue/hooks/useNow';
import { CallButton } from '../../queue/components/CallButton';

function dayLabel(startAt: string, nowIso: string): string {
  const startKey = tbilisiDateKey(startAt);
  const today = tbilisiDateKey(nowIso);
  if (startKey === today) return 'დღეს';
  const tomorrow = new Date(new Date(today + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10);
  if (startKey === tomorrow) return 'ხვალ';
  return formatCalendarDate(startAt);
}

export function UpcomingReservationCard({
  contacts,
}: {
  contacts: Map<string, { hasPhone: boolean; isSelf: boolean }>;
}) {
  useReservationSync();
  const queryClient = useQueryClient();
  const nowMs = useNow(15000);
  const query = useQuery({
    queryKey: [...reservationQueryKey, 'next'],
    queryFn: fetchNextReservation,
    staleTime: 15_000,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  });

  const boundaryAt = query.data?.current?.endAt ?? query.data?.next?.startAt ?? null;
  const boundaryStart = query.data?.current?.startAt ?? null;

  useEffect(() => {
    const targets = [boundaryAt, boundaryStart]
      .filter((value): value is string => Boolean(value))
      .map((value) => new Date(value).getTime())
      .filter((value) => value > Date.now());
    if (targets.length === 0) return;
    const delay = Math.min(Math.max(500, Math.min(...targets) - Date.now() + 400), 2_147_000_000);
    const timer = window.setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: reservationQueryKey });
      void queryClient.invalidateQueries({ queryKey: ['queue-snapshot'] });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [boundaryAt, boundaryStart, queryClient]);

  const data = query.data;
  const focus = data?.current ?? data?.next ?? null;
  if (query.isLoading) return <p className="loading-state">ჯავშნები იტვირთება...</p>;
  if (!focus) return null;

  const hours = data?.availableSeconds != null ? Math.max(0, data.availableSeconds / 3600) : null;
  const limited = !data?.windowActive && hours != null;

  return (
    <section className="upcoming-reservation" aria-labelledby="upcoming-reservation-heading">
      <h3 id="upcoming-reservation-heading">მომდევნო ჯავშანი</h3>
      <p>
        {dayLabel(focus.startAt, data?.serverNow ?? new Date().toISOString())}, {formatReservationSpan(focus.startAt, focus.endAt)}
      </p>
      <p>მფლობელი: {focus.displayName}</p>
      <p>დაწყებამდე დარჩა: {formatCountdown(focus.startAt, nowMs)}</p>
      {data?.windowActive ? (
        <p className="banner" role="status">
          დამტენი დაჯავშნილია {formatTime(focus.endAt)} საათამდე.
        </p>
      ) : null}
      {limited ? (
        <>
          <p>დატენვისთვის ხელმისაწვდომია {hours < 1 ? `${Math.round(hours * 60)} წუთი` : `${Math.round(hours * 10) / 10} საათი`}</p>
          <p className="privacy-note">დატენვის დრო შეზღუდულია მომდევნო ჯავშნის გამო.</p>
        </>
      ) : null}
      {data?.overdueBlocking ? (
        <div className="banner" role="status">
          <span>დაჯავშნილი დრო დაიწყო, თუმცა დამტენი ჯერ არ გათავისუფლებულა.</span>
          {data.activeEntryId ? (
            <CallButton
              entryId={data.activeEntryId}
              driverName="მიმდინარე მძღოლი"
              hasPhone={contacts.get(data.activeEntryId)?.hasPhone === true}
              hidden={contacts.get(data.activeEntryId)?.isSelf === true}
            />
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
