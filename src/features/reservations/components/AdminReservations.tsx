import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../../shared/ui/Button';
import { TextField } from '../../../shared/ui/TextField';
import { formatCalendarDate, formatReservationSpan, formatTime } from '../../queue/lib/time';
import { messageFromError } from '../../queue/lib/errors';
import { adminCancelReservation, fetchAdminReservations } from '../api/reservationApi';
import { reservationQueryKey } from '../hooks/useReservationSync';
import { markLocalSync } from '../../../shared/lib/localSync';
import { reservationStatusLabels, type ReservationStatus } from '../rules';

export function AdminReservations() {
  const queryClient = useQueryClient();
  const [day, setDay] = useState('');
  const [search, setSearch] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [status, setStatus] = useState('');
  const [reason, setReason] = useState('');
  const [target, setTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearchQuery(search), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const list = useQuery({
    queryKey: [...reservationQueryKey, 'admin', day, searchQuery, status],
    queryFn: () => fetchAdminReservations(day, searchQuery, status),
  });

  const cancel = useMutation({
    mutationFn: ({ id, why }: { id: string; why: string }) => adminCancelReservation(id, why),
    onSuccess: async () => {
      setTarget(null);
      setReason('');
      markLocalSync('reservations');
      await queryClient.invalidateQueries({ queryKey: reservationQueryKey });
    },
  });

  return (
    <section className="admin-panel" aria-labelledby="admin-reservations-heading">
      <h3 id="admin-reservations-heading">ჯავშნების მართვა</h3>
      <TextField id="admin-reservation-search" label="მომხმარებელი" value={search} onChange={(event) => setSearch(event.target.value)} />
      <label className="field" htmlFor="admin-reservation-day">
        <span>თარიღი</span>
        <input id="admin-reservation-day" type="date" value={day} onChange={(event) => setDay(event.target.value)} />
      </label>
      <label className="field" htmlFor="admin-reservation-status">
        <span>სტატუსი</span>
        <select id="admin-reservation-status" value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">ყველა</option>
          {Object.entries(reservationStatusLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {list.isLoading ? <p className="loading-state">იტვირთება...</p> : null}
      {list.error ? (
        <p className="form-error" role="alert">
          {messageFromError(list.error)}
        </p>
      ) : null}
      {list.data && list.data.items.length === 0 ? <p className="empty-state">ჯავშნები ვერ მოიძებნა.</p> : null}
      <ul className="admin-list">
        {(list.data?.items ?? []).map((item) => (
          <li key={item.id} className="admin-row queue-manage-row">
            <div>
              <strong>{item.displayName}</strong>
              <p>
                {formatCalendarDate(item.startAt)}, {formatReservationSpan(item.startAt, item.endAt)}
              </p>
              <p>სტატუსი: {reservationStatusLabels[item.status as ReservationStatus] ?? item.status}</p>
              {item.cooldownUntil ? (
                <p>
                  შეზღუდვა მოქმედებს: {formatCalendarDate(item.cooldownUntil)}, {formatTime(item.cooldownUntil)}
                </p>
              ) : (
                <p>შეზღუდვა არ მოქმედებს.</p>
              )}
              {item.blockedReason ? <p>დაბლოკილია: დამტენი დაკავებულია.</p> : null}
              {item.status === 'blocked' ? <p>გადაცილებული დატენვა ბლოკავს ჯავშანს.</p> : null}
              {item.cancellationReason ? <p>მიზეზი: {item.cancellationReason}</p> : null}
            </div>
            {item.status === 'confirmed' || item.status === 'blocked' || item.status === 'active' ? (
              <Button variant="danger" onClick={() => setTarget(item.id)}>
                ჯავშნის გაუქმება
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      <h3>ჯავშნების აუდიტი</h3>
      {(list.data?.audit.length ?? 0) === 0 ? <p className="empty-state">ადმინისტრაციული გაუქმება ჯერ არ არის.</p> : null}
      <ul className="admin-list">
        {(list.data?.audit ?? []).map((entry, index) => {
          const row = entry as { id?: string; targetDisplayName?: string; reason?: string; createdAt?: string };
          return (
            <li key={row.id ?? index} className="admin-row">
              <div>
                <strong>{row.targetDisplayName ?? 'ჯავშანი'}</strong>
                <p>{row.reason ?? ''}</p>
              </div>
            </li>
          );
        })}
      </ul>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {target ? (
        <div className="dialog-backdrop">
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="admin-cancel-reservation-title">
            <h2 id="admin-cancel-reservation-title">ჯავშნის გაუქმება</h2>
            <p>ადმინისტრაციული გაუქმება მძღოლს 14-დღიან შეზღუდვას არ უწესებს.</p>
            <TextField id="admin-reservation-reason" label="მიზეზი" value={reason} onChange={(event) => setReason(event.target.value)} required />
            <div className="dialog-actions">
              <Button variant="secondary" onClick={() => setTarget(null)}>
                დაბრუნება
              </Button>
              <Button
                variant="danger"
                disabled={cancel.isPending}
                onClick={() => {
                  if (reason.trim().length < 3) {
                    setError('მიუთითეთ მოქმედების მიზეზი, მინიმუმ 3 სიმბოლო.');
                    return;
                  }
                  setError(null);
                  cancel.mutate({ id: target, why: reason.trim() });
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
