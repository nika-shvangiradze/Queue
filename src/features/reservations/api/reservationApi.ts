import { supabase } from '../../../shared/lib/supabase';
import type { ReservationStatus } from '../rules';

export type ReservationItem = {
  id: string;
  displayName: string;
  startAt: string;
  endAt: string;
  status: ReservationStatus;
  durationMinutes: number;
  isMine: boolean;
  canClaim: boolean;
  freeCancellation: boolean;
  cooldownUntil: string | null;
  blockedReason: string | null;
  cancellationReason: string | null;
};

export type MyReservationState = {
  serverNow: string;
  reservation: ReservationItem | null;
  nextEligibleAt: string | null;
  cooldownUntil: string | null;
};

export type ReservationEligibility = MyReservationState & {
  canCreate: boolean;
  bookingOpen: boolean;
  earliestEligibleAt: string | null;
  personalNextEligibleAt: string | null;
  maxDurationHours: number;
};

export type CycleDayState = 'available' | 'partial' | 'booked' | 'unavailable';

export type CycleDay = {
  date: string;
  state: CycleDayState;
  reason: string | null;
  hasReservations: boolean;
};

export type CalendarState = {
  serverNow: string;
  day: string;
  bookingWindowEnd: string;
  maxDurationHours: number;
  cycleStart: string;
  cycleEnd: string;
  cycleStartDate: string;
  cycleEndDate: string;
  nextCycleOpensAt: string;
  earliestEligibleAt: string;
  bookingOpen: boolean;
  personalNextEligibleAt: string | null;
  cycleDays: CycleDay[];
  items: ReservationItem[];
};

export type NextReservationState = {
  serverNow: string;
  current: ReservationItem | null;
  next: ReservationItem | null;
  latestAllowedDeparture: string | null;
  availableSeconds: number | null;
  windowActive: boolean;
  overdueBlocking: boolean;
  activeEntryId: string | null;
};

