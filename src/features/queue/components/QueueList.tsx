import { useState } from 'react';
import type { QueueSnapshot } from '../model/types';
import { initials } from '../lib/time';
import { forecastRowText, type ForecastEntry, type QueueForecast } from '../lib/forecast';
import { CallButton } from './CallButton';
import { DurationDialog } from './DurationDialog';

type QueueListProps = {
  snapshot: QueueSnapshot;
  contacts: Map<string, { hasPhone: boolean; isSelf: boolean }>;
  forecast: QueueForecast | null;
  pending?: boolean;
  onUpdateDuration?: (minutes: number) => Promise<void>;
};

export function QueueList({ snapshot, contacts, forecast, pending = false, onUpdateDuration }: QueueListProps) {
  const [editing, setEditing] = useState(false);
  const mine = snapshot.waiting.find((driver) => driver.id === snapshot.me?.id) ?? null;

  return (
    <section className="queue-panel" aria-labelledby="queue-heading">
      <h2 id="queue-heading">რიგში შემდეგი</h2>
      {snapshot.waiting.length === 0 ? (
        <p className="empty-state">რიგი ცარიელია</p>
      ) : (
        <ol className="queue-list">
          {snapshot.waiting.map((driver) => {
            const isMine = snapshot.me?.id === driver.id;
            const contact = contacts.get(driver.id);
            const item: ForecastEntry | undefined = forecast?.byId[driver.id];
            return (
              <li key={driver.id} className={`queue-item ${isMine ? 'is-mine' : ''}`}>
                <span className="queue-position">{driver.position}</span>
                <span className="queue-rule" aria-hidden="true" />
                <span className="avatar" aria-hidden="true">
                  {initials(driver.firstName, driver.lastName)}
                </span>
                <span className="queue-name">
                  <span className="queue-name-text">
                    <span className="queue-name-line">
                      {driver.firstName} {driver.lastName}
                    </span>
                    <span className="queue-forecast">
                      {forecastRowText(driver.estimatedDurationMinutes, item, snapshot.serverNow)}
                    </span>
                  </span>
                  {isMine || contact?.isSelf === true ? null : (
                    <span className="queue-call">
                      <CallButton
                        entryId={driver.id}
                        driverName={`${driver.firstName} ${driver.lastName}`}
                        hasPhone={contact?.hasPhone === true}
                      />
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {mine && onUpdateDuration ? (
        <button
          type="button"
          className="text-button duration-change"
          disabled={pending}
          onClick={() => setEditing(true)}
        >
          ხანგრძლივობის შეცვლა
        </button>
      ) : null}
      {editing && mine && onUpdateDuration ? (
        <DurationDialog
          pending={pending}
          title="ხანგრძლივობის შეცვლა"
          confirmLabel="ხანგრძლივობის შეცვლა"
          initialMinutes={mine.estimatedDurationMinutes}
          onCancel={() => setEditing(false)}
          onConfirm={async (minutes) => {
            await onUpdateDuration(minutes);
            setEditing(false);
          }}
        />
      ) : null}
    </section>
  );
}
