import { describe, expect, it } from 'vitest';
import { forecastQueue, formatForecastRange, forecastRowText } from './forecast';
import { formatEstimatedDuration, isValidEstimatedDuration } from './duration';

const now = '2026-12-13T14:00:00.000Z'; // 18:00 Tbilisi

function waiting(id: string, position: number, minutes: number | null) {
  return { id, position, estimatedDurationMinutes: minutes };
}

describe('estimated duration validation', () => {
  it('accepts 15-minute steps within the 18-hour limit', () => {
    expect(isValidEstimatedDuration(15)).toBe(true);
    expect(isValidEstimatedDuration(180)).toBe(true);
    expect(isValidEstimatedDuration(1080)).toBe(true);
  });

  it('rejects missing, zero, negative, and excessive durations', () => {
    expect(isValidEstimatedDuration(null)).toBe(false);
    expect(isValidEstimatedDuration(0)).toBe(false);
    expect(isValidEstimatedDuration(-15)).toBe(false);
    expect(isValidEstimatedDuration(10)).toBe(false);
    expect(isValidEstimatedDuration(1095)).toBe(false);
    expect(isValidEstimatedDuration(20)).toBe(false);
  });

  it('formats durations in Georgian', () => {
    expect(formatEstimatedDuration(180)).toBe('3 სთ');
    expect(formatEstimatedDuration(150)).toBe('2 სთ 30 წთ');
    expect(formatEstimatedDuration(45)).toBe('45 წთ');
  });
});

function entry(result: ReturnType<typeof forecastQueue>, id: string) {
  const item = result.byId[id];
  if (!item) throw new Error(`missing forecast ${id}`);
  return item;
}

