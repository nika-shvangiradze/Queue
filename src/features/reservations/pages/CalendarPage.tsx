import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AppNav } from '../../../shared/ui/AppNav';
import { Button } from '../../../shared/ui/Button';
import { Header } from '../../queue/components/Header';
import { messageFromError } from '../../queue/lib/errors';
import { formatCalendarDate, formatDateKeyLabel, formatDateLabel, formatTime, tbilisiDateKey as queueDateKey } from '../../queue/lib/time';
import { createReservation, fetchCalendar, fetchReservationEligibility } from '../api/reservationApi';
import { AllowanceCard } from '../components/AllowanceCard';
import { BookingSheet } from '../components/BookingSheet';
import { reservationQueryKey, useReservationSync } from '../hooks/useReservationSync';
import { markLocalSync } from '../../../shared/lib/localSync';
import { deriveAllowanceState, displayCycleDayState } from '../lib/allowance';
import { addDays, formatCountdown, groupTimelineRanges, msUntilCycleRefresh, tbilisiDateKey, tbilisiLocalToIso, type TimelineRange } from '../lib/time';
import { addMinutesToClock } from '../lib/timePicker';
import { formatCycleRange } from '../lib/cycleRange';
import { cycleDayStateLabels, RESERVATION_RULES } from '../rules';
import { useNow } from '../../queue/hooks/useNow';

const weekdays = ['კვი', 'ორშ', 'სამ', 'ოთხ', 'ხუთ', 'პარ', 'შაბ'];
function weekdayLabel(dateKey: string): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  const utc = new Date(Date.UTC(year ?? 2026, (month ?? 1) - 1, day ?? 1));
  return weekdays[utc.getUTCDay()] ?? '';
}

function formatDayClock(iso: string, dayKey: string, edge: 'start' | 'end'): string {
  if (edge === 'end' && queueDateKey(iso) !== dayKey) return '24:00';
  return formatTime(iso);
}

function rangeStatus(range: TimelineRange): string {
  if (range.kind === 'available') return 'თავისუფალია';
  if (range.kind === 'reserved') return range.label ? `დაჯავშნილია · ${range.label}` : 'დაჯავშნილია';
  if (range.kind === 'past') return 'გასული დრო';
  if (range.kind === 'too_soon') return 'მიუწვდომელია';
  return 'მიუწვდომელი';
}

