import { useCallback, useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Header } from '../components/Header';
import { DepartureDialog } from '../components/DepartureDialog';
import { Button } from '../../../shared/ui/Button';
import { useAuth } from '../../auth/useAuth';
import { signOutDriver } from '../../auth/api/authApi';
import {
  fetchOwnSession,
  finishOwnCharging,
  leaveOwnQueue,
  startOwnCharging,
  type OwnSession,
} from '../api/queueApi';
import { messageFromError } from '../lib/errors';
import { formatDateLabel, formatTime } from '../lib/time';

export function LegacySessionPage() {
  const { ready, isAnonymous, hasLegacySession, refreshLegacySession } = useAuth();
  const navigate = useNavigate();
  const [session, setSession] = useState<OwnSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const own = await fetchOwnSession();
      setSession(own);
      setError(null);
      if (!own) {
        await signOutDriver();
        await refreshLegacySession();
        navigate('/login', { replace: true });
      }
    } catch (caught) {
      setError(messageFromError(caught));
    } finally {
      setLoading(false);
    }
  }, [navigate, refreshLegacySession]);

  useEffect(() => {
    const start = window.setTimeout(() => {
      void load();
    }, 0);
    const timer = window.setInterval(() => {
      void load();
    }, 8000);
    return () => {
      window.clearTimeout(start);
      window.clearInterval(timer);
    };
  }, [load]);

  if (!ready || (isAnonymous && hasLegacySession === null)) {
    return (
      <main className="app-shell">
        <p className="loading-state">იტვირთება...</p>
      </main>
    );
  }

  if (!isAnonymous || !hasLegacySession) {
    return <Navigate to="/login" replace />;
  }

  return (
    <main className="app-shell">
      <Header />
      <h2>მიმდინარე სესია</h2>
      <p className="privacy-note">ძველი სესიის დასრულება შესაძლებელია მხოლოდ ამ ჩანაწერის მფლობელისთვის.</p>
      {loading ? <p className="loading-state">იტვირთება...</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {session ? (
        <section className="status-card compact-status">
          <p className="status-kicker">{session.status === 'charging' ? 'ახლა იტენებით' : 'თქვენი მიმდინარე ჩანაწერი'}</p>
          <p className="driver-name">
            {session.firstName} {session.lastName}
          </p>
          {session.chargingStartedAt ? (
            <p>
              დაწყება: {formatDateLabel(session.chargingStartedAt)}, {formatTime(session.chargingStartedAt)}
            </p>
          ) : null}
          {session.plannedDepartureAt ? (
            <p>
              დაგეგმილი გაყვანა: {formatTime(session.plannedDepartureAt)}
            </p>
          ) : null}
        </section>
      ) : null}

      {session?.status === 'charging' ? (
        <Button
          className="primary-action"
          disabled={pending}
          onClick={() => {
            setPending(true);
            setError(null);
            void finishOwnCharging(crypto.randomUUID())
              .then(async () => {
                await signOutDriver();
                navigate('/login', { replace: true });
              })
              .catch((caught: unknown) => setError(messageFromError(caught)))
              .finally(() => setPending(false));
          }}
        >
          <span>{pending ? 'იგზავნება...' : 'გავათავისუფლე'}</span>
          <span aria-hidden="true">→</span>
        </Button>
      ) : null}

      {session?.status === 'waiting' && session.canStart ? (
        <Button className="primary-action" disabled={pending} onClick={() => setDialogOpen(true)}>
          <span>დავდექი</span>
          <span aria-hidden="true">→</span>
        </Button>
      ) : null}

      {session?.status === 'waiting' ? (
        <Button
          variant="secondary"
          className="secondary-action"
          disabled={pending}
          onClick={() => {
            setPending(true);
            setError(null);
            void leaveOwnQueue(crypto.randomUUID())
              .then(async () => {
                await signOutDriver();
                navigate('/login', { replace: true });
              })
              .catch((caught: unknown) => setError(messageFromError(caught)))
              .finally(() => setPending(false));
          }}
        >
          რიგიდან ამოწერა
        </Button>
      ) : null}

      {dialogOpen ? (
        <DepartureDialog
          pending={pending}
          onCancel={() => setDialogOpen(false)}
          onConfirm={async (iso) => {
            setPending(true);
            setError(null);
            try {
              await startOwnCharging(iso, crypto.randomUUID());
              setDialogOpen(false);
              await load();
            } catch (caught) {
              setError(messageFromError(caught));
            } finally {
              setPending(false);
            }
          }}
        />
      ) : null}
    </main>
  );
}
