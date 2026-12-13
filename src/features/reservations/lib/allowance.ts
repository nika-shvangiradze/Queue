import type { CycleDay, ReservationItem } from '../api/reservationApi';
import { addDays, tbilisiLocalToIso } from './time';

export type AllowanceKind = 'available' | 'consumed' | 'active';

export type ReservationEligibilitySnapshot = {
  serverNow: string;
  reservation: ReservationItem | null;
  nextEligibleAt: string | null;
  cooldownUntil: string | null;
  bookingOpen?: boolean;
};

export type AllowanceState = {
  kind: AllowanceKind;
  remaining: 0 | 1;
  total: 1;
  counterLabel: '1 / 1' | '0 / 1';
  nextEligibleAt: string | null;
  reservation: ReservationItem | null;
};

export function personalCooldownAt(snapshot: ReservationEligibilitySnapshot): string | null {
  return snapshot.cooldownUntil ?? snapshot.nextEligibleAt;
}

export function isPersonalCooldownActive(snapshot: ReservationEligibilitySnapshot): boolean {
  const until = personalCooldownAt(snapshot);
  if (!until) return false;
  return new Date(until).getTime() > new Date(snapshot.serverNow).getTime();
}

export function deriveAllowanceState(snapshot: ReservationEligibilitySnapshot): AllowanceState {
  if (snapshot.reservation) {
    return {
      kind: 'active',
      remaining: 0,
      total: 1,
      counterLabel: '0 / 1',
      nextEligibleAt: personalCooldownAt(snapshot),
      reservation: snapshot.reservation,
    };
  }

  if (isPersonalCooldownActive(snapshot)) {
    return {
      kind: 'consumed',
      remaining: 0,
      total: 1,
      counterLabel: '0 / 1',
      nextEligibleAt: personalCooldownAt(snapshot),
      reservation: null,
    };
  }

  return {
    kind: 'available',
    remaining: 1,
    total: 1,
    counterLabel: '1 / 1',
    nextEligibleAt: null,
    reservation: null,
  };
}

export function allowanceRestoredAfterEarlyCancel(snapshot: ReservationEligibilitySnapshot): boolean {
  return deriveAllowanceState(snapshot).kind === 'available';
}

export function cycleChangeResetsPersonalCooldown(): boolean {
  return false;
}

export type DisplayDayState = CycleDay['state'];

export function displayCycleDayState(
  entry: CycleDay,
  earliestEligibleAt: string,
): DisplayDayState {
  if (entry.state !== 'available') return entry.state;
  const dayStart = new Date(tbilisiLocalToIso(entry.date, '00:00')).getTime();
  const dayEnd = new Date(tbilisiLocalToIso(addDays(entry.date, 1), '00:00')).getTime();
  const earliest = new Date(earliestEligibleAt).getTime();
  if (Number.isFinite(earliest) && earliest > dayStart && earliest < dayEnd) {
    return 'partial';
  }
  return 'available';
}

export function hasImmediateBookableSlots(
  days: CycleDay[],
  earliestEligibleAt: string,
  bookingOpen: boolean,
): boolean {
  if (!bookingOpen) return false;
  return days.some((entry) => {
    const state = displayCycleDayState(entry, earliestEligibleAt);
    return state === 'available' || state === 'partial';
  });
}
