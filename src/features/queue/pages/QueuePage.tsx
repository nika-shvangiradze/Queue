import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AppNav } from '../../../shared/ui/AppNav';
import { useAuth } from '../../auth/useAuth';
import { Button } from '../../../shared/ui/Button';
import { isSupabaseConfigured } from '../../../shared/lib/supabase';
import { messageFromError } from '../lib/errors';
import { useQueueActions } from '../hooks/useQueueActions';
import { useQueueSnapshot } from '../hooks/useQueueSnapshot';
import { contactFlagMap, useQueueContacts } from '../hooks/useQueueContacts';
import { fetchProfile } from '../../dashboard/api/dashboardApi';
import { DepartureDialog } from '../components/DepartureDialog';
import { Header } from '../components/Header';
import { JoinForm } from '../components/JoinForm';
import { QueueList } from '../components/QueueList';
import { StatusCard } from '../components/StatusCard';
import { fetchAllowedEndTime, fetchNextReservation } from '../../reservations/api/reservationApi';
import { reservationQueryKey, useReservationSync } from '../../reservations/hooks/useReservationSync';
import { fetchQueueForecastContext } from '../api/queueApi';
import { forecastQueue } from '../lib/forecast';
import { useNow } from '../hooks/useNow';

export function QueuePage() {
  const { isRegistered, access } = useAuth();
  useReservationSync();
  const nowMs = useNow(30_000);
  const { snapshot, dataUpdatedAt, isLoading, error, connected, stale, writeSnapshot, refetch } =
    useQueueSnapshot();
  const actions = useQueueActions(writeSnapshot);
  const membershipKey = useMemo(() => {
    if (!snapshot) return '';
    return [snapshot.active?.id ?? '', ...snapshot.waiting.map((item) => item.id)].join(',');
  }, [snapshot]);
  const approved = access?.isAdmin === true || access?.approvalStatus === 'approved';
  const contacts = useQueueContacts(approved, membershipKey);
  const contactMap = contactFlagMap(contacts.data);
  const profile = useQuery({
    queryKey: ['my-profile'],
    queryFn: fetchProfile,
    enabled: approved,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
  const [dialogOpen, setDialogOpen] = useState(false);
  const allowedEnd = useQuery({
    queryKey: [...reservationQueryKey, 'allowed-end'],
    queryFn: fetchAllowedEndTime,
    enabled: approved && dialogOpen,
    staleTime: 10_000,
    refetchOnWindowFocus: false,
  });
  const forecastContext = useQuery({
    queryKey: [...reservationQueryKey, 'forecast-context'],
    queryFn: fetchQueueForecastContext,
    enabled: approved,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });
  const forecast = useMemo(() => {
    if (!snapshot) return null;
    const elapsed = Math.max(0, nowMs - dataUpdatedAt);
    const effectiveNow = new Date(new Date(snapshot.serverNow).getTime() + elapsed).toISOString();
    return forecastQueue({
      serverNow: effectiveNow,
      active: snapshot.active
        ? { id: snapshot.active.id, plannedDepartureAt: snapshot.active.plannedDepartureAt }
        : null,
      waiting: snapshot.waiting.map((item) => ({
        id: item.id,
        position: item.position,
        estimatedDurationMinutes: item.estimatedDurationMinutes,
      })),
      reservations: forecastContext.data?.reservations ?? [],
    });
  }, [snapshot, forecastContext.data, nowMs, dataUpdatedAt]);
  const nextReservation = useQuery({
    queryKey: [...reservationQueryKey, 'next'],
    queryFn: fetchNextReservation,
    enabled: approved,
    staleTime: 15_000,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  });
  const [firstHistory, setFirstHistory] = useState<{ current: string | null; previous: string | null }>({
    current: null,
    previous: null,
  });

  const firstDriver = snapshot?.waiting[0] ?? null;
  const firstId = firstDriver?.id ?? null;
  if (snapshot && firstId !== firstHistory.current) {
    setFirstHistory({ current: firstId, previous: firstHistory.current });
  }

  const isMyTurn =
    snapshot?.me?.status === 'waiting' && snapshot.me.position === 1 && snapshot.active === null;
  const turnNotice = isMyTurn
    ? 'შენი რიგია'
    : firstHistory.previous &&
        firstDriver &&
        firstHistory.previous !== firstDriver.id &&
        snapshot?.active === null
      ? `რიგი შეიცვალა. ახლა რიგი არის: ${firstDriver.firstName} ${firstDriver.lastName}`
      : null;

  if (!isSupabaseConfigured) {
    return (
      <main className="app-shell">
        <Header />
        <p className="form-error" role="alert">
          აპლიკაციის კონფიგურაცია არასრულია.
        </p>
      </main>
    );
  }

  const me = snapshot?.me;
  const isFirst = me?.status === 'waiting' && me.position === 1 && snapshot?.active === null;
  const canJoin = !me && approved && access?.profileComplete === true;

  return (
    <main className="app-shell with-nav">
      <Header />
      <AppNav />

      {!connected || stale ? (
        <p className="banner" role="status">
          კავშირი არასტაბილურია. მონაცემები შეიძლება მოძველებული იყოს.
          <button type="button" className="text-button" onClick={() => void refetch()}>
            განახლება
          </button>
        </p>
      ) : null}

      {profile.data && !profile.data.phoneE164 ? (
        <p className="banner phone-missing-banner" role="status">
          გთხოვთ, დაამატოთ ტელეფონის ნომერი
          <Link to="/profile">ტელეფონის ნომრის დამატება</Link>
        </p>
      ) : null}

      {turnNotice ? (
        <p className="banner turn-banner" role="status">
          {turnNotice}
        </p>
      ) : null}

      {isLoading ? <p className="loading-state">იტვირთება...</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          {messageFromError(error)}
        </p>
      ) : null}

      {snapshot ? (
        <div className="board">
          <StatusCard snapshot={snapshot} fetchedAt={dataUpdatedAt} contacts={contactMap} />
          <div className="queue-column">
            <QueueList
              snapshot={snapshot}
              contacts={contactMap}
              forecast={forecast}
              pending={actions.pending}
              onUpdateDuration={
                me?.status === 'waiting'
                  ? async (minutes) => {
                      await actions.updateDuration.mutateAsync(minutes);
                    }
                  : undefined
              }
            />

            {me ? (
              <p className="session-note">
                თქვენ ხართ {me.firstName} {me.lastName}
                {me.status === 'waiting' && me.position ? `, რიგში ${me.position}` : ''}
                {me.status === 'charging' ? ', ახლა იტენებით' : ''}.
              </p>
            ) : null}

            {isFirst && nextReservation.data?.windowActive !== true ? (
              <Button
                className="primary-action"
                disabled={actions.pending}
                onClick={() => setDialogOpen(true)}
              >
                <span>დავდექი</span>
                <span aria-hidden="true">→</span>
              </Button>
            ) : null}

            {me?.status === 'charging' ? (
              <Button
                className="primary-action"
                disabled={actions.pending}
                onClick={() => actions.finish.mutate()}
              >
                <span>{actions.pending ? 'იგზავნება...' : 'გავათავისუფლე'}</span>
                <span aria-hidden="true">→</span>
              </Button>
            ) : null}

            {me?.status === 'waiting' ? (
              <Button
                variant="secondary"
                className="secondary-action"
                disabled={actions.pending}
                onClick={() => actions.leave.mutate()}
              >
                რიგიდან ამოწერა
              </Button>
            ) : null}

            {isRegistered && approved && access && !access.profileComplete ? (
              <p className="banner" role="status">
                რიგში ჩასადგომად შეავსეთ სახელი, გვარი და ავტომობილის ნომერი.{' '}
                <Link to="/profile">პროფილის შევსება</Link>
              </p>
            ) : null}

            {canJoin && isRegistered ? (
              <JoinForm
                pending={actions.pending}
                onJoin={async (minutes) => {
                  await actions.join.mutateAsync(minutes);
                }}
              />
            ) : null}

            {actions.errorMessage ? (
              <p className="form-error" role="alert">
                {actions.errorMessage}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {dialogOpen ? (
        <DepartureDialog
          pending={actions.pending}
          latestAllowedDeparture={allowedEnd.data?.latestAllowedDeparture ?? null}
          onCancel={() => setDialogOpen(false)}
          onConfirm={async (iso) => {
            await actions.start.mutateAsync(iso);
            setDialogOpen(false);
          }}
        />
      ) : null}
    </main>
  );
}
