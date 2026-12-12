import { describe, expect, it } from 'vitest';
import { moveQueueItem, positionsAreConsecutive, swapAdjacent } from './reorder';

describe('waiting queue reorder', () => {
  it('moves the second driver to the third position and shifts the affected driver', () => {
    expect(moveQueueItem(['ა', 'ბ', 'გ', 'დ'], 2, 3)).toEqual(['ა', 'გ', 'ბ', 'დ']);
  });

  it('moves the last driver to the first position and shifts the others down', () => {
    expect(moveQueueItem(['ა', 'ბ', 'გ', 'დ'], 4, 1)).toEqual(['დ', 'ა', 'ბ', 'გ']);
  });

  it('swaps a driver with the adjacent waiting driver', () => {
    expect(swapAdjacent(['ა', 'ბ', 'გ'], 2, -1)).toEqual(['ბ', 'ა', 'გ']);
    expect(swapAdjacent(['ა', 'ბ', 'გ'], 2, 1)).toEqual(['ა', 'გ', 'ბ']);
  });

  it('keeps positions consecutive after a move', () => {
    const moved = moveQueueItem(['ა', 'ბ', 'გ'], 3, 1);
    expect(moved).toHaveLength(3);
    expect(positionsAreConsecutive(moved.length)).toEqual([1, 2, 3]);
    expect(new Set(moved).size).toBe(moved.length);
  });

  it('rejects a move that leaves the queue unchanged or out of range', () => {
    expect(() => moveQueueItem(['ა', 'ბ'], 1, 1)).toThrow('INVALID_QUEUE_POSITION');
    expect(() => moveQueueItem(['ა', 'ბ'], 1, 3)).toThrow('INVALID_QUEUE_POSITION');
    expect(() => swapAdjacent(['ა', 'ბ'], 1, -1)).toThrow('INVALID_QUEUE_POSITION');
  });
});
