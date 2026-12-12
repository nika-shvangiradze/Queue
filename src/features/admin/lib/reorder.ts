export function moveQueueItem<T>(items: readonly T[], fromPosition: number, toPosition: number): T[] {
  if (
    !Number.isInteger(fromPosition) ||
    !Number.isInteger(toPosition) ||
    fromPosition < 1 ||
    toPosition < 1 ||
    fromPosition > items.length ||
    toPosition > items.length ||
    fromPosition === toPosition
  ) {
    throw new Error('INVALID_QUEUE_POSITION');
  }

  const next = items.slice();
  const [moved] = next.splice(fromPosition - 1, 1);
  next.splice(toPosition - 1, 0, moved as T);
  return next;
}

export function swapAdjacent<T>(items: readonly T[], position: number, direction: -1 | 1): T[] {
  return moveQueueItem(items, position, position + direction);
}

export function positionsAreConsecutive(length: number): number[] {
  return Array.from({ length }, (_, index) => index + 1);
}
