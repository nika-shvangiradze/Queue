export const MIN_ESTIMATED_DURATION_MINUTES = 15;
export const MAX_ESTIMATED_DURATION_MINUTES = 18 * 60;
export const DURATION_STEP_MINUTES = 15;

export function isValidEstimatedDuration(minutes: number | null | undefined): minutes is number {
  return (
    typeof minutes === 'number' &&
    Number.isInteger(minutes) &&
    minutes >= MIN_ESTIMATED_DURATION_MINUTES &&
    minutes <= MAX_ESTIMATED_DURATION_MINUTES &&
    minutes % DURATION_STEP_MINUTES === 0
  );
}

export function durationFromParts(hours: number, minutes: number): number {
  return hours * 60 + minutes;
}

export function splitDuration(totalMinutes: number): { hours: number; minutes: number } {
  const safe = Math.max(0, Math.floor(totalMinutes));
  return { hours: Math.floor(safe / 60), minutes: safe % 60 };
}

export function formatEstimatedDuration(totalMinutes: number): string {
  const { hours, minutes } = splitDuration(totalMinutes);
  if (hours > 0 && minutes > 0) return `${hours} სთ ${minutes} წთ`;
  if (hours > 0) return `${hours} სთ`;
  return `${minutes} წთ`;
}

export const HOUR_OPTIONS = Array.from({ length: 19 }, (_, index) => index);
export const MINUTE_OPTIONS = [0, 15, 30, 45];
