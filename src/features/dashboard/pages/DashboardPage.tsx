import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Header } from '../../queue/components/Header';
import { AppNav } from '../../../shared/ui/AppNav';
import { Button } from '../../../shared/ui/Button';
import { messageFromError } from '../../queue/lib/errors';
import { formatDateLabel, formatTime } from '../../queue/lib/time';
import { fetchDashboard, fetchHistory } from '../api/dashboardApi';
import { useQueueSnapshot } from '../../queue/hooks/useQueueSnapshot';

const MONTHS = [
  'იანვარი',
  'თებერვალი',
  'მარტი',
  'აპრილი',
  'მაისი',
  'ივნისი',
  'ივლისი',
  'აგვისტო',
  'სექტემბერი',
  'ოქტომბერი',
  'ნოემბერი',
  'დეკემბერი',
];

function tbilisiNow(): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tbilisi',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date());
  return {
    year: Number(parts.find((part) => part.type === 'year')?.value ?? '2026'),
    month: Number(parts.find((part) => part.type === 'month')?.value ?? '1'),
  };
}

function formatHoursMinutes(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  return `${hours} სთ ${minutes.toString().padStart(2, '0')} წთ`;
}

function statusLabel(status: string): string {
  if (status === 'driver_finished') return 'მძღოლმა დაასრულა';
  if (status === 'admin_terminated') return 'ადმინისტრატორმა შეწყვიტა';
  return 'დასრულებული';
}

function monthOptions(): Array<{ year: number; month: number; label: string }> {
  const now = tbilisiNow();
  const options = [];
  let year = now.year;
  let month = now.month;
  for (let index = 0; index < 24; index += 1) {
    options.push({ year, month, label: `${MONTHS[month - 1]} ${year}` });
    month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
  }
  return options;
}

