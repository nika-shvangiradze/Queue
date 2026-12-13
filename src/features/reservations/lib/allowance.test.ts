import { describe, expect, it } from 'vitest';
import {
  allowanceRestoredAfterEarlyCancel,
  cycleChangeResetsPersonalCooldown,
  deriveAllowanceState,
  displayCycleDayState,
  hasImmediateBookableSlots,
} from './allowance';
import type { ReservationItem } from '../api/reservationApi';

const reservation: ReservationItem = {
  id: 'res-1',
  displayName: 'მარიამ ჩიქოვანი',
  startAt: '2026-12-17T09:00:00.000Z',
  endAt: '2026-12-17T17:00:00.000Z',
  status: 'confirmed',
  durationMinutes: 480,
  isMine: true,
  canClaim: false,
  freeCancellation: true,
  cooldownUntil: null,
  blockedReason: null,
  cancellationReason: null,
};

describe('reservation allowance states', () => {
  it('shows an unused allowance as 1 / 1', () => {
    const state = deriveAllowanceState({
      serverNow: '2026-12-13T08:00:00.000Z',
      reservation: null,
      nextEligibleAt: null,
      cooldownUntil: null,
    });
    expect(state.kind).toBe('available');
    expect(state.counterLabel).toBe('1 / 1');
    expect(state.remaining).toBe(1);
  });

  it('shows a consumed allowance as 0 / 1 until the personal cooldown ends', () => {
    const state = deriveAllowanceState({
      serverNow: '2026-12-13T08:00:00.000Z',
      reservation: null,
      nextEligibleAt: '2026-12-27T08:00:00.000Z',
      cooldownUntil: '2026-12-27T08:00:00.000Z',
    });
    expect(state.kind).toBe('consumed');
    expect(state.counterLabel).toBe('0 / 1');
    expect(state.nextEligibleAt).toBe('2026-12-27T08:00:00.000Z');
  });

  it('shows an existing confirmed reservation as 0 / 1', () => {
    const state = deriveAllowanceState({
      serverNow: '2026-12-13T08:00:00.000Z',
      reservation,
      nextEligibleAt: null,
      cooldownUntil: null,
    });
    expect(state.kind).toBe('active');
    expect(state.counterLabel).toBe('0 / 1');
    expect(state.reservation?.startAt).toBe(reservation.startAt);
    expect(state.reservation?.endAt).toBe(reservation.endAt);
  });

  it('restores the allowance after early cancellation when no other cooldown applies', () => {
    expect(
      allowanceRestoredAfterEarlyCancel({
        serverNow: '2026-12-13T08:00:00.000Z',
        reservation: null,
        nextEligibleAt: null,
        cooldownUntil: null,
      }),
    ).toBe(true);
    expect(
      allowanceRestoredAfterEarlyCancel({
        serverNow: '2026-12-13T08:00:00.000Z',
        reservation: null,
        nextEligibleAt: '2026-12-20T08:00:00.000Z',
        cooldownUntil: '2026-12-20T08:00:00.000Z',
      }),
    ).toBe(false);
  });

  it('keeps a late cancellation consumed while the cooldown is active', () => {
    const state = deriveAllowanceState({
      serverNow: '2026-12-13T10:00:00.000Z',
      reservation: null,
      nextEligibleAt: '2026-12-27T09:00:00.000Z',
      cooldownUntil: '2026-12-27T09:00:00.000Z',
    });
    expect(state.kind).toBe('consumed');
  });

  it('restores the allowance after the personal cooldown expires', () => {
    const state = deriveAllowanceState({
      serverNow: '2026-12-27T08:00:00.000Z',
      reservation: null,
      nextEligibleAt: '2026-12-27T08:00:00.000Z',
      cooldownUntil: '2026-12-27T08:00:00.000Z',
    });
    expect(state.kind).toBe('available');
    expect(state.counterLabel).toBe('1 / 1');
  });

  it('does not reset the personal cooldown when a new global cycle begins', () => {
    expect(cycleChangeResetsPersonalCooldown()).toBe(false);
    const afterCycleChange = deriveAllowanceState({
      serverNow: '2026-12-27T08:00:00.000Z',
      reservation: null,
      nextEligibleAt: '2027-01-03T08:00:00.000Z',
      cooldownUntil: '2027-01-03T08:00:00.000Z',
      bookingOpen: true,
    });
    expect(afterCycleChange.kind).toBe('consumed');
    expect(afterCycleChange.counterLabel).toBe('0 / 1');
  });

  it('keeps unused allowance distinct from immediate booking availability', () => {
    const allowance = deriveAllowanceState({
      serverNow: '2026-12-24T20:00:00.000Z',
      reservation: null,
      nextEligibleAt: null,
      cooldownUntil: null,
      bookingOpen: false,
    });
    expect(allowance.kind).toBe('available');
    expect(
      hasImmediateBookableSlots(
        [{ date: '2026-12-26', state: 'unavailable', reason: 'cycle_closed', hasReservations: false }],
        '2026-12-26T20:00:00.000Z',
        false,
      ),
    ).toBe(false);
  });
});

describe('calendar day readability states', () => {
  it('marks a fully available day separately from a 48-hour boundary day', () => {
    const earliest = '2026-12-15T08:00:00.000Z';
    expect(
      displayCycleDayState({ date: '2026-12-16', state: 'available', reason: null, hasReservations: false }, earliest),
    ).toBe('available');
    expect(
      displayCycleDayState({ date: '2026-12-15', state: 'available', reason: null, hasReservations: false }, earliest),
    ).toBe('partial');
  });
});
