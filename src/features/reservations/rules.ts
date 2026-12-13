export const RESERVATION_RULES = {
  cycleAnchor: '2026-12-13T00:00:00+04:00',
  cycleDurationDays: 14,
  minAdvanceBookingHours: 48,
  maxDurationHours: 9,
  cooldownDays: 14,
  freeCancellationHours: 3,
  arrivalGraceMinutes: 30,
  maxActiveReservationsPerUser: 1,
  timezone: 'Asia/Tbilisi',
} as const;

export type ReservationStatus =
  | 'confirmed'
  | 'blocked'
  | 'active'
  | 'completed'
  | 'cancelled_early'
  | 'cancelled_late'
  | 'no_show'
  | 'admin_cancelled'
  | 'expired';

export const reservationStatusLabels: Record<ReservationStatus, string> = {
  confirmed: 'დაჯავშნილი',
  blocked: 'დაბლოკილი',
  active: 'აქტიური',
  completed: 'დასრულებული',
  cancelled_early: 'ადრე გაუქმებული',
  cancelled_late: 'გვიან გაუქმებული',
  no_show: 'გამოუცხადებელი',
  admin_cancelled: 'ადმინისტრატორმა გააუქმა',
  expired: 'ვადაგასული',
};

export const cycleDayStateLabels = {
  available: 'თავისუფალი',
  partial: 'ნაწილობრივ თავისუფალი',
  booked: 'დაკავებული',
  unavailable: 'მიუწვდომელი',
} as const;
