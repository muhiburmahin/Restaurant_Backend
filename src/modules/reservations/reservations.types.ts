import type { ReservationStatus } from '@prisma/client';
import type {
  CombinationCandidate,
  ReservationPolicyValues,
  TableCandidate,
} from './reservation-engine';

/** Minutes a PENDING (deposit-unpaid) reservation holds its table. */
export const HOLD_MINUTES = 15;
/** Max simultaneous active bookings one phone may hold for one seating. */
export const MAX_ACTIVE_PER_PHONE_PER_SLOT = 2;
export const ACTIVE_STATUSES: ReservationStatus[] = ['PENDING', 'CONFIRMED', 'SEATED'];
export const DEPOSIT_REFUND_EVENT = 'reservation.deposit_refund_requested';
export const DEPOSIT_INTENT_EVENT = 'reservation.deposit_intent_requested';
export const DEPOSIT_FORFEIT_EVENT = 'reservation.deposit_forfeited';

export interface LocationContext {
  location: { id: string; slug: string; name: string; timezone: string; isComingSoon: boolean };
  reservationsEnabled: boolean;
  policy: ReservationPolicyValues;
  freeCancelHours: number;
  lateCancelFeeCents: number;
  noShowFeeCents: number;
  noShowForfeitsDeposit: boolean;
  areas: Array<{
    id: string; slug: string; name: string; capacity: number;
    requiresDeposit: boolean; sortOrder: number;
  }>;
  tables: TableCandidate[];
  combinations: CombinationCandidate[];
}

export interface DepositRefundPayload {
  reservationId: string;
  actorId?: string;
  idempotencyKey: string;
  amountCents?: number;
  reason?: string;
  forfeitCents?: number;
  heldAfterCents?: number;
}
export interface DepositIntentPayload {
  reservationId: string;
  amountCents?: number;
  code?: string;
  idempotencyKey?: string;
}

export function reservationLinkCandidate(opts: {
  admin: boolean;
  dtoUserId?: string;
  authUserId: string | null;
}): { kind: 'account' | 'admin-claim' | 'guest'; userId?: string } {
  if (opts.admin) {
    return opts.dtoUserId
      ? { kind: 'admin-claim', userId: opts.dtoUserId }
      : { kind: 'guest' };
  }
  return opts.authUserId
    ? { kind: 'account', userId: opts.authUserId }
    : { kind: 'guest' };
}

export const RESERVATION_STATUSES = [
  'PENDING', 'CONFIRMED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW',
] as const satisfies readonly ReservationStatus[];

