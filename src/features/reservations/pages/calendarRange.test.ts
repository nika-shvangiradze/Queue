import { describe, expect, it } from 'vitest';
import { formatCycleRange } from '../lib/cycleRange';

describe('compact cycle range', () => {
  it('formats a same-month range without weekdays or repeated years', () => {
    expect(formatCycleRange('2026-12-13', '2026-12-26')).toBe('13 – 26 დეკემბერი, 2026');
  });

  it('keeps both month names when a cycle crosses a month boundary', () => {
    expect(formatCycleRange('2026-12-27', '2027-01-09')).toBe('27 დეკემბერი, 2026 – 9 იანვარი, 2027');
  });
});
