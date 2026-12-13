import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../../shared/ui/Button';
import { formatCalendarDate, formatReservationSpan, formatTime } from '../../queue/lib/time';
import { messageFromError } from '../../queue/lib/errors';
import { useNow } from '../../queue/hooks/useNow';
import { cancelReservation, claimReservation, fetchMyReservation } from '../api/reservationApi';
import { reservationQueryKey, useReservationSync } from '../hooks/useReservationSync';
import { markLocalSync } from '../../../shared/lib/localSync';
import { formatCountdown, formatDurationHours } from '../lib/time';
import { reservationStatusLabels } from '../rules';

export function MyReservationCard() {
  useReservationSync();
  const queryClient = useQueryClient();
  const nowMs = useNow();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const mine = useQuery({
    queryKey: [...reservationQueryKey, 'mine'],
    queryFn: fetchMyReservation,
    staleTime: 15_000,
    refetchOnMount: 'always',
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

  const reservation = mine.data?.reservation ?? null;

  return (
    <section className="profile-card reservation-card" aria-labelledby="my-reservation-heading">
      <h3 id="my-reservation-heading">ჩემი ჯავშანი</h3>
      {mine.isLoading ? <p className="loading-state">იტვირთება...</p> : null}
      {mine.error ? (
        <p className="form-error" role="alert">
          {messageFromError(mine.error)}
        </p>
      ) : null}
      {reservation ? (
        <>
          <p>
            {formatCalendarDate(reservation.startAt)}, {formatReservationSpan(reservation.startAt, reservation.endAt)}
          </p>
          <p>დატენვის ხანგრძლივობა: {formatDurationHours(reservation.durationMinutes)}</p>
          <p>სტატუსი: {reservationStatusLabels[reservation.status] ?? reservation.status}</p>
          <p>დაწყებამდე დარჩა: {formatCountdown(reservation.startAt, nowMs)}</p>
          {reservation.status === 'blocked' ? (
            <p className="banner" role="status">
              დაჯავშნილი დრო დაიწყო, თუმცა დამტენი ჯერ არ გათავისუფლებულა.
            </p>
          ) : null}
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
        </>
      ) : (
        <p className="empty-state">აქტიური ჯავშანი არ გაქვთ.</p>
      )}
      {mine.data?.cooldownUntil ? (
        <p>
          მომდევნო ჯავშნის თარიღი: {formatCalendarDate(mine.data.cooldownUntil)}, {formatTime(mine.data.cooldownUntil)}
          . დარჩენილი შეზღუდვა: {formatCountdown(mine.data.cooldownUntil, nowMs)}.
        </p>
      ) : reservation ? (
        <p className="privacy-note">ახალი ჯავშანი შესაძლებელია მიმდინარე ჯავშნის დასრულების ან უფასო გაუქმების შემდეგ.</p>
      ) : (
        <p className="privacy-note">ახალი ჯავშანი ახლა ხელმისაწვდომია, თუ კალენდარში თავისუფალი დროა.</p>
      )}
      {actionError || cancel.error || claim.error ? (
        <p className="form-error" role="alert">
          {actionError ?? messageFromError(cancel.error ?? claim.error)}
        </p>
      ) : null}
      {confirmOpen && reservation ? (
        <div className="dialog-backdrop">
          <div className="dialog reservation-cancel-dialog" role="dialog" aria-modal="true" aria-labelledby="cancel-reservation-title">
            <h2 id="cancel-reservation-title">ჯავშნის გაუქმება</h2>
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
