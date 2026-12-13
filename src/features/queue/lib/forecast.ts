import { formatDateLabel, formatTime, tbilisiDateKey } from './time';
import { formatEstimatedDuration } from './duration';

export type ForecastReservation = {
  id: string;
  startAt: string;
  endAt: string;
  holdStart: string;
  holdEnd: string;
  status: string;
  ownerEntryId: string | null;
};

export type ForecastWaiting = {
  id: string;
  position: number;
  estimatedDurationMinutes: number | null;
};

export type ForecastActive = {
  id: string;
  plannedDepartureAt: string;
} | null;

export type ForecastEntry = {
  id: string;
  startAt: string | null;
  endAt: string | null;
  uncertain: boolean;
  unknownDuration: boolean;
  overdue: boolean;
  shorterAvailableMinutes: number | null;
  reservationClaim: boolean;
};

export type QueueForecast = {
  entries: ForecastEntry[];
  byId: Record<string, ForecastEntry>;
};

type Block = {
  id: string;
  start: number;
  end: number;
  ownerEntryId: string | null;
  status: string;
};

const MINUTE = 60_000;

function overlaps(start: number, end: number, block: Block): boolean {
  return start < block.end && block.start < end;
}

function occupyingBlocks(reservations: ForecastReservation[], now: number): Block[] {
  return reservations
    .filter((item) => {
      const holdStart = new Date(item.holdStart).getTime();
      const holdEnd = new Date(item.holdEnd).getTime();
      return (
        (item.status === 'confirmed' || item.status === 'blocked' || item.status === 'active') &&
        holdEnd > holdStart &&
        holdEnd > now
      );
    })
    .map((item) => ({
      id: item.id,
      start: new Date(item.holdStart).getTime(),
      end: new Date(item.holdEnd).getTime(),
      ownerEntryId: item.ownerEntryId,
      status: item.status,
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

function placeSession(
  cursor: number,
  durationMs: number,
  blocks: Block[],
  ignoreOwnerId: string | null,
): { start: number; end: number; shorterAvailableMinutes: number | null } {
  let start = cursor;
  let shorter: number | null = null;

  for (let guard = 0; guard < 80; guard += 1) {
    const relevant = blocks.filter((block) => !(ignoreOwnerId && block.ownerEntryId === ignoreOwnerId && block.status === 'active'));
    const inside = relevant.find((block) => block.start <= start && start < block.end);
    if (inside) {
      start = inside.end;
      continue;
    }

    const end = start + durationMs;
    const hit = relevant.find((block) => overlaps(start, end, block));
    if (!hit) {
      return { start, end, shorterAvailableMinutes: shorter };
    }

    const available = hit.start - start;
    if (available >= durationMs) {
      return { start, end, shorterAvailableMinutes: shorter };
    }
    if (available >= 15 * MINUTE && shorter === null) {
      shorter = Math.floor(available / MINUTE);
    }
    start = hit.end;
  }

  return { start, end: start + durationMs, shorterAvailableMinutes: shorter };
}

function uncertainEntry(id: string, unknownDuration: boolean, overdue: boolean): ForecastEntry {
  return {
    id,
    startAt: null,
    endAt: null,
    uncertain: true,
    unknownDuration,
    overdue,
    shorterAvailableMinutes: null,
    reservationClaim: false,
  };
}

export function forecastQueue(input: {
  serverNow: string;
  active: ForecastActive;
  waiting: ForecastWaiting[];
  reservations: ForecastReservation[];
}): QueueForecast {
  const now = new Date(input.serverNow).getTime();
  const blocks = occupyingBlocks(input.reservations, now);
  const byId: Record<string, ForecastEntry> = {};
  const remaining = input.waiting.map((item) => ({ ...item }));

  let cursor = now;
  let overdue = false;
  let uncertain = false;

  if (input.active) {
    const departure = new Date(input.active.plannedDepartureAt).getTime();
    if (departure <= now) {
      overdue = true;
      uncertain = true;
    } else {
      cursor = Math.max(now, departure);
    }
    const activeBlock = blocks.find((block) => block.status === 'active' && block.ownerEntryId === input.active?.id);
    if (activeBlock) {
      activeBlock.end = Math.min(activeBlock.end, Math.max(departure, now));
      if (activeBlock.end <= activeBlock.start) {
        activeBlock.end = activeBlock.start;
      }
    }
  }

  const liveBlocks = () => blocks.filter((block) => block.end > block.start && block.end > now);

  let guard = 0;
  while (remaining.length > 0 && guard < 200) {
    guard += 1;

    if (uncertain) {
      const driver = remaining.shift()!;
      byId[driver.id] = uncertainEntry(driver.id, driver.estimatedDurationMinutes == null, overdue);
      continue;
    }

    const nextClaim = liveBlocks()
      .filter(
        (block) =>
          block.ownerEntryId &&
          remaining.some((item) => item.id === block.ownerEntryId) &&
          block.status !== 'active' &&
          block.end > cursor,
      )
      .sort((a, b) => a.start - b.start)[0];

    const driver = remaining[0]!;
    if (driver.estimatedDurationMinutes == null) {
      byId[driver.id] = uncertainEntry(driver.id, true, false);
      remaining.shift();
      uncertain = true;
      continue;
    }

    const placed = placeSession(cursor, driver.estimatedDurationMinutes * MINUTE, liveBlocks(), driver.id);

    if (nextClaim && nextClaim.ownerEntryId && nextClaim.start <= placed.start) {
      const ownerIndex = remaining.findIndex((item) => item.id === nextClaim.ownerEntryId);
      if (ownerIndex >= 0) {
        const owner = remaining[ownerIndex]!;
        const claimStart = Math.max(nextClaim.start, now);
        const durationMs = (owner.estimatedDurationMinutes ?? 0) * MINUTE;
        const claimEnd =
          owner.estimatedDurationMinutes == null
            ? nextClaim.end
            : Math.min(nextClaim.end, claimStart + Math.max(durationMs, 15 * MINUTE));
        byId[owner.id] =
          owner.estimatedDurationMinutes == null
            ? uncertainEntry(owner.id, true, false)
            : {
                id: owner.id,
                startAt: new Date(claimStart).toISOString(),
                endAt: new Date(Math.max(claimEnd, claimStart + MINUTE)).toISOString(),
                uncertain: false,
                unknownDuration: false,
                overdue: false,
                shorterAvailableMinutes: null,
                reservationClaim: true,
              };
        remaining.splice(ownerIndex, 1);
        cursor = Math.max(cursor, nextClaim.end);
        if (owner.estimatedDurationMinutes == null) uncertain = true;
        continue;
      }
    }

    remaining.shift();
    byId[driver.id] = {
      id: driver.id,
      startAt: new Date(placed.start).toISOString(),
      endAt: new Date(placed.end).toISOString(),
      uncertain: false,
      unknownDuration: false,
      overdue: false,
      shorterAvailableMinutes: placed.shorterAvailableMinutes,
      reservationClaim: false,
    };
    cursor = placed.end;
  }

  const entries = input.waiting.map((item) => byId[item.id] ?? uncertainEntry(item.id, item.estimatedDurationMinutes == null, overdue));
  return { entries, byId };
}

function dayLabel(value: string, now: string): string {
  const valueKey = tbilisiDateKey(value);
  const todayKey = tbilisiDateKey(now);
  if (valueKey === todayKey) return 'დღეს';
  const tomorrow = new Date(new Date(`${todayKey}T12:00:00+04:00`).getTime() + 24 * 60 * 60 * 1000);
  if (valueKey === tbilisiDateKey(tomorrow)) return 'ხვალ';
  return formatDateLabel(value);
}

export function formatForecastRange(startAt: string, endAt: string, now: string): string {
  const startDay = dayLabel(startAt, now);
  const endDay = dayLabel(endAt, now);
  const startTime = formatTime(startAt);
  const endTime = formatTime(endAt);
  const crossesMidnight = tbilisiDateKey(startAt) !== tbilisiDateKey(endAt);
  if (crossesMidnight) {
    return `${startDay}, ${startTime} – ${endDay}, ${endTime}`;
  }
  return `${startDay}, ${startTime}–${endTime}`;
}

export function formatForecastStart(startAt: string, now: string): string {
  return `${dayLabel(startAt, now)}, ${formatTime(startAt)}`;
}

export function forecastRowText(
  durationMinutes: number | null,
  forecast: ForecastEntry | undefined,
  now: string,
): string {
  if (!forecast || forecast.unknownDuration || durationMinutes == null) {
    return 'ხანგრძლივობა უცნობია';
  }
  const duration = formatEstimatedDuration(durationMinutes);
  if (forecast.uncertain || !forecast.startAt || !forecast.endAt) {
    return `${duration} · დრო დასაზუსტებელია`;
  }
  const range = formatForecastRange(forecast.startAt, forecast.endAt, now);
  if (forecast.shorterAvailableMinutes && forecast.shorterAvailableMinutes >= 15) {
    return `${duration} · ${range} · ${formatEstimatedDuration(forecast.shorterAvailableMinutes)} თავისუფალი`;
  }
  return `${duration} · ${range}`;
}