export function CalendarPage() {
  useReservationSync();
  const queryClient = useQueryClient();
  const nowMs = useNow(30000);
  const [selectedDay, setSelectedDay] = useState(() => tbilisiDateKey(new Date()));
  const [open, setOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [pickedHour, setPickedHour] = useState('08:00');
  const [formError, setFormError] = useState<string | null>(null);
  const infoButtonRef = useRef<HTMLButtonElement>(null);
  const infoDialogRef = useRef<HTMLDivElement>(null);
  const infoWasOpen = useRef(false);

  const calendar = useQuery({
    queryKey: [...reservationQueryKey, 'calendar', selectedDay],
    queryFn: () => fetchCalendar(selectedDay),
    staleTime: 15_000,
    refetchOnWindowFocus: false,
    placeholderData: (previous) => previous,
  });

  const eligibility = useQuery({
    queryKey: [...reservationQueryKey, 'eligibility'],
    queryFn: fetchReservationEligibility,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });

  const create = useMutation({
    mutationFn: ({ startIso, endIso }: { startIso: string; endIso: string }) => createReservation(startIso, endIso),
    onSuccess: async () => {
      setOpen(false);
      setFormError(null);
      markLocalSync('reservations');
      await queryClient.invalidateQueries({ queryKey: reservationQueryKey });
    },
  });

  const serverNow = calendar.data?.serverNow ?? new Date().toISOString();
  const today = tbilisiDateKey(serverNow);
  const day = selectedDay;
  const allowance = eligibility.data ? deriveAllowanceState(eligibility.data) : null;

  useEffect(() => {
    if (!calendar.data?.nextCycleOpensAt) return;
    const delay = msUntilCycleRefresh(calendar.data.nextCycleOpensAt, calendar.data.serverNow);
    const timer = window.setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: reservationQueryKey });
    }, delay);
    const nextMidnight = tbilisiLocalToIso(addDays(tbilisiDateKey(calendar.data.serverNow), 1), '00:00');
    const midnightTimer = window.setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: reservationQueryKey });
    }, msUntilCycleRefresh(nextMidnight, calendar.data.serverNow));
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(midnightTimer);
    };
  }, [calendar.data?.nextCycleOpensAt, calendar.data?.serverNow, queryClient]);

  useEffect(() => {
    let hidden = document.visibilityState === 'hidden';
    const onVisible = () => {
      if (document.visibilityState === 'hidden') {
        hidden = true;
        return;
      }
      if (!hidden) return;
      hidden = false;
      void queryClient.invalidateQueries({ queryKey: reservationQueryKey });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [queryClient]);

  useEffect(() => {
    if (infoOpen) {
      infoWasOpen.current = true;
      infoDialogRef.current?.focus({ preventScroll: true });
      const onKey = (event: KeyboardEvent) => {
        if (event.key === 'Escape') setInfoOpen(false);
      };
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    }
    if (infoWasOpen.current) {
      infoWasOpen.current = false;
      infoButtonRef.current?.focus();
    }
    return undefined;
  }, [infoOpen]);

  const cycle = useMemo(
    () => ({
      cycleStart: calendar.data?.cycleStart ?? serverNow,
      cycleEnd: calendar.data?.cycleEnd ?? serverNow,
      earliestEligibleAt: calendar.data?.earliestEligibleAt ?? serverNow,
      bookingOpen: calendar.data?.bookingOpen === true,
    }),
    [calendar.data?.cycleStart, calendar.data?.cycleEnd, calendar.data?.earliestEligibleAt, calendar.data?.bookingOpen, serverNow],
  );

  const ranges = useMemo(
    () => groupTimelineRanges(day, serverNow, cycle, calendar.data?.items ?? []),
    [day, serverNow, cycle, calendar.data?.items],
  );

  const selected = calendar.data?.cycleDays.find((entry) => entry.date === day);
  const selectedState = selected
    ? displayCycleDayState(selected, calendar.data?.earliestEligibleAt ?? serverNow)
    : 'unavailable';
  const allowanceReady = allowance?.kind === 'available';
  const canBook =
    allowanceReady &&
    calendar.data?.bookingOpen === true &&
    selectedState !== 'unavailable' &&
    selectedState !== 'booked';

  const weekdayHeaders = (calendar.data?.cycleDays ?? []).slice(0, 7).map((entry) => weekdayLabel(entry.date));

  return (
    <main className="app-shell with-nav calendar-shell">
      <Header />
      <AppNav />
      <section className="cycle-panel" aria-labelledby="cycle-heading">
        <div className="calendar-title-row">
          <h2 id="cycle-heading">კალენდარი</h2>
          <button
            ref={infoButtonRef}
            type="button"
            className="calendar-info-button"
            aria-label="დაჯავშნის ინფორმაცია"
            aria-expanded={infoOpen}
            aria-controls="calendar-info"
            onClick={() => setInfoOpen(true)}
          >
            <span aria-hidden="true">i</span>
          </button>
        </div>
        <p className="cycle-range">
          {calendar.data?.cycleStartDate && calendar.data.cycleEndDate
            ? formatCycleRange(calendar.data.cycleStartDate, calendar.data.cycleEndDate)
            : '—'}
        </p>
        {calendar.data && !calendar.data.bookingOpen ? (
          <p className="banner" role="status">
            მიმდინარე პერიოდში ახალი ჯავშნის გაკეთება აღარ არის შესაძლებელი. დაჯავშნის ახალი პერიოდი ავტომატურად გაიხსნება.
          </p>
        ) : null}
      </section>

      <AllowanceCard
        bookingOpen={calendar.data ? calendar.data.bookingOpen === true : true}
        earliestEligibleAt={calendar.data?.earliestEligibleAt ?? ''}
        cycleDays={calendar.data?.cycleDays ?? []}
      />

      {calendar.isLoading ? <p className="loading-state">იტვირთება...</p> : null}
      {calendar.error ? (
        <p className="form-error" role="alert">
          {messageFromError(calendar.error)}
        </p>
      ) : null}

      <div className="cycle-weekdays" aria-hidden="true">
        {weekdayHeaders.map((label, index) => (
          <span key={`${label}-${index}`}>{label}</span>
        ))}
      </div>

      <div className="cycle-calendar" role="group" aria-label="მიმდინარე პერიოდის კალენდარი">
        {(calendar.data?.cycleDays ?? []).map((entry) => {
          const state = displayCycleDayState(entry, calendar.data?.earliestEligibleAt ?? serverNow);
          return (
            <button
              key={entry.date}
              type="button"
              className={`cycle-day is-${state}${entry.date === day ? ' is-selected' : ''}${entry.date === today ? ' is-today' : ''}`}
              aria-pressed={entry.date === day}
              aria-label={`${formatDateKeyLabel(entry.date)}, ${cycleDayStateLabels[state]}`}
              onClick={() => setSelectedDay(entry.date)}
            >
              <strong>{Number(entry.date.slice(8, 10))}</strong>
              <span className={`cycle-day-mark is-${state}`} aria-hidden="true" />
              <span className="visually-hidden">{cycleDayStateLabels[state]}</span>
            </button>
          );
        })}
      </div>

      <ul className="cycle-legend">
        <li>
          <span className="cycle-day-mark is-available" aria-hidden="true" />
          თავისუფალი
        </li>
        <li>
          <span className="cycle-day-mark is-partial" aria-hidden="true" />
          ნაწილობრივ
        </li>
        <li>
          <span className="cycle-day-mark is-booked" aria-hidden="true" />
          დაკავებული
        </li>
        <li>
          <span className="cycle-day-mark is-unavailable" aria-hidden="true" />
          მიუწვდომელი
        </li>
      </ul>

      <div className="calendar-layout">
        <section className="timeline day-schedule" aria-label="დღის განრიგი">
          <h3>
            {formatDateLabel(`${day}T12:00:00+04:00`)}
            {day === today ? ' · დღეს' : ''}
          </h3>
          {ranges.length === 0 ? <p className="empty-state">ამ დღის განრიგი ცარიელია.</p> : null}
          {ranges.map((range) => (
            <button
              key={`${range.startAt}-${range.kind}`}
              type="button"
              className={`timeline-slot is-${range.kind}`}
              disabled={range.kind !== 'available' || !canBook}
              onClick={() => {
                const start = new Date(range.startAt);
                const parts = new Intl.DateTimeFormat('en-GB', {
                  timeZone: 'Asia/Tbilisi',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                  hourCycle: 'h23',
                }).formatToParts(start);
                const hour = parts.find((part) => part.type === 'hour')?.value ?? '08';
                const minute = parts.find((part) => part.type === 'minute')?.value ?? '00';
                const second = Number(parts.find((part) => part.type === 'second')?.value ?? '0');
                const clock = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
                const needsNextMinute = second > 0 || start.getMilliseconds() > 0;
                setPickedHour(needsNextMinute ? addMinutesToClock(clock, 1) : clock);
                setOpen(true);
              }}
            >
              <span className="slot-time">
                {formatDayClock(range.startAt, day, 'start')} – {formatDayClock(range.endAt, day, 'end')}
              </span>
              <span className="slot-label">{rangeStatus(range)}</span>
            </button>
          ))}
          <Button className="calendar-book-action" disabled={!canBook} onClick={() => setOpen(true)}>
            დროის დაჯავშნა
          </Button>
        </section>
      </div>

      {formError || create.error ? (
        <p className="form-error" role="alert">
          {formError ?? messageFromError(create.error)}
        </p>
      ) : null}

      {infoOpen ? (
        <div className="dialog-backdrop calendar-info-backdrop" role="presentation" onClick={() => setInfoOpen(false)}>
          <div
            ref={infoDialogRef}
            id="calendar-info"
            className="dialog calendar-info-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="calendar-info-title"
            tabIndex={-1}
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="calendar-info-title">დაჯავშნის ინფორმაცია</h2>
            <p>
              მომდევნო პერიოდის გახსნა:{' '}
              {calendar.data?.nextCycleOpensAt
                ? `${formatCalendarDate(calendar.data.nextCycleOpensAt)}, ${formatTime(calendar.data.nextCycleOpensAt)}`
                : '—'}
            </p>
            <p>
              ახალი პერიოდი გაიხსნება:{' '}
              {calendar.data?.nextCycleOpensAt ? formatCountdown(calendar.data.nextCycleOpensAt, nowMs) : '—'}
            </p>
            <p>
              უახლოესი დაჯავშნის დრო:{' '}
              {calendar.data?.earliestEligibleAt
                ? `${formatCalendarDate(calendar.data.earliestEligibleAt)}, ${formatTime(calendar.data.earliestEligibleAt)}`
                : '—'}
            </p>
            <p>ჯავშნის გაკეთება შესაძლებელია მინიმუმ {RESERVATION_RULES.minAdvanceBookingHours} საათით ადრე.</p>
            <p>დრო ნაჩვენებია თბილისის დროით, 24-საათიან ფორმატში. მიმდინარე დრო: {formatTime(serverNow)}</p>
            <ul className="rule-list">
              <li>ნაწილობრივ თავისუფალი დღე მოიცავს 48-საათიან ზღვარს ან ნაწილობრივ დაკავებულ დროს.</li>
              <li>ერთდროულად შეიძლება მხოლოდ ერთი აქტიური ჯავშანი.</li>
              <li>დატენვის ხანგრძლივობა მაქსიმუმ {RESERVATION_RULES.maxDurationHours} საათია.</li>
              <li>ახალი ჯავშანი შესაძლებელია {RESERVATION_RULES.cooldownDays} დღეში ერთხელ.</li>
              <li>უფასო გაუქმება შესაძლებელია დაწყებამდე მინიმუმ {RESERVATION_RULES.freeCancellationHours} საათით ადრე.</li>
            </ul>
            <div className="dialog-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setInfoOpen(false)}>
                დახურვა
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {open ? (
        <BookingSheet
          dateKey={day}
          serverNow={serverNow}
          items={calendar.data?.items ?? []}
          pending={create.isPending}
          initialStart={pickedHour}
          cycle={cycle}
          onCancel={() => setOpen(false)}
          onConfirm={async (startIso, endIso) => {
            try {
              await create.mutateAsync({ startIso, endIso });
            } catch (error) {
              setFormError(messageFromError(error));
            }
          }}
        />
      ) : null}
    </main>
  );
}
