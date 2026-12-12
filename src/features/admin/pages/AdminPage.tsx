import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Header } from '../../queue/components/Header';
import { AppNav } from '../../../shared/ui/AppNav';
import { Button } from '../../../shared/ui/Button';
import { TextField } from '../../../shared/ui/TextField';
import { messageFromError } from '../../queue/lib/errors';
import { formatDateLabel, formatDuration, formatTime } from '../../queue/lib/time';
import { useAuth } from '../../auth/useAuth';
import {
  adminPurgeHistory,
  adminRemoveWaiting,
  adminSetAccountStatus,
  adminTerminateCharging,
  fetchAdminDashboard,
  fetchAdminUserHistory,
  fetchAdminUsers,
  type AdminHistoryItem,
} from '../api/adminApi';

const actionLabels: Record<string, string> = {
  remove_waiting: 'რიგიდან ამოღება',
  terminate_charging: 'დატენვის გათავისუფლება',
  purge_history: 'ისტორიის გაწმენდა',
  approve_user: 'ანგარიშის დამტკიცება',
  reject_user: 'რეგისტრაციის უარყოფა',
  suspend_user: 'ანგარიშის შეჩერება',
  reactivate_user: 'ანგარიშის აღდგენა',
  suspend_remove_waiting: 'შეჩერებისას რიგიდან ამოღება',
};

const statusLabels: Record<string, string> = {
  pending: 'მოლოდინში',
  approved: 'დამტკიცებული',
  rejected: 'უარყოფილი',
  suspended: 'შეჩერებული',
};

const chargerLabels: Record<string, string> = {
  free: 'თავისუფალი',
  waiting: 'რიგი ელოდება',
  charging: 'იტენება',
  overdue: 'გაყვანის დრო გასულია',
};

type Section = 'overview' | 'users' | 'queue';

type PendingAction = {
  title: string;
  requireReason: boolean;
  run: (reason: string) => Promise<void>;
};

function formatHours(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  return `${hours} სთ ${minutes.toString().padStart(2, '0')} წთ`;
}

