import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../../shared/ui/Button';
import { formatReservationSpan, formatTime, tbilisiDateKey } from '../../queue/lib/time';
import { messageFromError } from '../../queue/lib/errors';
import { useNow } from '../../queue/hooks/useNow';
import { cancelReservation, claimReservation, fetchReservationEligibility } from '../api/reservationApi';
import { reservationQueryKey, useReservationSync } from '../hooks/useReservationSync';
import { markLocalSync } from '../../../shared/lib/localSync';
import { deriveAllowanceState, hasImmediateBookableSlots } from '../lib/allowance';
import { formatCountdown, formatDurationHours } from '../lib/time';
import { reservationStatusLabels } from '../rules';
import type { CycleDay } from '../api/reservationApi';

type AllowanceCardProps = {
  bookingOpen?: boolean;
  earliestEligibleAt?: string;
  cycleDays?: CycleDay[];
};

const shortMonths = ['იან', 'თებ', 'მარ', 'აპრ', 'მაი', 'ივნ', 'ივლ', 'აგვ', 'სექ', 'ოქტ', 'ნოე', 'დეკ'];

function formatShortDay(value: string): string {
  const key = tbilisiDateKey(value);
  const day = Number(key.slice(8, 10));
  const month = Number(key.slice(5, 7));
  return `${day} ${shortMonths[month - 1] ?? ''}.`;
}

function formatCompactSpan(startAt: string, endAt: string): string {
  const span = formatReservationSpan(startAt, endAt).replace(' – ', '–');
  return span;
}

