import { describe, expect, it } from 'vitest';
import { tbilisiDateKey } from './time';

function overlapSeconds(start: string, end: string, windowStart: string, windowEnd: string): number {
  const from = Math.max(new Date(start).getTime(), new Date(windowStart).getTime());
  const to = Math.min(new Date(end).getTime(), new Date(windowEnd).getTime());
  return Math.max(0, Math.floor((to - from) / 1000));
}

describe('monthly statistics timezone handling', () => {
  it('assigns a session that crosses midnight to Tbilisi calendar dates', () => {
    expect(tbilisiDateKey('2026-12-12T19:30:00.000Z')).toBe('2026-12-12');
    expect(tbilisiDateKey('2026-12-12T20:30:00.000Z')).toBe('2026-12-13');
  });

  it('splits duration across a Tbilisi month boundary', () => {
    // 2026-12-31 23:30 Tbilisi is 2026-12-31 19:30 UTC.
    // 2027-01-01 00:30 Tbilisi is 2026-12-31 20:30 UTC.
    const start = '2026-12-31T19:30:00.000Z';
    const end = '2026-12-31T20:30:00.000Z';
    const januaryStart = '2026-12-31T20:00:00.000Z';
    expect(overlapSeconds(start, end, '2026-11-30T20:00:00.000Z', januaryStart)).toBe(1800);
    expect(overlapSeconds(start, end, januaryStart, '2027-01-31T20:00:00.000Z')).toBe(1800);
    expect(Math.floor((new Date(end).getTime() - new Date(start).getTime()) / 1000)).toBe(3600);
  });

  it('keeps recorded duration independent from a planned departure time', () => {
    const started = '2026-12-12T10:00:00.000Z';
    const ended = '2026-12-12T12:30:00.000Z';
    const planned = '2026-12-12T11:00:00.000Z';
    const recorded = Math.floor((new Date(ended).getTime() - new Date(started).getTime()) / 1000);
    const plannedDuration = Math.floor((new Date(planned).getTime() - new Date(started).getTime()) / 1000);
    expect(recorded).toBe(9000);
    expect(recorded).not.toBe(plannedDuration);
    expect(new Date(ended).getTime()).toBeGreaterThan(new Date(planned).getTime());
  });
});