export type AdminReservationItem = {
  id: string;
  displayName: string;
  startAt: string;
  endAt: string;
  status: string;
  cooldownUntil: string | null;
  cancellationReason: string | null;
  blockedReason: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function parseItem(value: unknown): ReservationItem | null {
  if (!isRecord(value)) return null;
  const id = asString(value.id);
  const displayName = asString(value.displayName);
  const startAt = asString(value.startAt);
  const endAt = asString(value.endAt);
  const status = asString(value.status);
  if (!id || !displayName || !startAt || !endAt || !status) return null;
  return {
    id,
    displayName,
    startAt,
    endAt,
    status: status as ReservationStatus,
    durationMinutes: typeof value.durationMinutes === 'number' ? value.durationMinutes : 0,
    isMine: value.isMine === true,
    canClaim: value.canClaim === true,
    freeCancellation: value.freeCancellation === true,
    cooldownUntil: asString(value.cooldownUntil),
    blockedReason: asString(value.blockedReason),
    cancellationReason: asString(value.cancellationReason),
  };
}

export async function fetchCalendar(day: string): Promise<CalendarState> {
  const { data, error } = await supabase.rpc('get_reservation_calendar', { p_day: day });
  if (error) throw error;
  if (!isRecord(data) || !Array.isArray(data.items)) throw new Error('SNAPSHOT_INVALID');
  const cycleDays = Array.isArray(data.cycleDays)
    ? data.cycleDays.flatMap((entry) => {
        if (!isRecord(entry)) return [];
        const date = asString(entry.date);
        const state = asString(entry.state);
        if (!date || !state) return [];
        return [{
          date,
          state: state as CycleDayState,
          reason: asString(entry.reason),
          hasReservations: entry.hasReservations === true,
        }];
      })
    : [];
  return {
    serverNow: asString(data.serverNow) ?? new Date().toISOString(),
    day: asString(data.day) ?? day,
    bookingWindowEnd: asString(data.bookingWindowEnd) ?? '',
    maxDurationHours: typeof data.maxDurationHours === 'number' ? data.maxDurationHours : 9,
    cycleStart: asString(data.cycleStart) ?? '',
    cycleEnd: asString(data.cycleEnd) ?? '',
    cycleStartDate: asString(data.cycleStartDate) ?? '',
    cycleEndDate: asString(data.cycleEndDate) ?? '',
    nextCycleOpensAt: asString(data.nextCycleOpensAt) ?? '',
    earliestEligibleAt: asString(data.earliestEligibleAt) ?? '',
    bookingOpen: data.bookingOpen === true,
    personalNextEligibleAt: asString(data.personalNextEligibleAt),
    cycleDays,
    items: data.items.map(parseItem).filter((item): item is ReservationItem => item !== null),
  };
}

export async function fetchMyReservation(): Promise<MyReservationState> {
  const { data, error } = await supabase.rpc('get_my_reservation');
  if (error) throw error;
  if (!isRecord(data)) throw new Error('SNAPSHOT_INVALID');
  return {
    serverNow: asString(data.serverNow) ?? new Date().toISOString(),
    reservation: data.reservation ? parseItem(data.reservation) : null,
    nextEligibleAt: asString(data.nextEligibleAt),
    cooldownUntil: asString(data.cooldownUntil),
  };
}

export async function fetchReservationEligibility(): Promise<ReservationEligibility> {
  const { data, error } = await supabase.rpc('get_reservation_eligibility');
  if (error) throw error;
  if (!isRecord(data)) throw new Error('SNAPSHOT_INVALID');
  const rules = isRecord(data.rules) ? data.rules : null;
  return {
    serverNow: asString(data.serverNow) ?? new Date().toISOString(),
    reservation: data.reservation ? parseItem(data.reservation) : null,
    nextEligibleAt: asString(data.nextEligibleAt),
    cooldownUntil: asString(data.cooldownUntil),
    canCreate: data.canCreate === true,
    bookingOpen: data.bookingOpen === true,
    earliestEligibleAt: asString(data.earliestEligibleAt),
    personalNextEligibleAt: asString(data.personalNextEligibleAt) ?? asString(data.nextEligibleAt),
    maxDurationHours: rules && typeof rules.maxDurationHours === 'number' ? rules.maxDurationHours : 9,
  };
}

export async function fetchNextReservation(): Promise<NextReservationState> {
  const { data, error } = await supabase.rpc('get_next_reservation');
  if (error) throw error;
  if (!isRecord(data)) throw new Error('SNAPSHOT_INVALID');
  return {
    serverNow: asString(data.serverNow) ?? new Date().toISOString(),
    current: data.current ? parseItem(data.current) : null,
    next: data.next ? parseItem(data.next) : null,
    latestAllowedDeparture: asString(data.latestAllowedDeparture),
    availableSeconds: typeof data.availableSeconds === 'number' ? data.availableSeconds : null,
    windowActive: data.windowActive === true,
    overdueBlocking: data.overdueBlocking === true,
    activeEntryId: asString(data.activeEntryId),
  };
}

export async function fetchAllowedEndTime(): Promise<{ latestAllowedDeparture: string | null; serverNow: string }> {
  const { data, error } = await supabase.rpc('get_allowed_charging_end_time');
  if (error) throw error;
  if (!isRecord(data)) throw new Error('SNAPSHOT_INVALID');
  return {
    latestAllowedDeparture: asString(data.latestAllowedDeparture),
    serverNow: asString(data.serverNow) ?? new Date().toISOString(),
  };
}

export async function createReservation(startAt: string, endAt: string): Promise<void> {
  const { error } = await supabase.rpc('create_reservation', {
    p_start_at: startAt,
    p_end_at: endAt,
    p_request_id: crypto.randomUUID(),
  });
  if (error) throw error;
}

export async function cancelReservation(id: string): Promise<void> {
  const { error } = await supabase.rpc('cancel_reservation', {
    p_reservation_id: id,
    p_request_id: crypto.randomUUID(),
  });
  if (error) throw error;
}

export async function claimReservation(id: string): Promise<void> {
  const { error } = await supabase.rpc('claim_reservation', {
    p_reservation_id: id,
    p_request_id: crypto.randomUUID(),
  });
  if (error) throw error;
}

export async function fetchAdminReservations(day: string, search: string, status: string) {
  const { data, error } = await supabase.rpc('admin_list_reservations', {
    p_day: day || null,
    p_search: search || null,
    p_status: status || null,
  });
  if (error) throw error;
  if (!isRecord(data) || !Array.isArray(data.items)) throw new Error('SNAPSHOT_INVALID');
  return {
    items: data.items.flatMap((item) => {
      if (!isRecord(item)) return [];
      const id = asString(item.id);
      const displayName = asString(item.displayName);
      const startAt = asString(item.startAt);
      const endAt = asString(item.endAt);
      const itemStatus = asString(item.status);
      if (!id || !displayName || !startAt || !endAt || !itemStatus) return [];
      return [{
        id,
        displayName,
        startAt,
        endAt,
        status: itemStatus,
        cooldownUntil: asString(item.cooldownUntil),
        cancellationReason: asString(item.cancellationReason),
        blockedReason: asString(item.blockedReason),
      } satisfies AdminReservationItem];
    }),
    audit: Array.isArray(data.audit) ? data.audit : [],
  };
}

export async function adminCancelReservation(id: string, reason: string): Promise<void> {
  const { error } = await supabase.rpc('admin_cancel_reservation', {
    p_reservation_id: id,
    p_reason: reason,
  });
  if (error) throw error;
}
