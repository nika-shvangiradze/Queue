import { RESERVATION_RULES } from '../rules';

const TIME_ZONE = RESERVATION_RULES.timezone;

function tbilisiClock(now: Date): { year: number; month: number; day: number; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  const read = (type: Intl.DateTimeFormatPartTypes): number => {
    const part = parts.find((item) => item.type === type);
    return Number(part?.value ?? '0');
  };

  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
  };
}

function zonedTimeToUtc(year: number, month: number, day: number, hour: number, minute: number): Date {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const shown = tbilisiClock(new Date(utcGuess));
  const shownAsUtc = Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute, 0);
  const offset = shownAsUtc - utcGuess;
  return new Date(utcGuess - offset);
}

export function tbilisiDateKey(value: Date | string = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(value));
}

export function addDays(dateKey: string, days: number): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  const next = new Date(Date.UTC(year ?? 2026, (month ?? 1) - 1, (day ?? 1) + days));
  return next.toISOString().slice(0, 10);
}

export function tbilisiLocalToIso(dateKey: string, timeValue: string, dayOffset = 0): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  const [hour, minute] = timeValue.split(':').map(Number);
  const base = new Date(Date.UTC(year ?? 2026, (month ?? 1) - 1, (day ?? 1) + dayOffset));
  return zonedTimeToUtc(
    base.getUTCFullYear(),
    base.getUTCMonth() + 1,
    base.getUTCDate(),
    hour ?? 0,
    minute ?? 0,
  ).toISOString();
}

export function resolveReservationRange(
  dateKey: string,
  startTime: string,
  endTime: string,
): { startIso: string; endIso: string; durationMinutes: number } {
  const startIso = tbilisiLocalToIso(dateKey, startTime);
  const crossesMidnight = endTime <= startTime;
  const endIso = tbilisiLocalToIso(dateKey, endTime, crossesMidnight ? 1 : 0);
  const durationMinutes = Math.round((new Date(endIso).getTime() - new Date(startIso).getTime()) / 60000);
  return { startIso, endIso, durationMinutes };
}

export function formatDurationHours(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (rest === 0) return `${hours} სთ`;
  return `${hours} სთ ${rest.toString().padStart(2, '0')} წთ`;
}

