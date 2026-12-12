import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../../../shared/ui/Button';
import { TextField } from '../../../shared/ui/TextField';
import { messageFromError } from '../../queue/lib/errors';
import { formatDateLabel, formatTime } from '../../queue/lib/time';
import {
  adminPurgeHistory,
  adminRemoveWaiting,
  adminTerminateCharging,
  fetchAdminDashboard,
  signInAdmin,
  signOutAdmin,
} from '../api/adminApi';

const actionLabels: Record<string, string> = {
  remove_waiting: 'რიგიდან ამოღება',
  terminate_charging: 'დატენვის შეწყვეტა',
  purge_history: 'ისტორიის გაწმენდა',
};

export function AdminPage() {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);

  const dashboard = useQuery({
    queryKey: ['admin-dashboard'],
    queryFn: fetchAdminDashboard,
    retry: false,
  });

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['admin-dashboard'] });
    await queryClient.invalidateQueries({ queryKey: ['queue-snapshot'] });
  };

  const removeWaiting = useMutation({
    mutationFn: adminRemoveWaiting,
    onSuccess: refresh,
  });
  const terminate = useMutation({
    mutationFn: adminTerminateCharging,
    onSuccess: refresh,
  });
  const purge = useMutation({
    mutationFn: adminPurgeHistory,
    onSuccess: refresh,
  });

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoginError(null);
    try {
      await signInAdmin(email, password);
      await refresh();
    } catch (error) {
      setLoginError(messageFromError(error));
    }
  }

  const pending = removeWaiting.isPending || terminate.isPending || purge.isPending;
  const signedIn = dashboard.isSuccess;

  return (
    <main className="app-shell admin-shell">
      <header className="app-header">
        <div>
          <h1>ადმინისტრირება</h1>
          <p>დატენვის რიგის მართვა</p>
        </div>
      </header>
      <Link to="/">დაბრუნება რიგზე</Link>

      {!signedIn ? (
        <form className="join-form" onSubmit={(event) => void handleLogin(event)}>
          <TextField
            id="admin-email"
            label="ელფოსტა"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
          <TextField
            id="admin-password"
            label="პაროლი"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />
          {loginError ? (
            <p className="form-error" role="alert">
              {loginError}
            </p>
          ) : null}
          {dashboard.isError && !loginError ? (
            <p className="privacy-note">ადმინისტრატორის ანგარიშით შედით.</p>
          ) : null}
          <Button type="submit">შესვლა</Button>
        </form>
      ) : (
        <section className="admin-panel">
          <div className="admin-toolbar">
            <Button
              variant="secondary"
              onClick={() => {
                void signOutAdmin().then(() => refresh());
              }}
            >
              გასვლა
            </Button>
            <Button variant="secondary" disabled={pending} onClick={() => purge.mutate()}>
              ვადაგასული ისტორიის წაშლა
            </Button>
          </div>

          <h2>აქტიური დატენვა</h2>
          {dashboard.data.active ? (
            <div className="admin-row">
              <div>
                <strong>{dashboard.data.active.displayName}</strong>
                <p>
                  დაწყება {formatTime(dashboard.data.active.chargingStartedAt)}, გაყვანა{' '}
                  {formatTime(dashboard.data.active.plannedDepartureAt)}
                </p>
              </div>
              <Button
                variant="danger"
                disabled={pending}
                onClick={() => terminate.mutate(dashboard.data.active!.id)}
              >
                დატენვის შეწყვეტა
              </Button>
            </div>
          ) : (
            <p className="empty-state">აქტიური დატენვა არ არის.</p>
          )}

          <h2>მოლოდინის რიგი</h2>
          {dashboard.data.waiting.length === 0 ? (
            <p className="empty-state">რიგი ცარიელია</p>
          ) : (
            <ul className="admin-list">
              {dashboard.data.waiting.map((entry) => (
                <li key={entry.id} className="admin-row">
                  <div>
                    <strong>
                      {entry.position}. {entry.displayName}
                    </strong>
                    <p>
                      {formatDateLabel(entry.joinedAt)}, {formatTime(entry.joinedAt)}
                    </p>
                  </div>
                  <Button
                    variant="danger"
                    disabled={pending}
                    onClick={() => removeWaiting.mutate(entry.id)}
                  >
                    რიგიდან ამოღება
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <h2>აუდიტის ჟურნალი</h2>
          {dashboard.data.audit.length === 0 ? (
            <p className="empty-state">ადმინისტრაციული ჩანაწერები ჯერ არ არის.</p>
          ) : (
            <ul className="admin-list">
              {dashboard.data.audit.map((entry) => (
                <li key={entry.id} className="admin-row">
                  <div>
                    <strong>{actionLabels[entry.action] ?? entry.action}</strong>
                    <p>
                      {entry.targetDisplayName ?? 'ისტორია'} · {formatDateLabel(entry.createdAt)},{' '}
                      {formatTime(entry.createdAt)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {removeWaiting.error || terminate.error || purge.error ? (
            <p className="form-error" role="alert">
              {messageFromError(removeWaiting.error ?? terminate.error ?? purge.error)}
            </p>
          ) : null}
        </section>
      )}
    </main>
  );
}
