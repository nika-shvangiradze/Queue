import { describe, expect, it } from 'vitest';
import {
  bookingDateDisabled,
  groupTimelineRanges,
  msUntilCycleRefresh,
  resolveReservationRange,
  validateBookingDraft,
} from './time';

const cycle = {
  cycleStart: '2026-12-12T20:00:00.000Z',
  cycleEnd: '2026-12-26T20:00:00.000Z',
  earliestEligibleAt: '2026-12-15T08:00:00.000Z',
  bookingOpen: true,
};

describe('reservation time helpers', () => {
  it('accepts an overnight range that crosses midnight', () => {
    const range = resolveReservationRange('2026-12-14', '00:00', '09:00');
    expect(range.durationMinutes).toBe(9 * 60);
    const overnight = resolveReservationRange('2026-12-14', '22:00', '06:00');
    expect(overnight.durationMinutes).toBe(8 * 60);
    expect(new Date(overnight.endIso).getTime()).toBeGreaterThan(new Date(overnight.startIso).getTime());
  });

  it('rejects a reservation longer than 9 hours', () => {
    const message = validateBookingDraft('2026-12-16', '00:00', '10:00', '2026-12-13T08:00:00.000Z', cycle);
    expect(message).toContain('9 საათ');
  });

  it('allows a booking that starts exactly at the 48-hour boundary and rejects earlier starts', () => {
    const now = '2026-12-13T08:00:00.000Z';
    const exact = validateBookingDraft('2026-12-15', '12:00', '13:00', now, cycle);
    expect(exact).toBeNull();
    const tooSoon = validateBookingDraft('2026-12-15', '11:59', '12:59', now, cycle);
    expect(tooSoon).toContain('48 საათ');
  });

  it('rejects a start in the next unopened cycle', () => {
    const message = validateBookingDraft('2026-12-27', '08:00', '09:00', '2026-12-13T08:00:00.000Z', cycle);
    expect(message).toContain('მიმდინარე პერიოდში');
  });

  it('disables dates outside the current cycle or inside the 48-hour rule', () => {
    expect(bookingDateDisabled('2026-12-27', '2026-12-13T08:00:00.000Z', cycle)).toBe(true);
    expect(bookingDateDisabled('2026-12-13', '2026-12-13T08:00:00.000Z', cycle)).toBe(true);
    expect(bookingDateDisabled('2026-12-16', '2026-12-13T08:00:00.000Z', cycle)).toBe(false);
  });

  it('groups consecutive available hours', () => {
    const ranges = groupTimelineRanges('2026-12-16', '2026-12-13T08:00:00.000Z', cycle, [
      { startAt: '2026-12-16T06:00:00.000Z', endAt: '2026-12-16T08:00:00.000Z', displayName: 'ნინო ბერიძე' },
    ]);
    expect(ranges.some((range) => range.kind === 'reserved')).toBe(true);
    expect(ranges.some((range) => range.kind === 'available')).toBe(true);
    expect(ranges.length).toBeLessThan(24);
  });

  it('computes the delay until the next cycle opens', () => {
    expect(msUntilCycleRefresh('2026-12-26T20:00:00.000Z', '2026-12-26T19:00:00.000Z')).toBe(3600_000);
  });
});