export function AdminPage() {
  const queryClient = useQueryClient();
  const { refreshAccess } = useAuth();
  const [section, setSection] = useState<Section>('overview');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const [history, setHistory] = useState<AdminHistoryItem[]>([]);
  const [confirm, setConfirm] = useState<PendingAction | null>(null);
  const [reason, setReason] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const dashboard = useQuery({
    queryKey: ['admin-dashboard'],
    queryFn: fetchAdminDashboard,
    retry: false,
    refetchInterval: 8000,
  });

  const users = useQuery({
    queryKey: ['admin-users', search, status],
    queryFn: () => fetchAdminUsers(search, status),
    enabled: section === 'users',
  });

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['admin-dashboard'] });
    await queryClient.invalidateQueries({ queryKey: ['admin-users'] });
    await queryClient.invalidateQueries({ queryKey: ['queue-snapshot'] });
    await refreshAccess();
  };

  const removeWaiting = useMutation({
    mutationFn: ({ id, why }: { id: string; why: string }) => adminRemoveWaiting(id, why),
    onSuccess: refresh,
  });
  const terminate = useMutation({
    mutationFn: ({ id, why }: { id: string; why: string }) => adminTerminateCharging(id, why),
    onSuccess: refresh,
  });
  const purge = useMutation({
    mutationFn: adminPurgeHistory,
    onSuccess: refresh,
  });

  async function showHistory(userId: string) {
    setActionError(null);
    try {
      const items = await fetchAdminUserHistory(userId);
      setHistoryFor(userId);
      setHistory(items);
    } catch (error) {
      setActionError(messageFromError(error));
    }
  }

  async function runConfirm() {
    if (!confirm) return;
    if (confirm.requireReason && reason.trim().length < 3) {
      setActionError('მიუთითეთ მოქმედების მიზეზი, მინიმუმ 3 სიმბოლო.');
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      await confirm.run(reason.trim());
      setConfirm(null);
      setReason('');
      await refresh();
    } catch (error) {
      setActionError(messageFromError(error));
    } finally {
      setBusy(false);
    }
  }

  const overview = dashboard.data?.overview;

  return (
    <main className="app-shell admin-shell with-nav">
      <Header />
      <AppNav />
      <h2>ადმინისტრირება</h2>
      <p className="privacy-note">დატენვის რიგის და ანგარიშების მართვა</p>

      <div className="admin-tabs" role="tablist" aria-label="ადმინისტრირების განყოფილებები">
        <button type="button" className={section === 'overview' ? 'active' : ''} onClick={() => setSection('overview')}>
          მიმოხილვა
        </button>
        <button type="button" className={section === 'users' ? 'active' : ''} onClick={() => setSection('users')}>
          მომხმარებლები
          {overview && overview.pendingApprovals > 0 ? ` (${overview.pendingApprovals})` : ''}
        </button>
        <button type="button" className={section === 'queue' ? 'active' : ''} onClick={() => setSection('queue')}>
          რიგის მართვა
        </button>
      </div>

      {dashboard.isLoading ? <p className="loading-state">იტვირთება...</p> : null}
      {dashboard.error ? (
        <p className="form-error" role="alert">
          {messageFromError(dashboard.error)}
        </p>
      ) : null}

      {section === 'overview' && overview ? (
        <section className="stats-grid" aria-label="რეალური სტატისტიკა">
          <article>
            <span>რეგისტრირებული მძღოლები</span>
            <strong>{overview.totalRegisteredDrivers}</strong>
          </article>
          <article>
            <span>დამტკიცების მოლოდინში</span>
            <strong>{overview.pendingApprovals}</strong>
          </article>
          <article>
            <span>დამტკიცებული მძღოლები</span>
            <strong>{overview.approvedDrivers}</strong>
          </article>
          <article>
            <span>შეჩერებული მძღოლები</span>
            <strong>{overview.suspendedDrivers}</strong>
          </article>
          <article>
            <span>მიმდინარე დატენვის სტატუსი</span>
            <strong>{chargerLabels[overview.chargerState] ?? overview.chargerState}</strong>
          </article>
          <article>
            <span>მომლოდინე მძღოლები</span>
            <strong>{overview.waitingCount}</strong>
          </article>
          <article>
            <span>დასრულებული დატენვის სესიები</span>
            <strong>{overview.completedSessions}</strong>
          </article>
          <article>
            <span>ჩაწერილი დატენვის ხანგრძლივობა</span>
            <strong>{formatHours(overview.totalDurationSeconds)}</strong>
          </article>
        </section>
      ) : null}

      {section === 'overview' ? (
        <p className="privacy-note">
          ხანგრძლივობა ითვლება ბაზაში ჩაწერილი დაწყებისა და დასრულების დროით. ეს არ არის გაზომილი
          ელექტროენერგიის მოხმარება.
        </p>
      ) : null}

      {section === 'users' ? (
        <section className="admin-panel">
          <TextField
            id="admin-user-search"
            label="ძებნა"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <label className="field" htmlFor="admin-status-filter">
            <span>სტატუსი</span>
            <select
              id="admin-status-filter"
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              <option value="">ყველა</option>
              <option value="pending">მოლოდინში</option>
              <option value="approved">დამტკიცებული</option>
              <option value="rejected">უარყოფილი</option>
              <option value="suspended">შეჩერებული</option>
            </select>
          </label>
          {users.isLoading ? <p className="loading-state">იტვირთება...</p> : null}
          {users.error ? (
            <p className="form-error" role="alert">
              {messageFromError(users.error)}
            </p>
          ) : null}
          {users.data && users.data.length === 0 ? <p className="empty-state">მომხმარებლები ვერ მოიძებნა.</p> : null}
          <ul className="admin-list">
            {(users.data ?? []).map((user) => (
              <li key={user.userId} className="admin-user">
                <div>
                  <strong>
                    {user.firstName || '—'} {user.lastName || ''}
                    {user.isSelf ? ' (თქვენ)' : ''}
                  </strong>
                  <p>{user.email}</p>
                  <p>ნომერი: {user.vehiclePlate || 'არ არის მითითებული'}</p>
                  <p>
                    რეგისტრაცია: {formatDateLabel(user.createdAt)}, {formatTime(user.createdAt)}
                  </p>
                  <p>სტატუსი: {statusLabels[user.approvalStatus] ?? user.approvalStatus}</p>
                  <p>
                    დასრულებული სესიები: {user.completedSessions} · ხანგრძლივობა:{' '}
                    {formatHours(user.totalDurationSeconds)}
                  </p>
                </div>
                <div className="admin-actions">
                  {user.approvalStatus === 'pending' && !user.isSelf ? (
                    <>
                      <Button
                        onClick={() =>
                          setConfirm({
                            title: 'დავამტკიცოთ ეს ანგარიში?',
                            requireReason: false,
                            run: (why) => adminSetAccountStatus(user.userId, 'approved', why),
                          })
                        }
                      >
                        დამტკიცება
                      </Button>
                      <Button
                        variant="danger"
                        onClick={() =>
                          setConfirm({
                            title: 'უარვყოთ ეს რეგისტრაცია?',
                            requireReason: true,
                            run: (why) => adminSetAccountStatus(user.userId, 'rejected', why),
                          })
                        }
                      >
                        უარყოფა
                      </Button>
                    </>
                  ) : null}
                  {user.approvalStatus === 'approved' && !user.isSelf && !user.isAdmin ? (
                    <Button
                      variant="danger"
                      onClick={() =>
                        setConfirm({
                          title: 'შევაჩეროთ ეს ანგარიში?',
                          requireReason: true,
                          run: (why) => adminSetAccountStatus(user.userId, 'suspended', why),
                        })
                      }
                    >
                      შეჩერება
                    </Button>
                  ) : null}
                  {user.approvalStatus === 'suspended' && !user.isSelf ? (
                    <Button
                      onClick={() =>
                        setConfirm({
                          title: 'აღვადგინოთ ეს ანგარიში?',
                          requireReason: false,
                          run: (why) => adminSetAccountStatus(user.userId, 'approved', why),
                        })
                      }
                    >
                      აღდგენა
                    </Button>
                  ) : null}
                  {user.approvalStatus === 'rejected' && !user.isSelf ? (
                    <Button
                      onClick={() =>
                        setConfirm({
                          title: 'დავამტკიცოთ უარყოფილი ანგარიში?',
                          requireReason: false,
                          run: (why) => adminSetAccountStatus(user.userId, 'approved', why),
                        })
                      }
                    >
                      დამტკიცება
                    </Button>
                  ) : null}
                  <Button variant="secondary" onClick={() => void showHistory(user.userId)}>
                    დატენვის ისტორია
                  </Button>
                </div>
                {historyFor === user.userId ? (
                  <div className="history-section">
                    {history.length === 0 ? <p className="empty-state">დატენვის ისტორია არ არის.</p> : null}
                    <ul className="history-list">
                      {history.map((item) => (
                        <li key={item.id} className="history-item">
                          <span>
                            დაწყება: {formatDateLabel(item.chargingStartedAt)}, {formatTime(item.chargingStartedAt)}
                          </span>
                          <span>
                            დასრულება: {formatDateLabel(item.chargingEndedAt)}, {formatTime(item.chargingEndedAt)}
                          </span>
                          <span>ხანგრძლივობა: {formatDuration(item.durationSeconds)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {section === 'queue' && dashboard.data ? (
        <section className="admin-panel">
          <div className="admin-toolbar">
            <Button
              variant="secondary"
              disabled={purge.isPending}
              onClick={() =>
                setConfirm({
                  title: 'წავშალოთ ვადაგასული ისტორია?',
                  requireReason: false,
                  run: async () => {
                    await purge.mutateAsync();
                  },
                })
              }
            >
              ვადაგასული ისტორიის წაშლა
            </Button>
          </div>

          <h3>აქტიური დატენვა</h3>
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
                disabled={terminate.isPending}
                onClick={() =>
                  setConfirm({
                    title: 'გავათავისუფლოთ მიტოვებული დატენვა?',
                    requireReason: true,
                    run: (why) => terminate.mutateAsync({ id: dashboard.data!.active!.id, why }).then(() => undefined),
                  })
                }
              >
                დატენვის გათავისუფლება
              </Button>
            </div>
          ) : (
            <p className="empty-state">აქტიური დატენვა არ არის.</p>
          )}

          <h3>მოლოდინის რიგი</h3>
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
                    disabled={removeWaiting.isPending}
                    onClick={() =>
                      setConfirm({
                        title: 'ამოვიღოთ ეს ჩანაწერი რიგიდან?',
                        requireReason: true,
                        run: (why) => removeWaiting.mutateAsync({ id: entry.id, why }).then(() => undefined),
                      })
                    }
                  >
                    რიგიდან ამოღება
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <h3>დატენვის ისტორია</h3>
          {dashboard.data.history.length === 0 ? (
            <p className="empty-state">დასრულებული სესიები ჯერ არ არის.</p>
          ) : (
            <ul className="history-list">
              {dashboard.data.history.map((item) => (
                <li key={item.id} className="history-item">
                  <strong>{item.displayName}</strong>
                  <span>
                    დაწყება: {formatDateLabel(item.chargingStartedAt)}, {formatTime(item.chargingStartedAt)}
                  </span>
                  <span>
                    დასრულება: {formatDateLabel(item.chargingEndedAt)}, {formatTime(item.chargingEndedAt)}
                  </span>
                  <span>ხანგრძლივობა: {formatDuration(item.durationSeconds)}</span>
                </li>
              ))}
            </ul>
          )}

          <h3>აუდიტის ჟურნალი</h3>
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
                    {typeof entry.details === 'string' && entry.details ? <p>მიზეზი: {entry.details}</p> : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {actionError ? (
        <p className="form-error" role="alert">
          {actionError}
        </p>
      ) : null}

      {confirm ? (
        <div className="dialog-backdrop">
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="admin-confirm-title">
            <h2 id="admin-confirm-title">{confirm.title}</h2>
            {confirm.requireReason ? (
              <TextField
                id="admin-reason"
                label="მიზეზი"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                required
              />
            ) : null}
            <div className="dialog-actions">
              <Button
                variant="secondary"
                onClick={() => {
                  setConfirm(null);
                  setReason('');
                }}
              >
                გაუქმება
              </Button>
              <Button disabled={busy} onClick={() => void runConfirm()}>
                დადასტურება
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}
