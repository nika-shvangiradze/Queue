import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AppNav } from '../../../shared/ui/AppNav';
import { useAuth } from '../../auth/useAuth';
import { Button } from '../../../shared/ui/Button';
import { isSupabaseConfigured } from '../../../shared/lib/supabase';
import { messageFromError } from '../lib/errors';
import { useNow } from '../hooks/useNow';
import { useQueueActions } from '../hooks/useQueueActions';
import { useQueueSnapshot } from '../hooks/useQueueSnapshot';
import { contactFlagMap, useQueueContacts } from '../hooks/useQueueContacts';
import { fetchProfile } from '../../dashboard/api/dashboardApi';
import { DepartureDialog } from '../components/DepartureDialog';
import { Header } from '../components/Header';
import { JoinForm } from '../components/JoinForm';
import { QueueList } from '../components/QueueList';
import { StatusCard } from '../components/StatusCard';

export function QueuePage() {
  const nowMs = useNow();
  const { isRegistered, access } = useAuth();
  const { snapshot, dataUpdatedAt, isLoading, error, connected, stale, writeSnapshot, refetch } =
    useQueueSnapshot();
  const actions = useQueueActions(writeSnapshot);
  const contacts = useQueueContacts(access?.isAdmin === true || access?.approvalStatus === 'approved');
  const contactMap = contactFlagMap(contacts.data);
  const profile = useQuery({
    queryKey: ['my-profile'],
    queryFn: fetchProfile,
    enabled: access?.isAdmin === true || access?.approvalStatus === 'approved',
    refetchOnWindowFocus: true,
  });
  const [dialogOpen, setDialogOpen] = useState(false);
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
  const approved = access?.approvalStatus === 'approved';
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
          <StatusCard snapshot={snapshot} nowMs={nowMs} fetchedAt={dataUpdatedAt} contacts={contactMap} />
          <div className="queue-column">
            <QueueList snapshot={snapshot} contacts={contactMap} />

            {me ? (
              <p className="session-note">
                თქვენ ხართ {me.firstName} {me.lastName}
                {me.status === 'waiting' && me.position ? `, რიგში ${me.position}` : ''}
                {me.status === 'charging' ? ', ახლა იტენებით' : ''}.
              </p>
            ) : null}

            {isFirst ? (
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
                onJoin={async () => {
                  await actions.join.mutateAsync();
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
