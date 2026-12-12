import { Button } from '../../../shared/ui/Button';

type JoinFormProps = {
  pending: boolean;
  onJoin: () => Promise<void>;
};

export function JoinForm({ pending, onJoin }: JoinFormProps) {
  return (
    <div className="join-form">
      <p className="privacy-note">
        რიგში ჩადგომისას თქვენი სახელი და გვარი საჯაროდ გამოჩნდება. ავტომობილის ნომერი საჯარო რიგში არ ჩანს.
      </p>
      <Button
        type="button"
        disabled={pending}
        className="primary-action"
        onClick={() => {
          void onJoin().catch(() => undefined);
        }}
      >
        <span>{pending ? 'იგზავნება...' : 'რიგში ჩადგომა'}</span>
        <span aria-hidden="true">→</span>
      </Button>
    </div>
  );
}
