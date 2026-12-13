import type { QueueSnapshot } from '../model/types';
import {
  formatDateLabel,
  formatDuration,
  formatTime,
  isNextCalendarDay,
  secondsBetween,
} from '../lib/time';
import { useNow } from '../hooks/useNow';
import { CallButton } from './CallButton';

type StatusCardProps = {
  snapshot: QueueSnapshot;
  fetchedAt: number;
  contacts: Map<string, { hasPhone: boolean; isSelf: boolean }>;
};

function stateLabel(snapshot: QueueSnapshot, overdue: boolean): string {
  const mineIsFirst =
    snapshot.me?.status === 'waiting' &&
    snapshot.me.position === 1 &&
    snapshot.active === null;

  if (mineIsFirst) return 'შენი რიგია';
  if (overdue) return 'დრო გადაცილებულია';

  switch (snapshot.chargerState) {
    case 'free':
      return 'დამტენი თავისუფალია';
    case 'waiting':
      return 'ველოდებით შემდეგ მძღოლს';
    case 'overdue':
      return 'დრო გადაცილებულია';
    case 'charging':
      return 'ახლა იტენება';
  }
}

export function StatusCard({ snapshot, fetchedAt, contacts }: StatusCardProps) {
  const nowMs = useNow();
  const serverNow = new Date(snapshot.serverNow).getTime() + Math.max(0, nowMs - fetchedAt);
  const active = snapshot.active;
  const nextDriver = snapshot.waiting[0];
  const overdue =
    active !== null && serverNow >= new Date(active.plannedDepartureAt).getTime();

  let progress = 0;
  if (active) {
    const total = secondsBetween(active.plannedDepartureAt, active.chargingStartedAt);
    const elapsed = secondsBetween(new Date(serverNow).toISOString(), active.chargingStartedAt);
    progress = total > 0 ? Math.min(1, Math.max(0, elapsed / total)) : 1;
  }

  return (
    <section className={`status-card ${overdue ? 'is-overdue' : ''}`} aria-live="polite">
      <div className="status-copy">
        <p className="status-kicker">
          <span className="status-dot" aria-hidden="true" />
          {stateLabel(snapshot, overdue)}
        </p>

        {active ? (
          <>
            <h2 className="driver-name">
              <span className="driver-name-line">
                <span>
                  {active.firstName} {active.lastName}
                </span>
                <CallButton
                  entryId={active.id}
                  driverName={`${active.firstName} ${active.lastName}`}
                  hasPhone={contacts.get(active.id)?.hasPhone === true}
                  hidden={snapshot.me?.id === active.id || contacts.get(active.id)?.isSelf === true}
                  tone="dark"
                />
              </span>
            </h2>
            <div className="time-grid">
              <div>
                <span>დაწყება</span>
                <strong>{formatTime(active.chargingStartedAt)}</strong>
              </div>
              <div className="time-divider" aria-hidden="true" />
              <div>
                <span>გაყვანა</span>
                <strong
                  className={`lime ${
                    isNextCalendarDay(active.plannedDepartureAt, active.chargingStartedAt) ? 'has-date' : ''
                  }`}
                >
                  {isNextCalendarDay(active.plannedDepartureAt, active.chargingStartedAt) ? (
                    <small>{formatDateLabel(active.plannedDepartureAt)}</small>
                  ) : null}
                  {formatTime(active.plannedDepartureAt)}
                </strong>
              </div>
            </div>
            <dl className="session-metrics">
              <div>
                <dt>გასული დრო</dt>
                <dd>{formatDuration(secondsBetween(new Date(serverNow).toISOString(), active.chargingStartedAt))}</dd>
              </div>
              <div>
                <dt>{overdue ? 'გადაცილებული დრო' : 'დარჩენილი დრო'}</dt>
                <dd>
                  {overdue
                    ? formatDuration(secondsBetween(new Date(serverNow).toISOString(), active.plannedDepartureAt))
                    : formatDuration(secondsBetween(active.plannedDepartureAt, new Date(serverNow).toISOString()))}
                </dd>
              </div>
            </dl>
            {overdue ? <p className="overdue-note">გაყვანის დრო გავიდა. დამტენი დაკავებული რჩება, სანამ მძღოლი არ გაათავისუფლებს.</p> : null}
            <div className="progress" aria-hidden="true">
              <span style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
          </>
        ) : (
          <>
            <h2 className="driver-name">
              {snapshot.chargerState === 'free' ? 'დამტენი თავისუფალია' : 'ველოდებით შემდეგ მძღოლს'}
            </h2>
            {nextDriver ? (
              <p className="next-driver">
                შემდეგი მძღოლი: {nextDriver.firstName} {nextDriver.lastName}
              </p>
            ) : (
              <p className="next-driver">ახლა რიგში არავინ დგას.</p>
            )}
          </>
        )}
      </div>
      <div className="charger-art" aria-hidden="true">
        <svg viewBox="0 0 180 220">
          <rect x="78" y="18" width="70" height="120" rx="16" fill="#163526" />
          <rect x="92" y="34" width="42" height="54" rx="8" fill="#0b1d14" />
          <path d="M102 88 C102 118, 132 118, 132 150" stroke="#c8f25a" strokeWidth="8" fill="none" strokeLinecap="round" />
          <circle cx="113" cy="58" r="8" fill="#c8f25a" />
          <path d="M28 168 C48 132, 92 126, 150 148 L162 196 H18 Z" fill="#1b4330" />
          <circle cx="52" cy="176" r="16" fill="#0d2118" />
          <circle cx="128" cy="176" r="16" fill="#0d2118" />
          <rect x="118" y="96" width="28" height="46" rx="8" fill="#204c36" stroke="#c8f25a" strokeWidth="3" />
        </svg>
      </div>
    </section>
  );
}
