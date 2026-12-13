import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button } from '../../../shared/ui/Button';
import {
  HOUR_OPTIONS,
  MINUTE_OPTIONS,
  durationFromParts,
  formatEstimatedDuration,
  isValidEstimatedDuration,
  splitDuration,
} from '../lib/duration';

type DurationDialogProps = {
  pending: boolean;
  title?: string;
  confirmLabel?: string;
  initialMinutes?: number | null;
  onCancel: () => void;
  onConfirm: (minutes: number) => Promise<void>;
};

export function DurationDialog({
  pending,
  title = 'რიგში ჩადგომა',
  confirmLabel = 'რიგში ჩადგომა',
  initialMinutes = 60,
  onCancel,
  onConfirm,
}: DurationDialogProps) {
  const initial = splitDuration(initialMinutes && initialMinutes >= 15 ? initialMinutes : 60);
  const dialogRef = useRef<HTMLFormElement>(null);
  const [hours, setHours] = useState(initial.hours);
  const [minutes, setMinutes] = useState(initial.minutes);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const total = durationFromParts(hours, minutes);
  const valid = isValidEstimatedDuration(total);
  const hourChoices = useMemo(() => HOUR_OPTIONS.filter((hour) => hour < 18 || minutes === 0), [minutes]);
  const minuteChoices = useMemo(
    () => MINUTE_OPTIONS.filter((minute) => (hours === 0 ? minute >= 15 : hours < 18 || minute === 0)),
    [hours],
  );

  useEffect(() => {
    dialogRef.current?.focus();
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !pending && !submitting) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, pending, submitting]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || submitting) return;
    if (!valid) {
      setError('აირჩიეთ დატენვის სავარაუდო ხანგრძლივობა.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await onConfirm(total);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="dialog-backdrop" role="presentation">
      <form
        ref={dialogRef}
        tabIndex={-1}
        className="dialog duration-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="duration-title"
        onSubmit={(event) => void handleSubmit(event)}
        onKeyDown={(event: KeyboardEvent<HTMLFormElement>) => {
          if (event.key === 'Escape' && !pending && !submitting) onCancel();
        }}
      >
        <h2 id="duration-title">{title}</h2>
        <p className="duration-prompt">რამდენი ხანი გჭირდებათ ავტომობილის დასატენად?</p>
        <div className="duration-fields">
          <label className="field" htmlFor="duration-hours">
            საათი
            <select
              id="duration-hours"
              value={hours}
              onChange={(event) => {
                const next = Number(event.target.value);
                setHours(next);
                if (next === 0 && minutes < 15) setMinutes(15);
                if (next === 18) setMinutes(0);
              }}
            >
              {hourChoices.map((hour) => (
                <option key={hour} value={hour}>
                  {String(hour).padStart(2, '0')}
                </option>
              ))}
            </select>
          </label>
          <label className="field" htmlFor="duration-minutes">
            წუთი
            <select
              id="duration-minutes"
              value={minuteChoices.includes(minutes) ? minutes : minuteChoices[0]}
              onChange={(event) => setMinutes(Number(event.target.value))}
            >
              {minuteChoices.map((minute) => (
                <option key={minute} value={minute}>
                  {String(minute).padStart(2, '0')}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="duration-preview">
          დატენვის სავარაუდო ხანგრძლივობა: {valid ? formatEstimatedDuration(total) : '—'}
        </p>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <Button type="button" variant="secondary" onClick={onCancel} disabled={pending || submitting}>
            გაუქმება
          </Button>
          <Button type="submit" disabled={pending || submitting || !valid}>
            {pending || submitting ? 'იგზავნება...' : confirmLabel}
          </Button>
        </div>
      </form>
    </div>
  );
}
