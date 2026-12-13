import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button } from '../../../shared/ui/Button';
import { TimePicker24 } from '../../../shared/ui/TimePicker24';
import { formatDateKeyLabel } from '../../queue/lib/time';
import { RESERVATION_RULES } from '../rules';
import type { ReservationItem } from '../api/reservationApi';
import { addMinutesToClock, isOvernightEnd, normalizeClock } from '../lib/timePicker';
import {
  addDays,
  formatDurationHours,
  rangesOverlap,
  resolveReservationRange,
  validateBookingDraft,
  type BookingCycleWindow,
} from '../lib/time';

type BookingSheetProps = {
  dateKey: string;
  serverNow: string;
  items: ReservationItem[];
  pending: boolean;
  initialStart?: string;
  cycle: BookingCycleWindow;
  onCancel: () => void;
  onConfirm: (startIso: string, endIso: string) => Promise<void>;
};

export function BookingSheet({
  dateKey,
  serverNow,
  items,
  pending,
  initialStart = '00:00',
  cycle,
  onCancel,
  onConfirm,
}: BookingSheetProps) {
  const [startTime, setStartTime] = useState(normalizeClock(initialStart));
  const [endTime, setEndTime] = useState(() => addMinutesToClock(normalizeClock(initialStart), 60));
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    dialogRef.current?.focus();
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !pending) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, pending]);
  const overnight = isOvernightEnd(startTime, endTime);

  const range = useMemo(() => {
    try {
      return resolveReservationRange(dateKey, startTime, endTime);
    } catch {
      return null;
    }
  }, [dateKey, startTime, endTime]);

  const validation = useMemo(() => {
    const basic = validateBookingDraft(dateKey, startTime, endTime, serverNow, cycle);
    if (basic) return basic;
    if (!range) return 'აირჩიეთ სწორი დრო.';
    const overlap = items.some((item) => rangesOverlap(range.startIso, range.endIso, item.startAt, item.endAt));
    if (overlap) return 'არჩეული დრო ემთხვევა არსებულ ჯავშანს.';
    return null;
  }, [dateKey, startTime, endTime, serverNow, range, items, cycle]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!range || validation) {
      setError(validation ?? 'აირჩიეთ სწორი დრო.');
      return;
    }
    setError(null);
    await onConfirm(range.startIso, range.endIso);
  }

  return (
    <div className="dialog-backdrop" role="presentation">
      <form
        ref={dialogRef}
        tabIndex={-1}
        className="dialog booking-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="booking-title"
        onSubmit={(event) => void handleSubmit(event)}
        onKeyDown={(event: KeyboardEvent<HTMLFormElement>) => {
          if (event.key === 'Escape' && !pending) onCancel();
        }}
      >
        <h2 id="booking-title">დროის დაჯავშნა</h2>
        <div className="field">
          <span>თარიღი</span>
          <p className="booking-date-label" id="booking-date">
            {formatDateKeyLabel(dateKey)}
          </p>
        </div>
        <TimePicker24
          id="booking-start"
          label="დაწყების დრო"
          value={startTime}
          onChange={setStartTime}
        />
        <TimePicker24
          id="booking-end"
          label="დასრულების დრო"
          value={endTime}
          onChange={setEndTime}
          nextDayHint={
            overnight
              ? `დასრულების დრო ეკუთვნის მომდევნო დღეს: ${formatDateKeyLabel(addDays(dateKey, 1))}, ${normalizeClock(endTime)}`
              : null
          }
        />
        <p className="booking-summary">
          <span>დაწყება: {normalizeClock(startTime)}</span>
          <span>
            დასრულება: {normalizeClock(endTime)}
            {overnight ? ' · მომდევნო დღე' : ''}
          </span>
          <span>ხანგრძლივობა: {range ? formatDurationHours(range.durationMinutes) : '—'}</span>
        </p>
        <p className="departure-preview">
          დატენვის ხანგრძლივობა: {range ? formatDurationHours(range.durationMinutes) : '—'}
        </p>
        <p className="privacy-note">მაქსიმუმ 9 საათი. ჯავშანი შეიძლება გადავიდეს შუაღამეს. დრო ნაჩვენებია 24-საათიან ფორმატში, თბილისის დროით.</p>
        <ul className="rule-list">
          <li>ერთდროულად შეიძლება მხოლოდ ერთი აქტიური ჯავშანი.</li>
          <li>ჯავშნის გაკეთება შესაძლებელია მინიმუმ {RESERVATION_RULES.minAdvanceBookingHours} საათით ადრე.</li>
          <li>ჯავშანი უნდა დაიწყოს და დასრულდეს მიმდინარე პერიოდში.</li>
          <li>ახალი ჯავშანი შესაძლებელია {RESERVATION_RULES.cooldownDays} დღეში ერთხელ.</li>
          <li>უფასო გაუქმება შესაძლებელია დაწყებამდე მინიმუმ {RESERVATION_RULES.freeCancellationHours} საათით ადრე.</li>
        </ul>
        {validation ? (
          <p className="form-error" role="alert">
            {validation}
          </p>
        ) : (
          <p className="form-success">არჩეული დრო ხელმისაწვდომია.</p>
        )}
        {error && error !== validation ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <Button type="button" variant="secondary" onClick={onCancel} disabled={pending}>
            გაუქმება
          </Button>
          <Button type="submit" disabled={pending || Boolean(validation)}>
            {pending ? 'იგზავნება...' : 'ჯავშნის დადასტურება'}
          </Button>
        </div>
      </form>
    </div>
  );
}