describe('reservation-aware queue forecasting', () => {
  it('forecasts multiple waiting users after the current charging departure', () => {
    const result = forecastQueue({
      serverNow: now,
      active: { id: 'active', plannedDepartureAt: '2026-12-13T15:00:00.000Z' },
      waiting: [waiting('a', 1, 180), waiting('b', 2, 120)],
      reservations: [],
    });
    expect(entry(result, 'a').startAt).toBe('2026-12-13T15:00:00.000Z');
    expect(entry(result, 'a').endAt).toBe('2026-12-13T18:00:00.000Z');
    expect(entry(result, 'b').startAt).toBe('2026-12-13T18:00:00.000Z');
    expect(entry(result, 'b').endAt).toBe('2026-12-13T20:00:00.000Z');
  });

  it('places a full duration after a reservation when it cannot fit before it', () => {
    const result = forecastQueue({
      serverNow: '2026-12-13T14:00:00.000Z',
      active: { id: 'active', plannedDepartureAt: '2026-12-13T15:00:00.000Z' },
      waiting: [waiting('a', 1, 180), waiting('b', 2, 120), waiting('c', 3, 240), waiting('d', 4, 240)],
      reservations: [
        {
          id: 'r1',
          startAt: '2026-12-13T20:00:00.000Z',
          endAt: '2026-12-14T05:00:00.000Z',
          holdStart: '2026-12-13T20:00:00.000Z',
          holdEnd: '2026-12-14T05:00:00.000Z',
          status: 'confirmed',
          ownerEntryId: null,
        },
      ],
    });
    // charging ends at 19:00 Tbilisi = 15:00Z
    expect(formatForecastRange(entry(result, 'a').startAt!, entry(result, 'a').endAt!, '2026-12-13T14:00:00.000Z')).toContain('19:00');
    expect(entry(result, 'a').endAt).toBe('2026-12-13T18:00:00.000Z');
    expect(entry(result, 'b').startAt).toBe('2026-12-13T18:00:00.000Z');
    expect(entry(result, 'b').endAt).toBe('2026-12-13T20:00:00.000Z');
    expect(entry(result, 'c').startAt).toBe('2026-12-14T05:00:00.000Z');
    expect(entry(result, 'c').endAt).toBe('2026-12-14T09:00:00.000Z');
    expect(entry(result, 'd').startAt).toBe('2026-12-14T09:00:00.000Z');
    expect(entry(result, 'd').endAt).toBe('2026-12-14T13:00:00.000Z');
  });

  it('marks a shorter opportunity when four hours do not fit before a reservation', () => {
    const result = forecastQueue({
      serverNow: '2026-12-13T18:00:00.000Z',
      active: null,
      waiting: [waiting('c', 1, 240)],
      reservations: [
        {
          id: 'r1',
          startAt: '2026-12-13T20:00:00.000Z',
          endAt: '2026-12-14T05:00:00.000Z',
          holdStart: '2026-12-13T20:00:00.000Z',
          holdEnd: '2026-12-14T05:00:00.000Z',
          status: 'confirmed',
          ownerEntryId: null,
        },
      ],
    });
    expect(entry(result, 'c').shorterAvailableMinutes).toBe(120);
    expect(entry(result, 'c').startAt).toBe('2026-12-14T05:00:00.000Z');
    expect(entry(result, 'c').endAt).toBe('2026-12-14T09:00:00.000Z');
  });

  it('handles overnight forecasts and midnight crossings', () => {
    const result = forecastQueue({
      serverNow: '2026-12-13T17:00:00.000Z',
      active: null,
      waiting: [waiting('a', 1, 180)],
      reservations: [],
    });
    expect(entry(result, 'a').startAt).toBe('2026-12-13T17:00:00.000Z');
    expect(entry(result, 'a').endAt).toBe('2026-12-13T20:00:00.000Z');
    const label = formatForecastRange(entry(result, 'a').startAt!, entry(result, 'a').endAt!, '2026-12-13T17:00:00.000Z');
    expect(label).toContain('21:00');
    expect(label).toContain('00:00');
    expect(label).toContain('ხვალ');
  });

  it('walks around multiple consecutive and adjacent reservations', () => {
    const result = forecastQueue({
      serverNow: '2026-12-13T16:00:00.000Z',
      active: null,
      waiting: [waiting('a', 1, 120)],
      reservations: [
        {
          id: 'r1',
          startAt: '2026-12-13T16:30:00.000Z',
          endAt: '2026-12-13T18:00:00.000Z',
          holdStart: '2026-12-13T16:30:00.000Z',
          holdEnd: '2026-12-13T18:00:00.000Z',
          status: 'confirmed',
          ownerEntryId: null,
        },
        {
          id: 'r2',
          startAt: '2026-12-13T18:00:00.000Z',
          endAt: '2026-12-13T20:00:00.000Z',
          holdStart: '2026-12-13T18:00:00.000Z',
          holdEnd: '2026-12-13T20:00:00.000Z',
          status: 'blocked',
          ownerEntryId: null,
        },
      ],
    });
    expect(entry(result, 'a').startAt).toBe('2026-12-13T20:00:00.000Z');
    expect(entry(result, 'a').endAt).toBe('2026-12-13T22:00:00.000Z');
  });

  it('uses current time after early completion', () => {
    const result = forecastQueue({
      serverNow: '2026-12-13T12:00:00.000Z',
      active: null,
      waiting: [waiting('a', 1, 60)],
      reservations: [],
    });
    expect(entry(result, 'a').startAt).toBe('2026-12-13T12:00:00.000Z');
    expect(entry(result, 'a').endAt).toBe('2026-12-13T13:00:00.000Z');
  });

  it('marks forecasts uncertain while charging is overdue', () => {
    const result = forecastQueue({
      serverNow: '2026-12-13T16:00:00.000Z',
      active: { id: 'active', plannedDepartureAt: '2026-12-13T15:00:00.000Z' },
      waiting: [waiting('a', 1, 60), waiting('b', 2, 60)],
      reservations: [],
    });
    expect(entry(result, 'a').uncertain).toBe(true);
    expect(entry(result, 'a').overdue).toBe(true);
    expect(entry(result, 'b').uncertain).toBe(true);
    expect(forecastRowText(60, entry(result, 'a'), '2026-12-13T16:00:00.000Z')).toContain('დრო დასაზუსტებელია');
  });

  it('keeps legacy unknown durations honest and marks later forecasts uncertain', () => {
    const result = forecastQueue({
      serverNow: now,
      active: null,
      waiting: [waiting('legacy', 1, null), waiting('next', 2, 60)],
      reservations: [],
    });
    expect(entry(result, 'legacy').unknownDuration).toBe(true);
    expect(entry(result, 'legacy').startAt).toBeNull();
    expect(entry(result, 'next').uncertain).toBe(true);
    expect(forecastRowText(null, entry(result, 'legacy'), now)).toBe('ხანგრძლივობა უცნობია');
    expect(forecastRowText(60, entry(result, 'next'), now)).toContain('დრო დასაზუსტებელია');
  });

  it('does not count a waiting reservation owner twice when the claim replaces the queue entry', () => {
    const result = forecastQueue({
      serverNow: '2026-12-13T16:00:00.000Z',
      active: null,
      waiting: [waiting('owner', 1, 240), waiting('next', 2, 60)],
      reservations: [
        {
          id: 'r1',
          startAt: '2026-12-13T18:00:00.000Z',
          endAt: '2026-12-13T22:00:00.000Z',
          holdStart: '2026-12-13T18:00:00.000Z',
          holdEnd: '2026-12-13T22:00:00.000Z',
          status: 'confirmed',
          ownerEntryId: 'owner',
        },
      ],
    });
    expect(entry(result, 'owner').reservationClaim).toBe(true);
    expect(entry(result, 'owner').startAt).toBe('2026-12-13T18:00:00.000Z');
    expect(entry(result, 'next').startAt).toBe('2026-12-13T22:00:00.000Z');
  });

  it('follows administrator queue order', () => {
    const result = forecastQueue({
      serverNow: '2026-12-13T12:00:00.000Z',
      active: null,
      waiting: [waiting('b', 1, 60), waiting('a', 2, 120)],
      reservations: [],
    });
    expect(entry(result, 'b').startAt).toBe('2026-12-13T12:00:00.000Z');
    expect(entry(result, 'a').startAt).toBe('2026-12-13T13:00:00.000Z');
  });

  it('ignores cancelled reservation gaps by using only occupying holds', () => {
    const result = forecastQueue({
      serverNow: '2026-12-13T12:00:00.000Z',
      active: null,
      waiting: [waiting('a', 1, 60)],
      reservations: [
        {
          id: 'gone',
          startAt: '2026-12-13T12:00:00.000Z',
          endAt: '2026-12-13T14:00:00.000Z',
          holdStart: '2026-12-13T12:00:00.000Z',
          holdEnd: '2026-12-13T12:00:00.000Z',
          status: 'confirmed',
          ownerEntryId: null,
        },
      ],
    });
    expect(entry(result, 'a').startAt).toBe('2026-12-13T12:00:00.000Z');
  });
});