export function formatCountdown(targetIso: string, nowMs: number): string {
  const diff = Math.max(0, new Date(targetIso).getTime() - nowMs);
  const totalMinutes = Math.floor(diff / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days} დღე ${hours} სთ`;
  if (hours > 0) return `${hours} სთ ${minutes} წთ`;
  return `${minutes} წთ`;
}

export type BookingCycleWindow = {
  cycleStart: string;
  cycleEnd: string;
  earliestEligibleAt: string;
  bookingOpen: boolean;
};

export function bookingDateDisabled(dateKey: string, serverNowIso: string, cycle?: BookingCycleWindow): boolean {
  const dayStart = new Date(tbilisiLocalToIso(dateKey, '00:00')).getTime();
  const dayEnd = new Date(tbilisiLocalToIso(addDays(dateKey, 1), '00:00')).getTime();
  const now = new Date(serverNowIso).getTime();
  if (dayEnd <= now) return true;
  if (!cycle) {
    const earliest = now + RESERVATION_RULES.minAdvanceBookingHours * 3600_000;
    return dayEnd <= earliest;
  }
  const cycleStart = new Date(cycle.cycleStart).getTime();
  const cycleEnd = new Date(cycle.cycleEnd).getTime();
  const earliest = new Date(cycle.earliestEligibleAt).getTime();
  if (dayStart < cycleStart || dayStart >= cycleEnd) return true;
  if (!cycle.bookingOpen) return true;
  return dayEnd <= earliest;
}

export function validateBookingDraft(
  dateKey: string,
  startTime: string,
  endTime: string,
  serverNowIso: string,
  cycle?: BookingCycleWindow,
): string | null {
  if (!dateKey || !startTime || !endTime) return 'აირჩიეთ თარიღი და დრო.';
  const range = resolveReservationRange(dateKey, startTime, endTime);
  const start = new Date(range.startIso).getTime();
  const end = new Date(range.endIso).getTime();
  const now = new Date(serverNowIso).getTime();
  if (end <= start) return 'დასრულების დრო უნდა იყოს დაწყების შემდეგ.';
  if (start <= now) return 'წარსული დროის დაჯავშნა შეუძლებელია.';
  if (range.durationMinutes > RESERVATION_RULES.maxDurationHours * 60) {
    return 'დატენვის ხანგრძლივობა მაქსიმუმ 9 საათია.';
  }
  if (start < now + RESERVATION_RULES.minAdvanceBookingHours * 3600_000) {
    return 'ჯავშნის გაკეთება შესაძლებელია მინიმუმ 48 საათით ადრე.';
  }
  if (cycle) {
    const cycleStart = new Date(cycle.cycleStart).getTime();
    const cycleEnd = new Date(cycle.cycleEnd).getTime();
    if (!cycle.bookingOpen) return 'მიმდინარე პერიოდში ახალი ჯავშნის გაკეთება აღარ არის შესაძლებელი.';
    if (start < cycleStart || start >= cycleEnd) return 'ჯავშანი შეიძლება გაკეთდეს მხოლოდ მიმდინარე პერიოდში.';
    if (end > cycleEnd) return 'ჯავშანი მიმდინარე პერიოდის დასრულების შემდეგ ვერ გაგრძელდება.';
  }
  return null;
}

export type TimelineKind = 'available' | 'too_soon' | 'reserved' | 'past' | 'outside';

export type TimelineRange = {
  startAt: string;
  endAt: string;
  kind: TimelineKind;
  label: string;
};

export function groupTimelineRanges(
  dayKey: string,
  serverNowIso: string,
  cycle: BookingCycleWindow,
  items: Array<{ startAt: string; endAt: string; displayName: string }>,
): TimelineRange[] {
  const dayStart = new Date(tbilisiLocalToIso(dayKey, '00:00')).getTime();
  const dayEnd = new Date(tbilisiLocalToIso(addDays(dayKey, 1), '00:00')).getTime();
  const now = new Date(serverNowIso).getTime();
  const earliest = new Date(cycle.earliestEligibleAt).getTime();
  const cycleStart = new Date(cycle.cycleStart).getTime();
  const cycleEnd = new Date(cycle.cycleEnd).getTime();
  const points = new Set<number>([dayStart, dayEnd, now, earliest, cycleStart, cycleEnd]);
  for (const item of items) {
    points.add(new Date(item.startAt).getTime());
    points.add(new Date(item.endAt).getTime());
  }
  const bounds = [...points].filter((value) => value >= dayStart && value <= dayEnd).sort((a, b) => a - b);
  const ranges: TimelineRange[] = [];

  for (let index = 0; index < bounds.length - 1; index += 1) {
    const start = bounds[index] ?? dayStart;
    const end = bounds[index + 1] ?? dayEnd;
    if (end <= start) continue;
    const startIso = new Date(start).toISOString();
    const endIso = new Date(end).toISOString();
    const reserved = items.find((item) => rangesOverlap(startIso, endIso, item.startAt, item.endAt));
    let kind: TimelineKind = 'available';
    let label = 'დაჯავშნისთვის თავისუფალი';
    if (start < cycleStart || start >= cycleEnd) {
      kind = 'outside';
      label = 'მიმდინარე პერიოდის გარეთ';
    } else if (reserved) {
      kind = 'reserved';
      label = reserved.displayName;
    } else if (end <= now) {
      kind = 'past';
      label = 'გასული დრო';
    } else if (start < earliest || !cycle.bookingOpen) {
      kind = 'too_soon';
      label = 'მიუწვდომელია 48-საათიანი წესის გამო';
    }
    const previous = ranges[ranges.length - 1];
    if (previous && previous.kind === kind && previous.label === label && previous.endAt === startIso) {
      previous.endAt = endIso;
    } else {
      ranges.push({ startAt: startIso, endAt: endIso, kind, label });
    }
  }

  return ranges;
}

export function msUntilCycleRefresh(nextCycleOpensAt: string, serverNowIso: string): number {
  return Math.max(1000, new Date(nextCycleOpensAt).getTime() - new Date(serverNowIso).getTime());
}

export function rangesOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  return new Date(startA).getTime() < new Date(endB).getTime() && new Date(startB).getTime() < new Date(endA).getTime();
}
