import { describe, expect, it, beforeEach } from 'vitest';
import { markLocalSync, resetLocalSync, shouldSkipRealtime } from './localSync';

describe('local mutation realtime deduplication', () => {
  beforeEach(() => {
    resetLocalSync();
  });

  it('skips only the first realtime refresh that follows a local mutation', () => {
    markLocalSync('queue', 1_000);
    expect(shouldSkipRealtime('queue', 1_200)).toBe(true);
    expect(shouldSkipRealtime('queue', 1_400)).toBe(false);
  });

  it('does not skip realtime refreshes after the local mutation window', () => {
    markLocalSync('reservations', 1_000);
    expect(shouldSkipRealtime('reservations', 2_300)).toBe(false);
  });
});
