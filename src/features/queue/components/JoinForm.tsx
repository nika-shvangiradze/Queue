import { useState } from 'react';
import { Button } from '../../../shared/ui/Button';
import { DurationDialog } from './DurationDialog';

type JoinFormProps = {
  pending: boolean;
  onJoin: (estimatedDurationMinutes: number) => Promise<void>;
};

export function JoinForm({ pending, onJoin }: JoinFormProps) {
  const [open, setOpen] = useState(false);

  return (
    <div className="join-form">
      <Button
        type="button"
        disabled={pending}
        className="primary-action"
        onClick={() => setOpen(true)}
      >
        <span>{pending ? 'იგზავნება...' : 'რიგში ჩადგომა'}</span>
        <span aria-hidden="true">→</span>
      </Button>
      {open ? (
        <DurationDialog
          pending={pending}
          onCancel={() => setOpen(false)}
          onConfirm={async (minutes) => {
            await onJoin(minutes);
            setOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}
