import { useCallback, useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Header } from '../../queue/components/Header';
import { Button } from '../../../shared/ui/Button';
import { statusMessage } from '../access';
import { useAuth } from '../useAuth';
import { signOutDriver } from '../api/authApi';
import {
  fetchOwnSession,
  finishOwnCharging,
  leaveOwnQueue,
  type OwnSession,
} from '../../queue/api/queueApi';
import { messageFromError } from '../../queue/lib/errors';
import { formatDateLabel, formatTime } from '../../queue/lib/time';

export function AccountStatusPage() {
  const { ready, isRegistered, access, accessReady, accessError, refreshAccess } = useAuth();
  const navigate = useNavigate();
  const [ownSession, setOwnSession] = useState<OwnSession | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const loadOwnSession = useCallback(async () => {
    if (!access || access.approvalStatus === 'approved' || access.isAdmin) {
      setOwnSession(null);
      return;
    }
    try {
      setOwnSession(await fetchOwnSession());
    } catch (caught) {
      setSessionError(messageFromError(caught));
    }
  }, [access]);

  useEffect(() => {
    if (access?.approvalStatus === 'approved' && !access.isAdmin) {
      navigate('/queue', { replace: true });
    }
    if (access?.isAdmin) {
      navigate('/admin', { replace: true });
    }
  }, [access, navigate]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadOwnSession();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadOwnSession]);

  if (!ready || (isRegistered && !accessReady)) {
    return (
      <main className="app-shell">
        <p className="loading-state">იტვირთება...</p>
      </main>
    );
  }

  if (!isRegistered) {
    return <Navigate to="/login?next=/account-status" replace />;
  }

  return (
    <main className="app-shell">
      <Header />
      <h2>ანგარიშის სტატუსი</h2>
      {accessError ? (
        <p className="form-error" role="alert">
          {accessError}
        </p>
      ) : null}
      {access ? (
        <section className="status-card compact-status">
          <p className="status-kicker">მიმდინარე სტატუსი</p>
          <p className="driver-name">{statusMessage(access.approvalStatus) || 'ანგარიში დამტკიცებულია.'}</p>
          <p className="privacy-note">სტატუსი მოქმედებს ყველა მოწყობილობაზე და განახლდება ავტომატურად.</p>
        </section>
      ) : (
        <p className="loading-state">სტატუსი იტვირთება...</p>
      )}
      {sessionError ? (
        <p className="form-error" role="alert">
          {sessionError}
        </p>
      ) : null}
      {ownSession ? (
        <section className="status-card compact-status">
          <p className="status-kicker">
            {ownSession.status === 'charging' ? 'მიმდინარე დატენვა' : 'მიმდინარე ჩანაწერი'}
          </p>
          <p className="driver-name">
            {ownSession.firstName} {ownSession.lastName}
          </p>
          {ownSession.chargingStartedAt ? (
            <p>
              დაწყება: {formatDateLabel(ownSession.chargingStartedAt)}, {formatTime(ownSession.chargingStartedAt)}
            </p>
          ) : null}
          {ownSession.status === 'charging' ? (
            <Button
              className="primary-action"
              disabled={pending}
              onClick={() => {
                setPending(true);
                setSessionError(null);
                void finishOwnCharging(crypto.randomUUID())
                  .then(() => loadOwnSession())
                  .catch((caught: unknown) => setSessionError(messageFromError(caught)))
                  .finally(() => setPending(false));
              }}
            >
              <span>{pending ? 'იგზავნება...' : 'გავათავისუფლე'}</span>
              <span aria-hidden="true">→</span>
            </Button>
          ) : null}
          {ownSession.status === 'waiting' ? (
            <Button
              variant="secondary"
              disabled={pending}
              onClick={() => {
                setPending(true);
                setSessionError(null);
                void leaveOwnQueue(crypto.randomUUID())
                  .then(() => loadOwnSession())
                  .catch((caught: unknown) => setSessionError(messageFromError(caught)))
                  .finally(() => setPending(false));
              }}
            >
              რიგიდან ამოწერა
            </Button>
          ) : null}
        </section>
      ) : null}
      <div className="profile-actions">
        <Button variant="secondary" onClick={() => void refreshAccess()}>
          სტატუსის განახლება
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            void signOutDriver().then(() => navigate('/login', { replace: true }));
          }}
        >
          გასვლა
        </Button>
      </div>
    </main>
  );
}
