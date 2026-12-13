import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button } from '../../../shared/ui/Button';
import { TimePicker24 } from '../../../shared/ui/TimePicker24';
import { resolvePlannedDeparture } from '../lib/time';

type DepartureDialogProps = {
  pending: boolean;
  latestAllowedDeparture?: string | null;
  onCancel: () => void;
  onConfirm: (iso: string) => Promise<void>;
};

export function DepartureDialog({ pending, latestAllowedDeparture = null, onCancel, onConfirm }: DepartureDialogProps) {
  const [timeValue, setTimeValue] = useState('');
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

  const resolved = useMemo(() => {
    if (!timeValue) return null;
    try {
      return resolvePlannedDeparture(timeValue);
    } catch {
      return null;
    }
  }, [timeValue]);

  const exceedsLimit =
    resolved !== null &&
    latestAllowedDeparture !== null &&
    resolved.date.getTime() > new Date(latestAllowedDeparture).getTime();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resolved) {
      setError('აირჩიეთ გაყვანის დრო.');
      return;
    }
    if (exceedsLimit) {
      setError('დატენვის დრო შეზღუდულია მომდევნო ჯავშნის გამო.');
      return;
    }
    setError(null);
    await onConfirm(resolved.iso);
  }

  return (
    <div className="dialog-backdrop" role="presentation">
      <form
        ref={dialogRef}
        tabIndex={-1}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="departure-title"
        onSubmit={(event) => void handleSubmit(event)}
        onKeyDown={(event: KeyboardEvent<HTMLFormElement>) => {
          if (event.key === 'Escape' && !pending) onCancel();
        }}
      >
        <h2 id="departure-title">გაყვანის დრო</h2>
        <p>მიუთითეთ, როდის გეგმავთ დამტენის გათავისუფლებას. დრო ითვლება თბილისის დროით.</p>
        <TimePicker24
          id="departure-time"
          label="დაგეგმილი გაყვანა"
          value={timeValue || '00:00'}
          onChange={setTimeValue}
          nextDayHint={resolved?.nextDay ? `არჩეული დრო ეკუთვნის მომდევნო დღეს: ${resolved.dateLabel}, ${resolved.timeLabel}` : null}
        />
        {resolved ? (
          <p className="departure-preview">
            {resolved.nextDay
              ? `ხვალ, ${resolved.dateLabel}, ${resolved.timeLabel}`
              : `დღეს, ${resolved.dateLabel}, ${resolved.timeLabel}`}
          </p>
        ) : null}
        <p className="privacy-note">თუ არჩეული დრო უკვე გასულია, ის ხვალინდელ თარიღად ჩაითვლება.</p>
        {latestAllowedDeparture ? (
          <p className="privacy-note">დატენვის დრო შეზღუდულია მომდევნო ჯავშნის გამო.</p>
        ) : null}
        {exceedsLimit ? (
          <p className="form-error" role="alert">
            დატენვის დრო შეზღუდულია მომდევნო ჯავშნის გამო.
          </p>
        ) : null}
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <Button type="button" variant="secondary" onClick={onCancel} disabled={pending}>
            გაუქმება
          </Button>
          <Button type="submit" disabled={pending || exceedsLimit}>
            {pending ? 'იგზავნება...' : 'დადასტურება'}
          </Button>
        </div>
      </form>
    </div>
  );
}
