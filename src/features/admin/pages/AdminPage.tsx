import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { markLocalSync, scheduleSkippedRefresh, shouldSkipRealtime } from '../../../shared/lib/localSync';
import { supabase } from '../../../shared/lib/supabase';
import { Header } from '../../queue/components/Header';
import { AppNav } from '../../../shared/ui/AppNav';
import { Button } from '../../../shared/ui/Button';
import { TextField } from '../../../shared/ui/TextField';
import { messageFromError } from '../../queue/lib/errors';
import { formatDateLabel, formatDeparture, formatDuration, formatTime, tbilisiDateKey } from '../../queue/lib/time';
import { useAuth } from '../../auth/useAuth';
import {
  adminDeleteUser,
  adminPurgeHistory,
  adminRemoveWaiting,
  adminReorderWaiting,
  adminUpdateEstimatedDuration,
  adminUpdatePlannedDeparture,
  adminSetAccountStatus,
  adminTerminateCharging,
  fetchAdminDashboard,
  fetchAdminUserHistory,
  fetchAdminUsers,
  type AdminHistoryItem,
} from '../api/adminApi';
import { CallButton } from '../../queue/components/CallButton';
import { contactFlagMap, useQueueContacts } from '../../queue/hooks/useQueueContacts';
import { fetchProfile } from '../../dashboard/api/dashboardApi';
import { Link } from 'react-router-dom';
import { AdminReservations } from '../../reservations/components/AdminReservations';
import { reservationQueryKey } from '../../reservations/hooks/useReservationSync';
import { tbilisiLocalToIso } from '../../reservations/lib/time';