export function AllowanceCard({ bookingOpen = true, earliestEligibleAt = '', cycleDays = [] }: AllowanceCardProps) {
  useReservationSync();
  const queryClient = useQueryClient();
  const nowMs = useNow(15000);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const eligibility = useQuery({
    queryKey: [...reservationQueryKey, 'eligibility'],
    queryFn: fetchReservationEligibility,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });

  const refresh = async () => {
    markLocalSync('reservations');
    markLocalSync('queue');
    await queryClient.invalidateQueries({ queryKey: reservationQueryKey });
    await queryClient.invalidateQueries({ queryKey: ['queue-snapshot'] });
  };

  const cancel = useMutation({
    mutationFn: (id: string) => cancelReservation(id),
    onSuccess: async () => {
      setConfirmOpen(false);
      await refresh();
    },
  });

  const claim = useMutation({
    mutationFn: (id: string) => claimReservation(id),
    onSuccess: refresh,
  });

  const snapshot = eligibility.data;
  const allowance = snapshot ? deriveAllowanceState(snapshot) : null;
  const cooldownAt = allowance?.nextEligibleAt ?? null;

  const allowanceServerNow = snapshot?.serverNow;
  useEffect(() => {
    if (!cooldownAt || !allowanceServerNow) return;
    const delay = Math.max(1000, new Date(cooldownAt).getTime() - new Date(allowanceServerNow).getTime() + 500);
    const timer = window.setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: reservationQueryKey });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [allowanceServerNow, cooldownAt, queryClient]);

  const immediateSlots =
    snapshot && earliestEligibleAt && cycleDays.length > 0
      ? hasImmediateBookableSlots(cycleDays, earliestEligibleAt, bookingOpen)
      : true;

  const reservation = allowance?.reservation ?? null;
  const heading = allowance?.kind === 'active' ? 'ჩემი ჯავშანი' : 'დაჯავშნის უფლება';
  const counter = (allowance?.counterLabel ?? '—').replace(' / ', '/');

  return (
    <section className={`allowance-card is-${allowance?.kind ?? 'loading'}`} aria-labelledby="allowance-heading">
      <div className="allowance-head">
        <h2 id="allowance-heading">{heading}</h2>
        <strong className="allowance-counter" aria-live="polite">
          {counter}
        </strong>
      </div>

      {eligibility.isLoading ? <p className="allowance-muted">იტვირთება...</p> : null}
      {eligibility.error ? (
        <p className="form-error" role="alert">
          {messageFromError(eligibility.error)}
        </p>
      ) : null}

      {allowance?.kind === 'available' ? (
        <>
          <p className="allowance-status">გამოუყენებელია · მაქს. 9 სთ</p>
          {!immediateSlots ? (
            <p className="allowance-note" role="status">
              უფლება გამოუყენებელია, თუმცა ახლა დაჯავშნისთვის შესაბამისი თავისუფალი დრო არ არის.
            </p>
          ) : null}
        </>
      ) : null}

      {allowance?.kind === 'consumed' && cooldownAt ? (
        <>
          <p className="allowance-status">გამოყენებულია</p>
          <p className="allowance-copy">შემდეგი ჯავშანი: {formatShortDay(cooldownAt)}</p>
        </>
      ) : null}

      {allowance?.kind === 'active' && reservation ? (
        <>
          <p className="allowance-status">
            {formatShortDay(reservation.startAt)} · {formatCompactSpan(reservation.startAt, reservation.endAt)}
          </p>
          {detailsOpen ? (
            <div className="allowance-details">
              <p>დატენვის ხანგრძლივობა: {formatDurationHours(reservation.durationMinutes)}</p>
              <p>სტატუსი: {reservationStatusLabels[reservation.status] ?? reservation.status}</p>
              <p>დაწყებამდე დარჩა: {formatCountdown(reservation.startAt, nowMs)}</p>
              <p>
                დაწყება: {formatTime(reservation.startAt)} · დასრულება: {formatTime(reservation.endAt)}
              </p>
              {reservation.status === 'blocked' ? (
                <p className="allowance-note" role="status">
                  დაჯავშნილი დრო დაიწყო, თუმცა დამტენი ჯერ არ გათავისუფლებულა.
                </p>
              ) : null}
            </div>
          ) : null}
          <div className="allowance-actions">
            <Button type="button" variant="secondary" onClick={() => setDetailsOpen((value) => !value)}>
              {detailsOpen ? 'დეტალების დამალვა' : 'ჯავშნის დეტალები'}
            </Button>
            {reservation.canClaim ? (
              <Button disabled={claim.isPending} onClick={() => claim.mutate(reservation.id)}>
                დატენვის დაწყება
              </Button>
            ) : null}
            {reservation.status === 'confirmed' || reservation.status === 'blocked' ? (
              <Button variant="danger" onClick={() => setConfirmOpen(true)}>
                ჯავშნის გაუქმება
              </Button>
            ) : null}
          </div>
        </>
      ) : null}

      {actionError || cancel.error || claim.error ? (
        <p className="form-error" role="alert">
          {actionError ?? messageFromError(cancel.error ?? claim.error)}
        </p>
      ) : null}

      {confirmOpen && reservation ? (
        <div className="dialog-backdrop">
          <div className="dialog reservation-cancel-dialog" role="dialog" aria-modal="true" aria-labelledby="allowance-cancel-title">
            <h2 id="allowance-cancel-title">ჯავშნის გაუქმება</h2>
            <p>
              {reservation.freeCancellation
                ? 'ჯავშნის გაუქმების შემთხვევაში დაჯავშნის უფლება შეგინარჩუნდებათ.'
                : 'ჯავშნის გაუქმების შემთხვევაში მომდევნო 14 დღის განმავლობაში ახალი ჯავშნის გაკეთებას ვერ შეძლებთ.'}
            </p>
            <div className="dialog-actions">
              <Button variant="secondary" onClick={() => setConfirmOpen(false)}>
                დაბრუნება
              </Button>
              <Button
                variant="danger"
                disabled={cancel.isPending}
                onClick={() => {
                  setActionError(null);
                  cancel.mutate(reservation.id);
                }}
              >
                გაუქმების დადასტურება
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
