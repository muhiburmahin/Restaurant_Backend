import { HttpStatus } from '@nestjs/common';
import { AppError, ErrorCodes } from '../errors/app-error';

/**
 * Explicit state machines + transition guards (gap-analysis addendum).
 * Domain modules define their maps here / import these and call
 * assertTransition before every status change. Invalid move = typed 409,
 * never a silent no-op.
 */
export type TransitionMap<S extends string> = Readonly<Record<S, readonly S[]>>;

export function canTransition<S extends string>(
  map: TransitionMap<S>,
  from: S,
  to: S,
): boolean {
  return (map[from] ?? []).includes(to);
}

export function assertTransition<S extends string>(
  entity: string,
  map: TransitionMap<S>,
  from: S,
  to: S,
): void {
  if (!canTransition(map, from, to)) {
    throw new AppError(
      ErrorCodes.INVALID_STATE_TRANSITION,
      `${entity} cannot move from ${from} to ${to}. Allowed: ${
        (map[from] ?? []).join(', ') || 'none (final state)'
      }.`,
      HttpStatus.CONFLICT,
      { entity, from, to },
    );
  }
}

export const RESERVATION_TRANSITIONS: TransitionMap<
  'PENDING' | 'CONFIRMED' | 'SEATED' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW'
> = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['SEATED', 'CANCELLED', 'NO_SHOW'],
  SEATED: ['COMPLETED'],
  COMPLETED: [],
  CANCELLED: [],
  NO_SHOW: [],
};

export const ORDER_TRANSITIONS: TransitionMap<
  | 'NEW'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'READY'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'COLLECTED'
  | 'CANCELLED'
> = {
  NEW: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['PREPARING', 'CANCELLED'],
  PREPARING: ['READY', 'CANCELLED'],
  READY: ['OUT_FOR_DELIVERY', 'COLLECTED'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: [],
  COLLECTED: [],
  CANCELLED: [],
};

export const WAITLIST_TRANSITIONS: TransitionMap<
  'WAITING' | 'NOTIFIED' | 'CLAIMED' | 'SEATED' | 'LEFT' | 'EXPIRED' | 'REMOVED'
> = {
  WAITING: ['NOTIFIED', 'LEFT', 'REMOVED', 'EXPIRED'],
  NOTIFIED: ['CLAIMED', 'LEFT', 'EXPIRED', 'REMOVED'],
  CLAIMED: ['SEATED', 'LEFT', 'EXPIRED'],
  SEATED: [],
  LEFT: [],
  EXPIRED: [],
  REMOVED: [],
};

/** Optimistic-concurrency guard for admin-edited aggregates. */
export function assertVersion(
  entity: string,
  currentVersion: number,
  expectedVersion: number | undefined,
): void {
  if (expectedVersion !== undefined && expectedVersion !== currentVersion) {
    throw new AppError(
      ErrorCodes.VERSION_CONFLICT,
      `${entity} was changed by someone else (version ${currentVersion}). Reload and try again.`,
      HttpStatus.CONFLICT,
      { entity, currentVersion, expectedVersion },
    );
  }
}
