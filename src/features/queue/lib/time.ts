const TIME_ZONE = 'Asia/Tbilisi';

const timeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  hour12: false,
});

const georgianWeekdays = ['კვირა', 'ორშაბათი', 'სამშაბათი', 'ოთხშაბათი', 'ხუთშაბათი', 'პარასკევი', 'შაბათი'];

const datePartsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const georgianMonths = [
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

export function tbilisiDateKey(value: Date | string): string {
  return datePartsFormatter.format(new Date(value));
}

export function formatTime(value: Date | string): string {
  const parts = timeFormatter.formatToParts(new Date(value));
  const hourRaw = parts.find((part) => part.type === 'hour')?.value ?? '00';
  const minuteRaw = parts.find((part) => part.type === 'minute')?.value ?? '00';
  const hour = hourRaw === '24' ? '00' : hourRaw.padStart(2, '0');
  const minute = minuteRaw.padStart(2, '0');
  return `${hour}:${minute}`;
}

export function formatDateLabel(value: Date | string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE,
    day: 'numeric',
    month: 'numeric',
  }).formatToParts(new Date(value));
  const day = parts.find((part) => part.type === 'day')?.value ?? '';
  const month = Number(parts.find((part) => part.type === 'month')?.value ?? '1');
  return `${day} ${georgianMonths[month - 1] ?? ''}`.trim();
}

export function formatCalendarDate(value: Date | string): string {
  const date = new Date(value);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE,
    weekday: 'short',
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
  }).formatToParts(date);
  const day = parts.find((part) => part.type === 'day')?.value ?? '';
  const month = Number(parts.find((part) => part.type === 'month')?.value ?? '1');
  const year = parts.find((part) => part.type === 'year')?.value ?? '';
  const weekdayIndex = new Date(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date) + 'T12:00:00Z',
  ).getUTCDay();
  return `${georgianWeekdays[weekdayIndex] ?? ''}, ${day} ${georgianMonths[month - 1] ?? ''} ${year}`.trim();
}

export function formatDateKeyLabel(dateKey: string): string {
  return formatCalendarDate(`${dateKey}T12:00:00+04:00`);
}

export function formatChartDate(dateKey: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return dateKey;
  return formatDateLabel(`${dateKey}T12:00:00+04:00`);
}

export function formatReservationSpan(startAt: Date | string, endAt: Date | string): string {
  const start = formatTime(startAt);
  const end = formatTime(endAt);
  if (tbilisiDateKey(startAt) !== tbilisiDateKey(endAt)) {
    return `${start} – ${end} · მომდევნო დღე`;
  }
  return `${start} – ${end}`;
}

export function isNextCalendarDay(value: Date | string, reference: Date | string): boolean {
  return tbilisiDateKey(value) !== tbilisiDateKey(reference);
}

export function formatDeparture(
  departure: Date | string,
  reference: Date | string,
): string {
  const time = formatTime(departure);
  if (!isNextCalendarDay(departure, reference)) {
    return time;
  }
  return `${formatDateLabel(departure)}, ${time}`;
}

export function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours} სთ ${minutes.toString().padStart(2, '0')} წთ`;
  }
  if (minutes > 0) {
    return `${minutes} წთ ${seconds.toString().padStart(2, '0')} წმ`;
  }
  return `${seconds} წმ`;
}

export function secondsBetween(later: Date | string, earlier: Date | string): number {
  return (new Date(later).getTime() - new Date(earlier).getTime()) / 1000;
}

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

function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): Date {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const shown = tbilisiClock(new Date(utcGuess));
  const shownAsUtc = Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute, 0);
  const offset = shownAsUtc - utcGuess;
  return new Date(utcGuess - offset);
}

export type ResolvedDeparture = {
  iso: string;
  date: Date;
  nextDay: boolean;
  dateLabel: string;
  timeLabel: string;
};

export function resolvePlannedDeparture(timeValue: string, now: Date = new Date()): ResolvedDeparture {
  const match = /^(\d{2}):(\d{2})$/.exec(timeValue);
  if (!match) {
    throw new Error('INVALID_DEPARTURE');
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) {
    throw new Error('INVALID_DEPARTURE');
  }

  const clock = tbilisiClock(now);
  let candidate = zonedTimeToUtc(clock.year, clock.month, clock.day, hour, minute);
  let nextDay = false;

  if (candidate.getTime() <= now.getTime()) {
    const tomorrow = new Date(Date.UTC(clock.year, clock.month - 1, clock.day + 1));
    candidate = zonedTimeToUtc(
      tomorrow.getUTCFullYear(),
      tomorrow.getUTCMonth() + 1,
      tomorrow.getUTCDate(),
      hour,
      minute,
    );
    nextDay = true;
  }

  return {
    iso: candidate.toISOString(),
    date: candidate,
    nextDay,
    dateLabel: formatDateLabel(candidate),
    timeLabel: formatTime(candidate),
  };
}

function initialLetter(value: string): string {
  const char = value.trim().charAt(0);
  return /[a-z]/i.test(char) ? char.toUpperCase() : char;
}

export function initials(firstName: string, lastName: string): string {
  return `${initialLetter(firstName)}${initialLetter(lastName)}`;
}