const actionLabels: Record<string, string> = {
  remove_waiting: 'რიგიდან ამოღება',
  terminate_charging: 'დატენვის გათავისუფლება',
  purge_history: 'ისტორიის გაწმენდა',
  approve_user: 'ანგარიშის დამტკიცება',
  reject_user: 'რეგისტრაციის უარყოფა',
  suspend_user: 'ანგარიშის შეჩერება',
  reactivate_user: 'ანგარიშის აღდგენა',
  suspend_remove_waiting: 'შეჩერებისას რიგიდან ამოღება',
  reorder_queue: 'რიგის პოზიციის შეცვლა',
  delete_user: 'ანგარიშის წაშლა',
  update_planned_departure: 'გაყვანის დროის შეცვლა',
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

type Section = 'overview' | 'users' | 'queue' | 'reservations';

type PendingAction = {
  title: string;
  description?: string;
  departure?: string;
  destructive?: boolean;
  requireReason: boolean;
  run: (reason: string, departure: string) => Promise<void>;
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
  const [searchQuery, setSearchQuery] = useState('');
  const [status, setStatus] = useState('');
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const [history, setHistory] = useState<AdminHistoryItem[]>([]);
  const [confirm, setConfirm] = useState<PendingAction | null>(null);
  const [reason, setReason] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [targetPositions, setTargetPositions] = useState<Record<string, number>>({});
  const [durationEdits, setDurationEdits] = useState<Record<string, number>>({});

  const contacts = useQueueContacts(true);
  const contactMap = contactFlagMap(contacts.data);
  const profile = useQuery({
    queryKey: ['my-profile'],
    queryFn: fetchProfile,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });

  const dashboard = useQuery({
    queryKey: ['admin-dashboard'],
    queryFn: fetchAdminDashboard,
    retry: false,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    const timer = window.setTimeout(() => setSearchQuery(search), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const users = useQuery({
    queryKey: ['admin-users', searchQuery, status],
    queryFn: () => fetchAdminUsers(searchQuery, status),
    enabled: section === 'users',
  });

  const refresh = async () => {
    markLocalSync('queue');
    markLocalSync('contacts');
    await queryClient.invalidateQueries({ queryKey: ['admin-dashboard'] });
    await queryClient.invalidateQueries({ queryKey: ['admin-users'] });
    await queryClient.invalidateQueries({ queryKey: ['queue-snapshot'] });
    await queryClient.invalidateQueries({ queryKey: ['queue-contact-flags'] });
    await queryClient.invalidateQueries({ queryKey: reservationQueryKey });
    await refreshAccess();
  };

  useEffect(() => {
    const channel = supabase
      .channel('admin-queue-public-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'queue_public' }, () => {
        if (shouldSkipRealtime('queue')) {
          scheduleSkippedRefresh(() => {
            void queryClient.invalidateQueries({ queryKey: ['admin-dashboard'] });
            void queryClient.invalidateQueries({ queryKey: ['queue-snapshot'] });
            void queryClient.invalidateQueries({ queryKey: ['queue-contact-flags'] });
          });
          return;
        }
        void queryClient.invalidateQueries({ queryKey: ['admin-dashboard'] });
        void queryClient.invalidateQueries({ queryKey: ['queue-snapshot'] });
        if (!shouldSkipRealtime('contacts')) {
          void queryClient.invalidateQueries({ queryKey: ['queue-contact-flags'] });
        }
      })
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [queryClient]);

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
    if (confirm.departure === '') {
      setActionError('მიუთითეთ გაყვანის თარიღი და დრო.');
      return;
    }
    if (confirm.requireReason && reason.trim().length < 3) {
      setActionError('მიუთითეთ მოქმედების მიზეზი, მინიმუმ 3 სიმბოლო.');
      return;
    }
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await confirm.run(reason.trim(), confirm.departure ?? '');
      setConfirm(null);
      setReason('');
      await refresh();
    } catch (error) {
      setActionError(messageFromError(error));
      if ((error as { message?: string })?.message === 'QUEUE_STALE') {
        await queryClient.invalidateQueries({ queryKey: ['admin-dashboard'] });
      }
    } finally {
      setBusy(false);
    }
  }

  function requestReorder(
    entry: { id: string; position: number; displayName: string },
    newPosition: number,
    kind: 'up' | 'down' | 'to',
  ) {
    const revision = dashboard.data?.queueRevision ?? 0;
    const title =
      kind === 'up'
        ? `${entry.displayName} გადავიტანოთ ზემოთ, პოზიციაზე ${newPosition}?`
        : kind === 'down'
          ? `${entry.displayName} გადავიტანოთ ქვემოთ, პოზიციაზე ${newPosition}?`
          : `${entry.displayName} გადავიტანოთ პოზიციაზე ${newPosition}?`;

    setActionSuccess(null);
    setConfirm({
      title,
      requireReason: true,
      run: async (why) => {
        await adminReorderWaiting(entry.id, newPosition, entry.position, revision, why);
        setActionSuccess('რიგის პოზიცია შეიცვალა.');
        setTargetPositions((current) => {
          const next = { ...current };
          delete next[entry.id];
          return next;
        });
      },
    });
  }

  const overview = dashboard.data?.overview;
  const active = dashboard.data?.active;

  return (
    <main className="app-shell admin-shell with-nav">
      <Header />
      <AppNav />
      <h2>ადმინისტრირება</h2>
      {profile.data && !profile.data.phoneE164 ? (
        <p className="banner phone-missing-banner" role="status">
          გთხოვთ, დაამატოთ ტელეფონის ნომერი
          <Link to="/profile">ტელეფონის ნომრის დამატება</Link>
        </p>
      ) : null}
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
        <button type="button" className={section === 'reservations' ? 'active' : ''} onClick={() => setSection('reservations')}>
          ჯავშნების მართვა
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
                  <p>ტელეფონი: {user.phoneE164 || 'არ არის დამატებული'}</p>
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
                  {!user.isAdmin && !user.isSelf ? (
                    <Button
                      variant="danger"
                      onClick={() => {
                        setActionError(null);
                        setActionSuccess(null);
                        setConfirm({
                          title: 'წავშალოთ მომხმარებელი?',
                          description: `${user.email}. ანგარიშთან ერთად სამუდამოდ წაიშლება დატენვის ისტორია და ჯავშნები.`,
                          destructive: true,
                          requireReason: true,
                          run: async (why) => {
                            await adminDeleteUser(user.userId, why);
                            setHistoryFor((current) => (current === user.userId ? null : current));
                            setActionSuccess('მომხმარებლის ანგარიში წაიშალა.');
                          },
                        });
                      }}
                    >
                      მომხმარებლის წაშლა
                    </Button>
                  ) : null}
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

      {section === 'reservations' ? <AdminReservations /> : null}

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
          {active ? (
            <div className="admin-row">
              <div>
                <strong className="driver-name-line">
                  <span>{active.displayName}</span>
                  <CallButton
                    entryId={active.id}
                    driverName={active.displayName}
                    hasPhone={contactMap.get(active.id)?.hasPhone === true}
                    hidden={active.isSelf}
                  />
                </strong>
                <p>
                  დაწყება {formatTime(active.chargingStartedAt)}, გაყვანა{' '}
                  {formatDeparture(active.plannedDepartureAt, active.chargingStartedAt)}
                </p>
              </div>
              <div className="admin-actions">
                <Button
                  variant="secondary"
                  onClick={() => {
                    setActionError(null);
                    setActionSuccess(null);
                    setConfirm({
                      title: 'შევცვალოთ გაყვანის დრო?',
                      description: active.displayName,
                      departure: `${tbilisiDateKey(active.plannedDepartureAt)}T${formatTime(active.plannedDepartureAt)}`,
                      requireReason: true,
                      run: async (why, departure) => {
                        const [date, time] = departure.split('T');
                        if (!date || !time) throw new Error('INVALID_DEPARTURE');
                        await adminUpdatePlannedDeparture(
                          active.id,
                          active.plannedDepartureAt,
                          tbilisiLocalToIso(date, time),
                          why,
                        );
                        setActionSuccess('გაყვანის დრო შეიცვალა.');
                      },
                    });
                  }}
                >
                  გაყვანის დროის შეცვლა
                </Button>
                <Button
                  variant="danger"
                  disabled={terminate.isPending}
                  onClick={() =>
                    setConfirm({
                      title: 'გავათავისუფლოთ მიტოვებული დატენვა?',
                      requireReason: true,
                      run: (why) => terminate.mutateAsync({ id: active.id, why }).then(() => undefined),
                    })
                  }
                >
                  დატენვის გათავისუფლება
                </Button>
              </div>
            </div>
          ) : (
            <p className="empty-state">აქტიური დატენვა არ არის.</p>
          )}

          <h3>მოლოდინის რიგი</h3>
          {dashboard.data.waiting.length === 0 ? (
            <p className="empty-state">რიგი ცარიელია</p>
          ) : (
            <ul className="admin-list">
              {dashboard.data.waiting.map((entry, index, list) => {
                const selected = targetPositions[entry.id] ?? entry.position;
                return (
                  <li key={entry.id} className="admin-row queue-manage-row">
                    <div>
                      <strong>
                        <span className="queue-position-badge" aria-label={`მიმდინარე პოზიცია ${entry.position}`}>
                          {entry.position}
                        </span>
                        {entry.displayName}
                        {entry.isSelf ? ' (თქვენ)' : ''}
                        <CallButton
                          entryId={entry.id}
                          driverName={entry.displayName}
                          hasPhone={contactMap.get(entry.id)?.hasPhone === true}
                          hidden={entry.isSelf}
                        />
                      </strong>
                      <p>მიმდინარე პოზიცია: {entry.position}</p>
                      <p>
                        {formatDateLabel(entry.joinedAt)}, {formatTime(entry.joinedAt)}
                      </p>
                    </div>
                    <div className="queue-reorder">
                      <Button
                        variant="secondary"
                        className="queue-move-btn"
                        aria-label={`${entry.displayName} ზემოთ გადატანა`}
                        disabled={index === 0 || busy}
                        onClick={() => requestReorder(entry, entry.position - 1, 'up')}
                      >
                        <span aria-hidden="true">↑</span>
                      </Button>
                      <Button
                        variant="secondary"
                        className="queue-move-btn"
                        aria-label={`${entry.displayName} ქვემოთ გადატანა`}
                        disabled={index === list.length - 1 || busy}
                        onClick={() => requestReorder(entry, entry.position + 1, 'down')}
                      >
                        <span aria-hidden="true">↓</span>
                      </Button>
                      <label className="queue-position-field" htmlFor={`queue-position-${entry.id}`}>
                        <span>პოზიციაზე გადატანა</span>
                        <select
                          id={`queue-position-${entry.id}`}
                          value={selected}
                          onChange={(event) =>
                            setTargetPositions((current) => ({
                              ...current,
                              [entry.id]: Number(event.target.value),
                            }))
                          }
                        >
                          {list.map((item) => (
                            <option key={item.position} value={item.position}>
                              {item.position}
                            </option>
                          ))}
                        </select>
                      </label>
                      <Button
                        variant="secondary"
                        disabled={busy || selected === entry.position}
                        onClick={() => requestReorder(entry, selected, 'to')}
                      >
                        გადატანა
                      </Button>
                      <div className="admin-duration">
                        <label className="queue-position-field" htmlFor={`duration-${entry.id}`}>
                          <span>სავარაუდო ხანგრძლივობა</span>
                          <select
                            id={`duration-${entry.id}`}
                            value={durationEdits[entry.id] ?? entry.estimatedDurationMinutes ?? 60}
                            onChange={(event) =>
                              setDurationEdits((current) => ({
                                ...current,
                                [entry.id]: Number(event.target.value),
                              }))
                            }
                          >
                            {Array.from({ length: 72 }, (_, index) => (index + 1) * 15).map((minutes) => (
                              <option key={minutes} value={minutes}>
                                {minutes} წთ
                              </option>
                            ))}
                          </select>
                        </label>
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() =>
                            setConfirm({
                              title: 'შევცვალოთ სავარაუდო ხანგრძლივობა?',
                              requireReason: true,
                              run: async (why) => {
                                await adminUpdateEstimatedDuration(
                                  entry.id,
                                  durationEdits[entry.id] ?? entry.estimatedDurationMinutes ?? 60,
                                  why,
                                );
                              },
                            })
                          }
                        >
                          ხანგრძლივობის შეცვლა
                        </Button>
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
                    </div>
                  </li>
                );
              })}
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
                    {entry.details && typeof entry.details === 'object' && !Array.isArray(entry.details) ? (
                      <p>
                        {typeof (entry.details as { previousPosition?: unknown }).previousPosition === 'number'
                          ? `პოზიცია ${(entry.details as { previousPosition: number }).previousPosition} → ${
                              typeof (entry.details as { newPosition?: unknown }).newPosition === 'number'
                                ? (entry.details as { newPosition: number }).newPosition
                                : '—'
                            }`
                          : null}
                      </p>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {actionSuccess ? (
        <p className="form-success" role="status">
          {actionSuccess}
        </p>
      ) : null}

      {actionError && !confirm ? (
        <p className="form-error" role="alert">
          {actionError}
        </p>
      ) : null}

      {confirm ? (
        <div className="dialog-backdrop">
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="admin-confirm-title">
            <h2 id="admin-confirm-title">{confirm.title}</h2>
            {confirm.description ? <p>{confirm.description}</p> : null}
            {confirm.departure !== undefined ? (
              <TextField
                id="admin-planned-departure"
                type="datetime-local"
                label="გაყვანის თარიღი და დრო (თბილისის დროით)"
                value={confirm.departure}
                onChange={(event) => setConfirm({ ...confirm, departure: event.target.value })}
                disabled={busy}
                required
              />
            ) : null}
            {confirm.requireReason ? (
              <TextField
                id="admin-reason"
                label="მიზეზი"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                disabled={busy}
                required
              />
            ) : null}
            {actionError ? (
              <p className="form-error" role="alert">{actionError}</p>
            ) : null}
            <div className="dialog-actions">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setConfirm(null);
                  setReason('');
                  setActionError(null);
                }}
              >
                გაუქმება
              </Button>
              <Button variant={confirm.destructive ? 'danger' : 'primary'} disabled={busy} onClick={() => void runConfirm()}>
                {confirm.destructive ? 'სამუდამოდ წაშლა' : 'დადასტურება'}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}
