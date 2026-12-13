type Bucket = 'queue' | 'contacts' | 'reservations';

type BucketState = {
  at: number;
  skipped: boolean;
};

const WINDOW_MS = 1200;

const buckets: Record<Bucket, BucketState> = {
  queue: { at: 0, skipped: false },
  contacts: { at: 0, skipped: false },
  reservations: { at: 0, skipped: false },
};

export function markLocalSync(bucket: Bucket, now = Date.now()): void {
  buckets[bucket] = { at: now, skipped: false };
}

export function shouldSkipRealtime(bucket: Bucket, now = Date.now()): boolean {
  const current = buckets[bucket];
  if (now - current.at > WINDOW_MS) return false;
  if (current.skipped) return false;
  current.skipped = true;
  return true;
}

export function scheduleSkippedRefresh(run: () => void): void {
  window.setTimeout(run, WINDOW_MS);
}

export function resetLocalSync(): void {
  buckets.queue = { at: 0, skipped: false };
  buckets.contacts = { at: 0, skipped: false };
  buckets.reservations = { at: 0, skipped: false };
}