export function DashboardPage() {
  const initial = tbilisiNow();
  const [year, setYear] = useState(initial.year);
  const [month, setMonth] = useState(initial.month);
  const [page, setPage] = useState(1);
  const options = useMemo(() => monthOptions(), []);
  useQueueSnapshot();

  const dashboard = useQuery({
    queryKey: ['my-dashboard', year, month],
    queryFn: () => fetchDashboard(year, month),
  });
  const history = useQuery({
    queryKey: ['my-history', year, month, page],
    queryFn: () => fetchHistory(year, month, page),
  });

  const maxDuration = Math.max(1, ...(dashboard.data?.chart.map((point) => point.durationSeconds) ?? [1]));
  const pageCount = Math.max(1, Math.ceil((history.data?.total ?? 0) / (history.data?.pageSize ?? 10)));

  return (
    <main className="app-shell with-nav">
      <Header />
      <AppNav />
      <h2>პირადი სტატისტიკა</h2>

      <label className="field" htmlFor="month-select">
        <span>თვე</span>
        <select
          id="month-select"
          value={`${year}-${month}`}
          onChange={(event) => {
            const [nextYear, nextMonth] = event.target.value.split('-').map(Number);
            setYear(nextYear ?? initial.year);
            setMonth(nextMonth ?? initial.month);
            setPage(1);
          }}
        >
          {options.map((option) => (
            <option key={`${option.year}-${option.month}`} value={`${option.year}-${option.month}`}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      {dashboard.isLoading ? <p className="loading-state">იტვირთება...</p> : null}
      {dashboard.error ? (
        <p className="form-error" role="alert">
          {messageFromError(dashboard.error)}
        </p>
      ) : null}

      {dashboard.data ? (
        <>
          <section className="profile-card">
            <p>
              <strong>
                {dashboard.data.firstName} {dashboard.data.lastName}
              </strong>
            </p>
            <p>{dashboard.data.email}</p>
            <p>ავტომობილი: {dashboard.data.vehiclePlate}</p>
            <p>
              მიმდინარე მდგომარეობა:{' '}
              {dashboard.data.queue?.status === 'waiting'
                ? `რიგში ${dashboard.data.queue.position ?? ''}`.trim()
                : dashboard.data.queue?.status === 'charging'
                  ? 'ახლა იტენება'
                  : 'რიგში არ დგახართ'}
            </p>
          </section>

          {dashboard.data.ongoing ? (
            <section className="status-card compact-status">
              <p className="status-kicker">მიმდინარე დატენვა</p>
              <p>
                დაწყება:{' '}
                {dashboard.data.ongoing.chargingStartedAt
                  ? `${formatDateLabel(dashboard.data.ongoing.chargingStartedAt)}, ${formatTime(dashboard.data.ongoing.chargingStartedAt)}`
                  : '—'}
              </p>
              <p>გასული დრო: {formatHoursMinutes(dashboard.data.ongoing.elapsedSeconds ?? 0)}</p>
              <p className="privacy-note">მიმდინარე სესია დასრულებულ სტატისტიკაში არ შედის.</p>
            </section>
          ) : null}

          <section className="stats-grid" aria-label="თვის სტატისტიკა">
            <article>
              <span>დასრულებული სესიები ამ თვეში</span>
              <strong>{dashboard.data.completedSessions}</strong>
            </article>
            <article>
              <span>დატენვის ხანგრძლივობა ამ თვეში</span>
              <strong>{formatHoursMinutes(dashboard.data.durationSeconds)}</strong>
            </article>
            <article>
              <span>საშუალო ხანგრძლივობა</span>
              <strong>
                {dashboard.data.completedSessions > 0
                  ? formatHoursMinutes(dashboard.data.averageDurationSeconds)
                  : '—'}
              </strong>
            </article>
            <article>
              <span>სულ დასრულებული სესიები</span>
              <strong>{dashboard.data.lifetimeCompletedSessions}</strong>
            </article>
            <article>
              <span>სულ დატენვის ხანგრძლივობა</span>
              <strong>{formatHoursMinutes(dashboard.data.lifetimeDurationSeconds)}</strong>
            </article>
          </section>

          <p className="privacy-note">
            დატენვის ხანგრძლივობა ითვლება ხელით ჩაწერილი დაწყებისა და დასრულების დროით. ელექტროენერგიის
            მოხმარება, კილოვატსაათი და ბატარეის პროცენტი არ ითვლება, რადგან დამტენის ტელემეტრია არ არის.
          </p>

          <section className="chart-card" aria-label="თვის აქტივობა">
            <h3>თვის აქტივობა</h3>
            <p className="privacy-note">სვეტები აჩვენებს დატენვის ხანგრძლივობას, რიცხვი კი დასრულებულ სესიებს.</p>
            {dashboard.data.detailAvailable ? (
              <div className="month-chart">
                {dashboard.data.chart.map((point) => (
                  <div key={point.date} className="chart-bar" title={`${point.date}: ${point.sessions}`}>
                    <span
                      style={{ height: `${Math.round((point.durationSeconds / maxDuration) * 100)}%` }}
                    />
                    <small>{point.sessions > 0 ? point.sessions : ''}</small>
                  </div>
                ))}
              </div>
            ) : (
              <p className="empty-state">ამ თვის დეტალური აქტივობა აღარ ინახება. ნაჩვენებია თვის ჯამური მონაცემები.</p>
            )}
            <p className="chart-legend">დატენვის სიხშირე და ჩაწერილი ხანგრძლივობა</p>
          </section>
        </>
      ) : null}

      <section className="history-section">
        <h3>დატენვის ისტორია</h3>
        {history.isLoading ? <p className="loading-state">იტვირთება...</p> : null}
        {history.error ? (
          <p className="form-error" role="alert">
            {messageFromError(history.error)}
          </p>
        ) : null}
        {history.data && history.data.items.length === 0 ? (
          <p className="empty-state">„ამ თვეში დატენვის ისტორია არ გაქვთ.“</p>
        ) : null}
        {history.data && history.data.items.length > 0 ? (
          <ul className="history-list">
            {history.data.items.map((item) => (
              <li key={item.id} className="history-item">
                <strong>{formatDateLabel(item.chargingStartedAt)}</strong>
                <span>დაწყება: {formatTime(item.chargingStartedAt)}</span>
                <span>
                  დაგეგმილი გაყვანა:{' '}
                  {item.plannedDepartureAt ? formatTime(item.plannedDepartureAt) : '—'}
                </span>
                <span>
                  დასრულება: {formatDateLabel(item.chargingEndedAt)}, {formatTime(item.chargingEndedAt)}
                </span>
                <span>ხანგრძლივობა: {formatHoursMinutes(item.durationSeconds)}</span>
                <span>{statusLabel(item.completionStatus)}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {history.data && history.data.total > history.data.pageSize ? (
          <div className="pager">
            <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>
              წინა
            </Button>
            <span>
              {page} / {pageCount}
            </span>
            <Button
              variant="secondary"
              disabled={page >= pageCount}
              onClick={() => setPage((value) => value + 1)}
            >
              შემდეგი
            </Button>
          </div>
        ) : null}
      </section>
    </main>
  );
}
