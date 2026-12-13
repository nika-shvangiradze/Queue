export const HOURS_24 = Array.from({ length: 24 }, (_, index) => index);
export const MINUTES_60 = Array.from({ length: 60 }, (_, index) => index);
export const HOUR_GRID_COLUMNS = 6;

export function padClockPart(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatClock(hour: number, minute: number): string {
  const safeHour = ((Math.trunc(hour) % 24) + 24) % 24;
  const safeMinute = ((Math.trunc(minute) % 60) + 60) % 60;
  return `${padClockPart(safeHour)}:${padClockPart(safeMinute)}`;
}

export function parseClock(value: string): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})/.exec(value.trim());
  if (!match) return { hour: 0, minute: 0 };
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || hour > 23 || minute > 59) {
    return { hour: 0, minute: 0 };
  }
  return { hour, minute };
}

export function normalizeClock(value: string): string {
  const parsed = parseClock(value);
  return formatClock(parsed.hour, parsed.minute);
}

export function isOvernightEnd(startTime: string, endTime: string): boolean {
  return normalizeClock(endTime) <= normalizeClock(startTime);
}

export function addMinutesToClock(value: string, minutesToAdd: number): string {
  const { hour, minute } = parseClock(value);
  const total = hour * 60 + minute + minutesToAdd;
  const wrapped = ((total % (24 * 60)) + 24 * 60) % (24 * 60);
  return formatClock(Math.floor(wrapped / 60), wrapped % 60);
}

export function moveIndex(current: number, delta: number, length: number): number {
  if (length <= 0) return 0;
  return ((current + delta) % length + length) % length;
}

export function moveHourGrid(current: number, key: string): number {
  if (key === 'ArrowRight') return moveIndex(current, 1, 24);
  if (key === 'ArrowLeft') return moveIndex(current, -1, 24);
  if (key === 'ArrowDown') return moveIndex(current, HOUR_GRID_COLUMNS, 24);
  if (key === 'ArrowUp') return moveIndex(current, -HOUR_GRID_COLUMNS, 24);
  if (key === 'Home') return 0;
  if (key === 'End') return 23;
  return current;
}

export function moveMinuteList(current: number, key: string): number {
  if (key === 'ArrowDown' || key === 'ArrowRight') return moveIndex(current, 1, 60);
  if (key === 'ArrowUp' || key === 'ArrowLeft') return moveIndex(current, -1, 60);
  if (key === 'Home') return 0;
  if (key === 'End') return 59;
  if (key === 'PageDown') return Math.min(59, current + 5);
  if (key === 'PageUp') return Math.max(0, current - 5);
  return current;
}

export function containsTwelveHourMarker(value: string): boolean {
  return /\b(AM|PM|am|pm|a\.m\.|p\.m\.)\b/.test(value);
}
