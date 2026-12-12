import { describe, expect, it } from 'vitest';
import {
  formatDeparture,
  formatDuration,
  formatTime,
  initials,
  resolvePlannedDeparture,
} from './time';

describe('Tbilisi time formatting', () => {
  it('formats timestamps in 24-hour Asia/Tbilisi time', () => {
    expect(formatTime('2026-12-12T14:10:00.000Z')).toBe('18:10');
  });

  it('shows the next-day date when departure crosses midnight', () => {
    const label = formatDeparture('2026-12-12T20:30:00.000Z', '2026-12-12T19:40:00.000Z');
    expect(label).toContain('00:30');
    expect(label).toContain('13');
  });

  it('keeps same-day departure as a clock time', () => {
    expect(formatDeparture('2026-12-12T15:10:00.000Z', '2026-12-12T14:10:00.000Z')).toBe('19:10');
  });
});

describe('planned departure resolution', () => {
  it('treats an earlier clock time as the next day', () => {
    const now = new Date('2026-12-12T19:40:00.000Z');
    const resolved = resolvePlannedDeparture('00:30', now);
    expect(resolved.nextDay).toBe(true);
    expect(resolved.timeLabel).toBe('00:30');
    expect(resolved.dateLabel).toContain('13');
    expect(new Date(resolved.iso).getTime()).toBeGreaterThan(now.getTime());
  });

  it('keeps a later clock time on the same day', () => {
    const now = new Date('2026-12-12T14:10:00.000Z');
    const resolved = resolvePlannedDeparture('19:10', now);
    expect(resolved.nextDay).toBe(false);
    expect(resolved.timeLabel).toBe('19:10');
  });
});

describe('duration and initials', () => {
  it('formats elapsed duration in Georgian', () => {
    expect(formatDuration(75)).toBe('1 წთ 15 წმ');
    expect(formatDuration(3720)).toBe('1 სთ 02 წთ');
  });

  it('builds initials from Georgian names', () => {
    expect(initials('მარიამ', 'ჯაფარიძე')).toBe('მჯ');
    expect(initials('anna', 'beridze')).toBe('AB');
  });
});
