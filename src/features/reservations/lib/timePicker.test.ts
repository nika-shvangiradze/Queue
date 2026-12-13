import { describe, expect, it } from 'vitest';
import {
  HOURS_24,
  MINUTES_60,
  addMinutesToClock,
  containsTwelveHourMarker,
  formatClock,
  isOvernightEnd,
  moveHourGrid,
  moveMinuteList,
  normalizeClock,
  parseClock,
} from './timePicker';
import { resolveReservationRange, validateBookingDraft } from './time';

describe('24-hour time selection', () => {
  it('lists hours from 00 to 23 and minutes from 00 to 59', () => {
    expect(HOURS_24[0]).toBe(0);
    expect(HOURS_24[23]).toBe(23);
    expect(HOURS_24).toHaveLength(24);
    expect(MINUTES_60[0]).toBe(0);
    expect(MINUTES_60[59]).toBe(59);
    expect(MINUTES_60).toHaveLength(60);
  });

  it('always formats clocks as HH:mm without AM or PM', () => {
    expect(formatClock(0, 0)).toBe('00:00');
    expect(formatClock(13, 0)).toBe('13:00');
    expect(formatClock(21, 0)).toBe('21:00');
    expect(formatClock(23, 59)).toBe('23:59');
    expect(containsTwelveHourMarker(formatClock(13, 0))).toBe(false);
    expect(containsTwelveHourMarker('1:00 PM')).toBe(true);
  });

  it('parses and normalizes 24-hour values independently of locale', () => {
    expect(parseClock('13:00')).toEqual({ hour: 13, minute: 0 });
    expect(normalizeClock('8:05')).toBe('08:05');
    expect(normalizeClock('21:00')).toBe('21:00');
  });

  it('moves hour and minute focus with the keyboard', () => {
    expect(moveHourGrid(0, 'ArrowRight')).toBe(1);
    expect(moveHourGrid(0, 'ArrowLeft')).toBe(23);
    expect(moveHourGrid(0, 'ArrowDown')).toBe(6);
    expect(moveMinuteList(0, 'ArrowUp')).toBe(59);
    expect(moveMinuteList(58, 'ArrowDown')).toBe(59);
    expect(moveMinuteList(10, 'Home')).toBe(0);
    expect(moveMinuteList(10, 'End')).toBe(59);
  });

  it('treats an end time at or before the start as the following calendar day', () => {
    expect(isOvernightEnd('13:00', '21:00')).toBe(false);
    expect(isOvernightEnd('22:00', '06:00')).toBe(true);
    expect(isOvernightEnd('23:30', '00:00')).toBe(true);
    expect(addMinutesToClock('23:30', 60)).toBe('00:30');
    expect(addMinutesToClock('08:00', 60)).toBe('09:00');
    expect(addMinutesToClock('20:44', 60)).toBe('21:44');
  });
});

describe('midnight and overnight reservations', () => {
  const cycle = {
    cycleStart: '2026-12-12T20:00:00.000Z',
    cycleEnd: '2026-12-26T20:00:00.000Z',
    earliestEligibleAt: '2026-12-15T08:00:00.000Z',
    bookingOpen: true,
  };

  it('keeps an 8-hour daytime booking in 24-hour form', () => {
    const range = resolveReservationRange('2026-12-16', '13:00', '21:00');
    expect(range.durationMinutes).toBe(8 * 60);
    expect(validateBookingDraft('2026-12-16', '13:00', '21:00', '2026-12-13T08:00:00.000Z', cycle)).toBeNull();
  });

  it('accepts a booking that starts at midnight', () => {
    const range = resolveReservationRange('2026-12-16', '00:00', '08:00');
    expect(range.durationMinutes).toBe(8 * 60);
    expect(validateBookingDraft('2026-12-16', '00:00', '08:00', '2026-12-13T08:00:00.000Z', cycle)).toBeNull();
  });

  it('accepts an overnight booking that ends the next morning', () => {
    const range = resolveReservationRange('2026-12-16', '22:00', '06:00');
    expect(range.durationMinutes).toBe(8 * 60);
    expect(new Date(range.endIso).getTime()).toBeGreaterThan(new Date(range.startIso).getTime());
    expect(validateBookingDraft('2026-12-16', '22:00', '06:00', '2026-12-13T08:00:00.000Z', cycle)).toBeNull();
  });

  it('still rejects overnight ranges longer than 9 hours', () => {
    expect(validateBookingDraft('2026-12-16', '22:00', '08:00', '2026-12-13T08:00:00.000Z', cycle)).toContain('9 საათ');
  });
});
