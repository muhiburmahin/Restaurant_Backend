import type { ReservationStatus } from '@prisma/client';
import type {
  CombinationCandidate,
  ReservationPolicyValues,
  TableCandidate,
} from './reservation-engine';

/**
 * Shared reservation constants, location/policy context shape and
 * deposit outbox payloads. Split out of reservations.service.ts
 * (round 9); reservations.service.ts re-exports the public names so
 * existing imports are unchanged.
 */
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
  /**
   * Episode-scoped slice idempotency base:
   * `reservation-refund:<reservationId>:<cancel|modify|no-show|hold-expired>:v<version>`.
   * The handler validates this shape and refuses anything else.
   */
  idempotencyKey: string;
  /**
   * Legacy fields on events enqueued before round 48B. The handler
   * ignores all of them: amount/forfeit/held are re-derived from DB
   * state (captured payments, succeeded/pending refunds, the
   * deposit-forfeit ledger events, depositRequiredCents, status),
   * and the free-text reason can contain guest PII — which made
   * anonymize's identity scan able to dead-letter the refund event
   * and strand the money (the round-47C order-refund defect, same
   * shape). New payloads carry none of these; enqueue strips them
   * so deferral copies of legacy events do not re-persist them.
   */
  amountCents?: number;
  reason?: string;
  forfeitCents?: number;
  heldAfterCents?: number;
}
export interface DepositIntentPayload {
  reservationId: string;
  /**
   * Legacy fields on events enqueued before round 49B. The handler
   * ignores all of them: the amount due (depositRequiredCents
   * minus deposit credit), the guest code (Stripe
   * description/metadata only) and the idempotency key
   * (`reservation-deposit:<id>:<due>:v<version>`) are re-derived
   * from the DB reservation row. The code is the guest credential
   * (code + phone unlocks guest actions), so persisting it in the
   * outbox row let anonymize's identity scan dead-letter the
   * intent event; the trusted amountCents let a poisoned payload
   * mint a wrong-amount intent. New payloads carry only the id.
   */
  amountCents?: number;
  code?: string;
  idempotencyKey?: string;
}

/**
 * Which account (if any) a new reservation links to.
 * - Guest create: only the verified Bearer token links an account; a
 *   client-supplied dto.userId is ignored entirely (match or mismatch),
 *   so nobody can attach a booking to someone else's account by
 *   guessing their id + phone.
 * - Admin create: staff may link a known customer via dto.userId,
 *   still phone-matched in create() below.
 */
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

