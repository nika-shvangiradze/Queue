import { useMemo, useState, type FormEvent } from 'react';
import { Button } from '../../../shared/ui/Button';
import { resolvePlannedDeparture } from '../lib/time';

type DepartureDialogProps = {
  pending: boolean;
  onCancel: () => void;
  onConfirm: (iso: string) => Promise<void>;
};

export function DepartureDialog({ pending, onCancel, onConfirm }: DepartureDialogProps) {
  const [timeValue, setTimeValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const resolved = useMemo(() => {
    if (!timeValue) return null;
    try {
      return resolvePlannedDeparture(timeValue);
    } catch {
      return null;
    }
  }, [timeValue]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resolved) {
      setError('აირჩიეთ გაყვანის დრო.');
      return;
    }
    setError(null);
    await onConfirm(resolved.iso);
  }

  return (
    <div className="dialog-backdrop" role="presentation">
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="departure-title"
        onSubmit={(event) => void handleSubmit(event)}
      >
        <h2 id="departure-title">გაყვანის დრო</h2>
        <p>მიუთითეთ, როდის გეგმავთ დამტენის გათავისუფლებას. დრო ითვლება თბილისის დროით.</p>
        <label className="field" htmlFor="departure-time">
          <span>დაგეგმილი გაყვანა</span>
          <input
            id="departure-time"
            type="time"
            value={timeValue}
            onChange={(event) => setTimeValue(event.target.value)}
            required
          />
        </label>
        {resolved ? (
          <p className="departure-preview">
            {resolved.nextDay
              ? `ხვალ, ${resolved.dateLabel}, ${resolved.timeLabel}`
              : `დღეს, ${resolved.dateLabel}, ${resolved.timeLabel}`}
          </p>
        ) : null}
        <p className="privacy-note">თუ არჩეული დრო უკვე გასულია, ის ხვალინდელ თარიღად ჩაითვლება.</p>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <Button type="button" variant="secondary" onClick={onCancel} disabled={pending}>
            გაუქმება
          </Button>
          <Button type="submit" disabled={pending}>
            {pending ? 'იგზავნება...' : 'დადასტურება'}
          </Button>
        </div>
      </form>
    </div>
  );
}
