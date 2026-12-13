import type { QueueSnapshot } from '../model/types';
import { initials } from '../lib/time';
import { CallButton } from './CallButton';

type QueueListProps = {
  snapshot: QueueSnapshot;
  contacts: Map<string, { hasPhone: boolean; isSelf: boolean }>;
};

export function QueueList({ snapshot, contacts }: QueueListProps) {
  return (
    <section className="queue-panel" aria-labelledby="queue-heading">
      <h2 id="queue-heading">რიგში შემდეგი</h2>
      {snapshot.waiting.length === 0 ? (
        <p className="empty-state">რიგი ცარიელია</p>
      ) : (
        <ol className="queue-list">
          {snapshot.waiting.map((driver) => {
            const mine = snapshot.me?.id === driver.id;
            const contact = contacts.get(driver.id);
            return (
              <li key={driver.id} className={`queue-item ${mine ? 'is-mine' : ''}`}>
                <span className="queue-position">{driver.position}</span>
                <span className="queue-rule" aria-hidden="true" />
                <span className="avatar" aria-hidden="true">
                  {initials(driver.firstName, driver.lastName)}
                </span>
                <span className="queue-name">
                  <span className="queue-name-text">
                    {driver.firstName} {driver.lastName}
                    {mine ? <small>თქვენი ადგილი</small> : null}
                  </span>
                  <span className="queue-call">
                    <CallButton
                      entryId={driver.id}
                      driverName={`${driver.firstName} ${driver.lastName}`}
                      hasPhone={contact?.hasPhone === true}
                      hidden={mine || contact?.isSelf === true}
                    />
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
