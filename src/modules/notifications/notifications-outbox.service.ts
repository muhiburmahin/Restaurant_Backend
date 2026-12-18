/**
 * Notifications outbox service — listens for finished events (for example a
 * paid order) and turns them into the right guest/staff messages.
 */
import { formatCents } from '../../common/utils/money.util';
import { PrismaService } from '../../database/prisma.service';
import { writeAudit } from '../audit-logs/shared.util';
import { pickupCodeVisible } from '../orders/pricing';
import { localDateOf, localTimeOf } from '../reservations/reservation-engine';
import { EVENT_NOTIFICATIONS } from './notifications.types';
import {
  NotificationsDeliveryService, notificationDedupeKey,
} from './notifications-delivery.service';

/**
 * Round 55B payload shape guards. Money/count values that ride in
 * an outbox payload are display-only in this handler (no money
 * moves here), but a negative/fractional/NaN amount previously
 * rendered verbatim into guest mail ("$-40.00", "$NaN") and a
 * poisoned partySize/waitlistPosition misstates the booking.
 * Only the shapes creation sites write — non-negative integer
 * cents, positive integer counts — survive; anything else is
 * dropped and the aggregate row's value (when it has one) fills in.
 */
const isNonNegativeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;
const isPositiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

/** Payload keys that must never win over the aggregate row (55B). */
const IDENTITY_PAYLOAD_KEYS = [
  'email', 'guestEmail', 'phone', 'guestPhone', 'userId', 'name',
  'guestName', 'firstName', 'code', 'reason', 'pickupCode', 'topic',
  'roleTitle', 'smsConsent', 'ipAddress', 'userAgent',
] as const;

/** Numeric payload keys, validated by shape before any rendering. */
const NON_NEGATIVE_PAYLOAD_NUMBERS = [
  'quoteTotalCents', 'depositCents', 'depositRequiredCents',
  'totalCents', 'amountCents', 'giftCardRestoredCents',
  'pointsRestored', 'depositRefundCents', 'depositForfeitCents',
  'additionalDepositDueCents', 'freeCancelHours',
  // Round 57B: these rode the payload with no shape guard at all.
  'noShowFeeCents', 'totalRefundedCents',
] as const;
const POSITIVE_PAYLOAD_NUMBERS = [
  'partySize', 'guests', 'waitlistPosition', 'holdMinutes',
] as const;

/**
 * Round 57B creation-side clamps, re-applied at drain so a
 * poisoned snapshot cannot render a value creation could never
 * have written: freeCancelHours is clamped 0..720 in
 * reservation-context, waitlist holdMinutes 1..240 in
 * waitlist-context policy(), noShowFeeCents 0..1,000,000 in
 * reservation-context.
 */
const FREE_CANCEL_HOURS_MAX = 720;
const HOLD_MINUTES_MAX = 240;
const NO_SHOW_FEE_CENTS_MAX = 1_000_000;

/** Round 57B transition/enum snapshots an admin template may render. */
const RESERVATION_STATUS_SNAPSHOT = new Set([
  'PENDING', 'CONFIRMED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW',
]);
const ORDER_STATUS_SNAPSHOT = new Set([
  'NEW', 'ACCEPTED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY',
  'DELIVERED', 'COLLECTED', 'CANCELLED',
]);

/**
 * Round 57B linkage ids: the aggregate id is the only id a
 * template may render, under the key creation used for that
 * aggregate. A payload id naming another row (or a linkage id
 * for a different aggregate, e.g. paymentId on a guest mail) is
 * deleted, never rendered. eventId/areaId/tableId are bound
 * separately below (derived from the aggregate/table row).
 */
const AGGREGATE_ID_KEYS: Record<string, string> = {
  Reservation: 'reservationId',
  Order: 'orderId',
  Enquiry: 'enquiryId',
  EventBooking: 'bookingId',
  WaitlistEntry: 'waitlistEntryId',
  JobApplication: 'applicationId',
  NewsletterSubscriber: 'subscriberId',
  ContactMessage: 'contactMessageId',
  Review: 'reviewId',
  Payment: 'paymentId',
  GiftCard: 'giftCardId',
};
const LINKAGE_ID_KEYS = [
  ...new Set(Object.values(AGGREGATE_ID_KEYS)),
  'eventId', 'areaId', 'tableId',
] as const;

/** Careers transition snapshot values the status template may render. */
const APPLICATION_STATUS_SNAPSHOT = new Set([
  'NEW', 'REVIEWING', 'INTERVIEW', 'HIRED', 'REJECTED',
]);

/**
 * Round 56B: a newsletter signed link may render only in the exact
 * shape creation mints (public-content-inbox newsletterUrl over
 * PUBLIC_WEB_URL || APP_URL, else a relative path). Round 55B
 * checked the path substring only, so a same-path foreign-host URL
 * in a poisoned payload still mailed a phishing link from the
 * restaurant sender to the aggregate subscriber. Now: when a base
 * is configured the candidate must be an absolute URL on that
 * exact origin + base path with a single non-empty token param
 * (no credentials, extra params or fragment — creation writes
 * none); when no base is configured creation mints relative
 * links, so only the relative shape renders and any absolute
 * URL is by construction not one creation wrote. A mismatch
 * drops the variable, which delivery treats as a missing
 * critical variable and fails visibly instead of sending.
 */
function isMintedNewsletterLink(
  value: unknown,
  path: string,
  base: string,
): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  // Token is base64url payload + '.' + base64url HMAC (helpers);
  // the charset check only keeps whitespace/markup out of the
  // rendered link — authenticity is the HMAC check at click time.
  const tokenShape = /^[A-Za-z0-9._-]+$/;
  if (!base) {
    const prefix = `${path}?token=`;
    return value.startsWith(prefix)
      && tokenShape.test(value.slice(prefix.length));
  }
  let baseUrl: URL;
  let url: URL;
  try {
    baseUrl = new URL(base);
    url = new URL(value);
  } catch {
    return false;
  }
  const basePath = baseUrl.pathname.replace(/\/$/, '');
  const params = [...url.searchParams.keys()];
  const token = url.searchParams.get('token') ?? '';
  return url.origin === baseUrl.origin
    && !url.username && !url.password && !url.hash
    && url.pathname === `${basePath}${path}`
    && params.length === 1 && params[0] === 'token'
    && tokenShape.test(token);
}

/**
 * Outbox handlers: event-type notifications and the
 * payment.succeeded side-effects for event tickets / enquiry
 * deposits, incl. aggregate recipient resolution.
 * Composed by NotificationsService.
 */
export class NotificationsOutboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly delivery: NotificationsDeliveryService,
    // Round 56B: configured newsletter link base (PUBLIC_WEB_URL
    // || APP_URL, the same config creation mints from), read at
    // drain time so a config change is honoured. Omitted by
    // direct/spec construction: no base means creation minted
    // relative links, so only relative links render (see
    // isMintedNewsletterLink).
    private readonly newsletterLinkBase: () => string = () => '',
  ) {}

  /**
   * Resolve recipient + identity variables from the DB aggregate
   * (round 55B aggregate authority); round 56B the payload
   * contributes only genuinely event-time facts (careers
   * transition status, cleared event hold/waitlist snapshot,
   * signed newsletter link) after shape/host checks — party
   * size, deposit, schedule and refund amount derive from rows.
   */
  async handleOutboxEvent(
    eventType: string,
    aggregateType: string,
    aggregateId: string,
    payload: unknown,
    outboxEventId?: string,
    // Round 53B: advancing DB-anchored now from the outbox handler
    // context (OutboxHandler.nowAt). Every time decision below —
    // stale-reminder drop here, quiet hours / retry stamp /
    // sentAt inside delivery.send — reads it; direct callers
    // (specs) omit it and fall back to the instance clock, the
    // only anchor a non-drain call has.
    nowAt: () => Date = () => new Date(),
  ): Promise<void> {
    // Round 40B: one dedupe key per (event, template, channel) so
    // at-least-once redelivery cannot duplicate a generic
    // notification. Callers without an event id (direct/spec calls)
    // keep the old at-least-once behaviour.
    const dedupeKey = (
      templateKey: string,
      channel: 'EMAIL' | 'SMS',
    ): string | undefined => (outboxEventId
      ? notificationDedupeKey(outboxEventId, templateKey, channel)
      : undefined);
    const mapping = EVENT_NOTIFICATIONS[eventType];
    if (!mapping) return;
    // Poison payload (round 12): enqueue always writes an object, so a
    // non-object payload is corruption — throw so the event retries and
    // dead-letters visibly instead of being silently marked SENT with
    // no notification ever sent.
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error(
        `Outbox event ${eventType} has a non-object payload; refusing to drop it silently.`,
      );
    }
    const data = payload as Record<string, unknown>;
    // Round 19B: payment.alert is staff-only. Branch BEFORE guest
    // recipient resolution — the Payment aggregate resolves to the
    // guest, and an alert about mismatched money must never mail
    // them. Payload contract (payments alertWebhook): { action,
    // outcome, reason?, paymentId?, stripeEventId, eventType,
    // amountCents? }.
    if (eventType === 'payment.alert') {
      await this.handlePaymentAlert(aggregateType, aggregateId, data, outboxEventId, nowAt);
      return;
    }
    // Round 15: a reminder drained late (jobs down / backoff) must
    // not text the guest after seating, nor after the reservation
    // was cancelled/completed while the event sat claimed. The
    // cancel paths delete PENDING reminders; this re-check covers
    // PROCESSING/late-drain races. Skipping is success (SENT), not
    // a retryable failure.
    if (eventType === 'reservation.reminder') {
      // Round 54C: aggregate, not payload — a payload
      // reservationId naming another guest's upcoming booking
      // must not keep this reminder alive (or kill it).
      // Round 56B: payload startsAt no longer pre-judges either —
      // a poisoned past startsAt killed a live reminder before
      // the row check below could run; the row's startsAt is
      // the only liveness judge.
      const reservationId = aggregateId;
      const current = await this.prisma.reservation.findUnique({
        where: { id: reservationId },
        select: { status: true, startsAt: true },
      });
      if (
        !current ||
        (current.status !== 'PENDING' && current.status !== 'CONFIRMED') ||
        current.startsAt.getTime() <= nowAt().getTime()
      ) {
        return;
      }
    }
    // Round 55B aggregate authority, completing 54C: 54C pinned
    // resolveAggregate to aggregateId, but the payload still won
    // whenever it carried identity itself — a poisoned payload
    // email/phone/code/name/userId redirected the aggregate
    // guest's code (a credential), pickupCode, quote or signed
    // newsletter link to another address, and a payload smsConsent
    // overrode a withdrawn waitlist consent. Creation sites have
    // stripped identity from payloads since rounds 49B-53C and
    // always set aggregateId to the row the event is about, so
    // recipient + identity now derive from that row ONLY; a
    // missing/anonymized row resolves to no recipient (logged
    // below) instead of falling back to payload identity. This
    // supersedes the round-49B/51B/52B/53C "legacy payload wins"
    // pins: legacy in-flight rows still send, to the aggregate
    // row's own address with its own code.
    const resolved = await this.resolveAggregate(aggregateType, aggregateId);
    const email = resolved.email;
    const phone = resolved.phone;
    const userId = resolved.userId;
    const variables: Record<string, unknown> = { ...data };
    for (const key of IDENTITY_PAYLOAD_KEYS) delete variables[key];
    for (const key of NON_NEGATIVE_PAYLOAD_NUMBERS) {
      if (!isNonNegativeInt(variables[key])) delete variables[key];
    }
    for (const key of POSITIVE_PAYLOAD_NUMBERS) {
      if (!isPositiveInt(variables[key])) delete variables[key];
    }
    // Round 56B snapshot audit (completing 55B). Aggregate
    // variables win over payload snapshots of the same fact
    // (name/code/reason/pickupCode/topic/roleTitle, enquiry quote
    // + deposit, order total — and now party size, deposit
    // required and reservation schedule, which the aggregate row
    // carries authoritatively at drain time). Undefined aggregate
    // values delete the payload copy too: an anonymized row's
    // null cancelReason must not resurrect a payload reason, and
    // a non-visible order status must not render a payload
    // pickupCode. What still rides the payload, and why:
    // - careers status: genuinely event-time — the transition
    //   this mail announces; the row may have moved on, and
    //   deriving would make an earlier mail announce a later
    //   status. Enum-guarded; a poisoned valid-enum status is
    //   the documented residual (no DB row records the
    //   transition this event was minted for).
    // - event holdExpiresAt/waitlistPosition: the row wins while
    //   it still carries the value; the creation snapshot is
    //   only a fallback once the row cleared it (paid/cancelled/
    //   promoted before drain), where row-only would render a
    //   blank deadline/position in an already-stale mail.
    //   Shape-guarded; snapshot-only rendering after the row
    //   cleared is the documented residual.
    // - payment refund amount: derived from the bound Refund
    //   row(s) below, never the payload delta.
    delete variables.partySize;
    delete variables.guests;
    delete variables.depositRequiredCents;
    delete variables.startsAt;
    delete variables.holdExpiresAt;
    delete variables.waitlistPosition;
    // {deposit}/{quoteTotal}/{total} derive from the aggregate
    // row (enquiry deposit+quote, order total, reservation
    // required deposit below); payload copies — including the
    // paid-amount depositCents snapshot on reservation.confirmed
    // — never render. Default templates render {deposit} for a
    // reservation only on hold_created, where required is
    // exactly what creation snapshot.
    delete variables.depositCents;
    delete variables.quoteTotalCents;
    delete variables.totalCents;
    for (const [k, v] of Object.entries(resolved.variables)) {
      if (v === undefined) delete variables[k];
      else variables[k] = v;
    }
    if (
      aggregateType === 'JobApplication'
      && typeof data.status === 'string'
      && APPLICATION_STATUS_SNAPSHOT.has(data.status)
    ) {
      variables.status = data.status;
    }
    if (
      aggregateType === 'EventBooking'
      && variables.holdExpiresAt === undefined
      && typeof data.holdExpiresAt === 'string'
      && !Number.isNaN(new Date(data.holdExpiresAt).getTime())
    ) {
      variables.holdExpiresAt = data.holdExpiresAt;
    }
    if (
      aggregateType === 'EventBooking'
      && variables.waitlistPosition === undefined
      && isPositiveInt(data.waitlistPosition)
    ) {
      variables.waitlistPosition = data.waitlistPosition;
    }
    // Round 56B: refund/duplicate amount derives from DB rows.
    // payment.refunded aggregates on the Payment; the payload
    // refundId (admin path) / refundIds (provider-sync path,
    // where one delta can span several ledger rows) are linkage
    // only — each named row must belong to the aggregate payment
    // and be SUCCEEDED, and the rendered amount is their sum.
    // Legacy payloads without ids keep the shape-guarded delta
    // capped at the payment's total succeeded refunds, so a
    // poisoned delta can never overstate money actually
    // refunded (understatement within that cap is the legacy
    // residual; new payloads always carry ids).
    // duplicate_paid/paid_after_cancel aggregate on the Order/
    // Reservation; the payload paymentId must link back to that
    // aggregate and the amount is that payment row's amount.
    // Anything unbound renders no amount rather than a poisoned
    // one. Other events: the aggregate row's amountCents (when
    // it supplies one) stands; the payload copy never wins.
    if (eventType === 'payment.refunded' && aggregateType === 'Payment') {
      const derived = await this.refundDeltaCents(aggregateId, data);
      if (derived.delta === undefined) delete variables.amountCents;
      else variables.amountCents = derived.delta;
      // Round 57B: totalRefundedCents/fullyRefunded rode the same
      // payload unguarded; both derive from the succeeded-refund
      // ledger (and the payment row amount) instead. A missing
      // refund delegate is a spec double only — the shape-guarded
      // snapshot then stands, as in refundDeltaCents.
      if (derived.total !== undefined) {
        variables.totalRefundedCents = derived.total;
        if (isNonNegativeInt(resolved.variables.amountCents)) {
          variables.fullyRefunded = derived.total
            >= resolved.variables.amountCents;
        } else {
          delete variables.fullyRefunded;
        }
      } else if (typeof variables.fullyRefunded !== 'boolean') {
        delete variables.fullyRefunded;
      }
    } else if (
      eventType === 'payment.duplicate_paid'
      || eventType === 'payment.paid_after_cancel'
    ) {
      const derived = await this.boundPaymentAmountCents(
        aggregateType, aggregateId, data,
      );
      if (derived === undefined) delete variables.amountCents;
      else variables.amountCents = derived;
    } else if (aggregateType !== 'Payment') {
      delete variables.amountCents;
    }
    // Round 57B: remaining payload display variables. Default
    // templates render none of these, but an admin template may
    // render any variable, so each is derived, ledger-capped or
    // bounded to what creation could have written:
    // - freeCancelHours (reservation presenter, from location
    //   cancellation policy at event time): promise-time terms —
    //   the confirmation states the window the guest booked
    //   under and the cancel mail the window actually applied,
    //   so deriving today's policy at drain could misstate both
    //   if policy changed in between. Snapshot kept, bounded to
    //   the creation clamp, Reservation aggregate only.
    //   OWNER-POLICY FLAG: if the owner would rather mails
    //   always state current policy, that is a policy decision,
    //   not made here.
    // - holdMinutes (waitlist notify, from waitlist policy):
    //   likewise the hold promised at notify; current policy
    //   could differ at drain. Snapshot bounded to the creation
    //   clamp and capped by the row's notifiedAt->holdExpiresAt
    //   window while the row carries it (extensions only widen
    //   that window, so the cap never trims an honest value).
    //   Row cleared (seated/expired): bounded snapshot is the
    //   residual, as with event holdExpiresAt in 56B.
    // - noShowFeeCents (admin status payload, policy snapshot):
    //   bounded to the creation clamp, Reservation only.
    // - additionalDepositDueCents (modify): derived exactly as
    //   the deposit-intent handler derives due —
    //   depositRequiredCents minus deposit credit (captured -
    //   succeeded refunds - forfeit ledger). Paid since the
    //   modify reads 0 due, never a stale demand.
    // - depositForfeitCents (cancel/modify/no-show episode):
    //   event-time delta, capped at the total forfeit ledger
    //   (reservation.deposit_forfeited rows written in the same
    //   transactions). Poison can overstate the episode only up
    //   to money actually forfeited on this reservation.
    // - depositRefundCents (cancel/no-show episode): event-time
    //   delta (the refund may still be queued at drain), capped
    //   at captured deposit minus total forfeits — the most that
    //   can ever return to this guest. Poison within that cap
    //   (e.g. re-claiming an earlier modify refund) is the
    //   documented residual; no ledger row binds the episode.
    // - giftCardRestoredCents (order cancel delta): capped at
    //   the order's gift-card REFUND ledger total and at
    //   giftCardAppliedCents. A prior refundRedemption restore
    //   counts in that ledger, so poison can re-claim it as the
    //   cancel delta — bounded by money actually restored for
    //   this order, never beyond.
    // - pointsRestored (order cancel): capped at the loyalty
    //   ADMIN_ADJUST ledger for this order and at
    //   pointsRedeemed. Creation wrote pointsRedeemed even when
    //   no loyalty account existed to restore into; the ledger
    //   cap renders 0 then, which is the truth.
    // Missing ledger delegates are spec doubles only (the Prisma
    // client always provides them); the shape-guarded snapshot
    // then stands, mirroring 56B's refund fallback.
    if (
      aggregateType !== 'Reservation'
      || !isNonNegativeInt(variables.freeCancelHours)
      || variables.freeCancelHours > FREE_CANCEL_HOURS_MAX
    ) {
      delete variables.freeCancelHours;
    }
    if (
      aggregateType !== 'WaitlistEntry'
      || !isPositiveInt(variables.holdMinutes)
      || variables.holdMinutes > HOLD_MINUTES_MAX
    ) {
      delete variables.holdMinutes;
    } else if (resolved.holdWindowMinutes !== undefined) {
      variables.holdMinutes = Math.min(
        variables.holdMinutes, resolved.holdWindowMinutes,
      );
      if (!isPositiveInt(variables.holdMinutes)) {
        delete variables.holdMinutes;
      }
    }
    if (
      aggregateType !== 'Reservation'
      || !isNonNegativeInt(variables.noShowFeeCents)
    ) {
      delete variables.noShowFeeCents;
    } else {
      variables.noShowFeeCents = Math.min(
        variables.noShowFeeCents, NO_SHOW_FEE_CENTS_MAX,
      );
    }
    if (eventType !== 'payment.refunded') {
      delete variables.totalRefundedCents;
      delete variables.fullyRefunded;
    }
    // Transition/actor snapshots: genuinely event-time (no order
    // status-history row exists; reservation history is not
    // bound to this event), so enum/boolean shape is the bound.
    // A poisoned valid-enum toStatus on order.status_changed can
    // still trigger the ready text early via the facade gate —
    // pickupCode stays row-gated (52B) — documented residual.
    const statusSnapshot = aggregateType === 'Reservation'
      ? RESERVATION_STATUS_SNAPSHOT
      : aggregateType === 'Order'
        ? ORDER_STATUS_SNAPSHOT
        : null;
    for (const key of ['fromStatus', 'toStatus'] as const) {
      if (
        !statusSnapshot
        || typeof variables[key] !== 'string'
        || !statusSnapshot.has(variables[key])
      ) {
        delete variables[key];
      }
    }
    for (const key of ['byGuest', 'eventCancelled', 'promotedFromWaitlist'] as const) {
      if (typeof variables[key] !== 'boolean') delete variables[key];
    }
    if (aggregateType !== 'Order' && aggregateType !== 'Enquiry') {
      delete variables.type;
    }
    if (aggregateType !== 'JobApplication') {
      // {status} is the careers transition snapshot only.
      delete variables.status;
    }
    if (aggregateType !== 'Reservation') {
      delete variables.date;
      delete variables.time;
    }
    // Pre-formatted money/brand strings are never payload facts:
    // {deposit}/{quoteTotal}/{total}/{amount} are formatted
    // below from derived cents, {restaurantName} is the brand.
    delete variables.deposit;
    delete variables.quoteTotal;
    delete variables.total;
    delete variables.amount;
    delete variables.restaurantName;
    if (aggregateType !== 'Reservation') {
      // areaName/areaSlug/timezone derive from the reservation
      // row (resolveAggregate); payload copies elsewhere are
      // unbound display strings.
      delete variables.areaName;
      delete variables.areaSlug;
      delete variables.timezone;
    }
    // Internal provenance / sibling-handler facts never render.
    delete variables.source;
    delete variables.currency;
    delete variables.stub;
    delete variables.purpose;
    // Linkage ids render only as the aggregate id (see
    // AGGREGATE_ID_KEYS); eventId/areaId derive from the
    // aggregate row in resolveAggregate, tableId is validated
    // with tableLabel below.
    for (const key of LINKAGE_ID_KEYS) {
      if (!(key in variables)) continue;
      // eventId/areaId already derive from the aggregate row
      // (resolveAggregate overwrites/deletes the payload copy);
      // on any other aggregate they are unbound.
      if (key === 'eventId' && aggregateType === 'EventBooking') continue;
      if (key === 'areaId' && aggregateType === 'WaitlistEntry') continue;
      if (AGGREGATE_ID_KEYS[aggregateType] === key) {
        variables[key] = aggregateId;
      } else {
        delete variables[key];
      }
    }
    if (aggregateType === 'Reservation') {
      await this.capReservationDepositDisplay(
        aggregateId, data, variables,
      );
    } else {
      delete variables.additionalDepositDueCents;
      delete variables.depositRefundCents;
      delete variables.depositForfeitCents;
    }
    if (aggregateType === 'Order') {
      await this.capOrderRestoreDisplay(aggregateId, data, variables);
    } else {
      delete variables.giftCardRestoredCents;
      delete variables.pointsRestored;
      delete variables.promisedAt;
      delete variables.paymentStatus;
    }
    if (aggregateType === 'WaitlistEntry') {
      await this.deriveWaitlistTableDisplay(data, variables);
    } else {
      delete variables.tableLabel;
      delete variables.tableId;
    }
    // Round 56B: reservation date/time derive from the row's
    // startsAt (resolveAggregate), never payload startsAt/date/
    // time copies a poisoned row could disagree with. Stored
    // UTC, displayed in restaurant time: slicing the ISO string
    // told a 19:00 EST guest "tomorrow at 00:00".
    if (typeof variables.startsAt === 'string') {
      const startsAt = new Date(variables.startsAt);
      if (!Number.isNaN(startsAt.getTime())) {
        variables.date = localDateOf(startsAt);
        variables.time = localTimeOf(startsAt);
      } else {
        delete variables.startsAt;
      }
    } else {
      delete variables.startsAt;
    }
    // Newsletter signed links are payload linkage by design (the
    // token is HMAC-minted at creation and stored nowhere else;
    // round 53C), but only a link creation could have minted —
    // configured base origin/path, or the relative shape when no
    // base is configured — may render (round 56B host check; see
    // isMintedNewsletterLink). Dropping a foreign/malformed link
    // fails visibly in delivery (missing critical variable)
    // instead of mailing it.
    const linkPath = eventType === 'newsletter.confirmation_requested'
      ? '/newsletter/confirm'
      : eventType === 'newsletter.subscribed'
        ? '/newsletter/unsubscribe'
        : null;
    for (const key of ['confirmUrl', 'unsubscribeUrl'] as const) {
      if (
        !linkPath
        || (key === 'confirmUrl') !== (linkPath === '/newsletter/confirm')
        || !isMintedNewsletterLink(
          variables[key], linkPath, this.newsletterLinkBase(),
        )
      ) {
        delete variables[key];
      }
    }
    if (isNonNegativeInt(variables.quoteTotalCents)) {
      variables.quoteTotal = formatCents(variables.quoteTotalCents);
    }
    if (isNonNegativeInt(variables.depositCents)) {
      variables.deposit = formatCents(variables.depositCents);
    }
    // Round 56B: depositRequiredCents derives from the
    // reservation row (booking.hold_created renders {deposit}).
    if (
      variables.deposit === undefined
      && isNonNegativeInt(variables.depositRequiredCents)
    ) {
      variables.deposit = formatCents(variables.depositRequiredCents);
    }
    if (isNonNegativeInt(variables.totalCents)) {
      variables.total = formatCents(variables.totalCents);
    }
    if (isNonNegativeInt(variables.amountCents)) {
      variables.amount = formatCents(variables.amountCents);
    }

    if (eventType === 'contact.message.received') {
      // Staff alert first; guest acknowledgement second. The guest address
      // in the payload must never be the only recipient.
      const staffEmail = await this.staffEmail();
      if (staffEmail) {
        await this.delivery.send({
          templateKey: 'contact.received', channel: 'EMAIL', to: staffEmail,
          variables, relatedType: aggregateType, relatedId: aggregateId,
          internal: true, dedupeKey: dedupeKey('contact.received', 'EMAIL'), nowAt,
        });
      } else {
        await this.delivery.log(
          {
            templateKey: 'contact.received', channel: 'EMAIL', to: 'unconfigured',
            relatedType: aggregateType, relatedId: aggregateId,
            dedupeKey: dedupeKey('contact.received', 'EMAIL'), nowAt,
          },
          'FAILED', null, '',
          'No staff email configured (notifications.config staffEmail / restaurant profile)',
        );
      }
      if (email) {
        await this.delivery.send({
          templateKey: 'contact.acknowledged', channel: 'EMAIL', to: email,
          variables, userId, relatedType: aggregateType, relatedId: aggregateId,
          dedupeKey: dedupeKey('contact.acknowledged', 'EMAIL'), nowAt,
        });
      }
      return;
    }

    // Waitlist SMS consent: round 16 fell back to the stored
    // entry when the payload omitted smsConsent; round 55B the
    // entry row is the only authority — a payload smsConsent:true
    // (legacy snapshot or poisoned) must not text a guest who has
    // since withdrawn, and payload consent on non-waitlist events
    // is ignored entirely (delivery's consent records govern).
    const smsConsent = aggregateType === 'WaitlistEntry'
      ? resolved.smsConsent ?? false
      : undefined;
    let attempted = 0;
    let consentSkipped = 0;
    for (const channel of mapping.channels) {
      // Round 53C: consent first — an anonymized waitlist row has
      // both consent false and a placeholder phone, and the log
      // should read SKIPPED_NO_CONSENT, not a resolution failure.
      if (channel === 'SMS' && smsConsent === false) {
        consentSkipped++;
        continue;
      }
      const to = channel === 'EMAIL' ? email : phone;
      if (!to) continue;
      attempted++;
      await this.delivery.send({
        templateKey: mapping.templateKey,
        channel,
        to,
        variables,
        userId,
        relatedType: aggregateType,
        relatedId: aggregateId,
        marketing: mapping.marketing,
        urgent: mapping.urgent,
        dedupeKey: dedupeKey(mapping.templateKey, channel),
        nowAt,
      });
    }
    if (attempted === 0) {
      // Round 37C: was a silent drop — the event was marked SENT
      // with no notification and no log row (aggregate deleted /
      // anonymized, payload without contact details). Log visibly
      // so admin can see and retry/fix the source data.
      await this.delivery.log(
        {
          templateKey: mapping.templateKey,
          channel: mapping.channels[0] ?? 'EMAIL',
          to: 'unconfigured',
          relatedType: aggregateType,
          relatedId: aggregateId,
          dedupeKey: dedupeKey(
            mapping.templateKey, mapping.channels[0] ?? 'EMAIL',
          ),
          nowAt,
        },
        consentSkipped > 0 ? 'SKIPPED_NO_CONSENT' : 'FAILED',
        null,
        '',
        consentSkipped > 0
          ? 'SMS consent not given for this event'
          : `No recipient resolved for ${eventType} (${aggregateType} ${aggregateId})`,
      );
    }
  }

  /** Staff inbox: notifications.config staffEmail, else restaurant profile. */
  private async staffEmail(): Promise<string | undefined> {
    const config = await this.delivery.getConfig();
    if (config.staffEmail) return config.staffEmail;
    const profile = await this.prisma.restaurantProfile.findFirst({
      select: { email: true },
    });
    return profile?.email ?? undefined;
  }

  /**
   * Round 19B: staff alert for payment.webhook_mismatch /
   * payment.dispute_reinstated / payment.refund_failed_after_recorded
   * (audit-only until payments emits 'payment.alert' from
   * alertWebhook). Internal send (guest consent/quiet hours do not
   * apply). Deduped on the Stripe event id: outbox delivery is
   * at-least-once (claim reclaim after a crash), and the same
   * mismatch must not alert twice — the stored log body carries
   * the event id, so a SENT/QUEUED row for it is proof of alert.
   */
  private async handlePaymentAlert(
    aggregateType: string,
    aggregateId: string,
    data: Record<string, unknown>,
    outboxEventId?: string,
    nowAt: () => Date = () => new Date(),
  ): Promise<void> {
    // Round 40B: per-event dedupe on top of the stripeEventId body
    // dedupe below (which still guards distinct events for the
    // same Stripe event).
    const dedupeKey = outboxEventId
      ? notificationDedupeKey(outboxEventId, 'payment.alert', 'EMAIL')
      : undefined;
    const str = (key: string, fallback: string): string =>
      typeof data[key] === 'string' && data[key] ? data[key] : fallback;
    const stripeEventId = str('stripeEventId', '');
    if (stripeEventId) {
      const existing = await this.prisma.notificationLog.findFirst({
        where: {
          templateKey: 'payment.alert',
          // Round 55B: scope the body dedupe to this aggregate —
          // a payload stripeEventId copied from another payment's
          // alert must not suppress this payment's staff alert.
          // (Unknown-payment alerts aggregate on the Stripe event
          // id itself, so their redelivery still dedupes.)
          relatedId: aggregateId,
          status: { in: ['SENT', 'STUBBED', 'QUEUED'] },
          body: { contains: stripeEventId },
        },
        select: { id: true },
        // Round 55C index audit: templateKey + relatedId + status
        // + body-contains has no serving index ((channel, status,
        // createdAt) / (toAddress) only), so each alert seq-scans
        // the log table. Migration 0008 (owner decision):
        // NotificationLog (templateKey, relatedId, status) narrows
        // to this aggregate's alert rows; the body contains then
        // filters a handful of rows (a trigram index on body is
        // not worth it at single-restaurant volume).
        // Round 37C: no silent catch — a failed dedupe lookup must
        // retry via outbox backoff, not risk a duplicate staff alert.
      });
      if (existing) return;
    }
    const variables: Record<string, unknown> = {
      action: str('action', 'payment.alert'),
      outcome: str('outcome', 'alert'),
      reason: str('reason', 'see audit log'),
      // Round 54C: the alert is about the aggregate payment; a
      // payload paymentId naming another payment misdirects staff.
      paymentId: aggregateId,
      stripeEventId: stripeEventId || 'unknown',
      eventType: str('eventType', 'unknown'),
      // Round 55B shape guard: display-only, but a negative/
      // fractional/NaN payload amount must not render as money.
      amount: isNonNegativeInt(data.amountCents)
        ? formatCents(data.amountCents)
        : 'unknown',
    };
    const staffEmail = await this.staffEmail();
    if (!staffEmail) {
      await this.delivery.log(
        {
          templateKey: 'payment.alert', channel: 'EMAIL', to: 'unconfigured',
          relatedType: aggregateType, relatedId: aggregateId, dedupeKey, nowAt,
        },
        'FAILED', null, '',
        'No staff email configured (notifications.config staffEmail / restaurant profile)',
      );
      return;
    }
    await this.delivery.send({
      templateKey: 'payment.alert', channel: 'EMAIL', to: staffEmail,
      variables, relatedType: aggregateType, relatedId: aggregateId,
      internal: true, dedupeKey, nowAt,
    });
  }

  /**
   * Event-ticket / enquiry-deposit payment confirmed (payments module).
   * Idempotent + state-checked (audit finding 13): conditional updates
   * claim the transition exactly once; duplicate deliveries no-op, and a
   * payment landing after cancellation/waitlisting never resurrects the
   * booking (it is audited for refund follow-up instead).
   *
   * Round 40B: deliberately no dedupeKey on these sends. The CAS is
   * the exactly-once gate (only the claim winner reaches send), so
   * a duplicate is already impossible; adding a claim insert would
   * only add a failure point after the CAS, where a throw loses
   * the notification permanently because redelivery CAS-misses.
   */
  async handlePaymentSucceeded(
    payload: unknown,
    // Round 53B: anchored handler now (see handleOutboxEvent);
    // the event-hold expiry predicate below and the confirmation
    // sends' stamps read it. Direct callers fall back to the
    // instance clock.
    nowAt: () => Date = () => new Date(),
    // Round 54C: the drain passes the event aggregate (the
    // payment the settlement transaction marked PAID); when
    // present it is the authority and a payload paymentId
    // naming another guest's captured payment cannot confirm
    // that payment's booking/enquiry instead. Direct callers
    // (specs) omit it and keep the payload contract below.
    aggregatePaymentId?: string,
  ): Promise<void> {
    const data = (payload ?? {}) as Record<string, unknown>;
    // Round 49B payload distrust: this handler confirms seats / a
    // booked enquiry — money-adjacent eligibility — but trusted
    // the payload's eventBookingId/enquiryId outright, so a
    // poisoned row could confirm an unpaid booking. The payload
    // carries no PII/credential (ids, purpose enum, amount,
    // source), and the only creation site (payments settlement)
    // enqueues it in the transaction that marks the payment PAID,
    // so derive linkage + eligibility from the payment row: it
    // must exist, be an event-ticket/enquiry-deposit payment, and
    // still be captured (PAID, or PARTIALLY_REFUNDED where money
    // is still kept; a fully refunded/failed/pending payment
    // confirms nothing and is audited for refund review instead).
    // Payload amount/purpose/source are ignored. A missing
    // paymentId is corruption (every real payload carries one) —
    // throw so the event dead-letters visibly rather than
    // confirming on payload ids alone.
    const paymentId = aggregatePaymentId
      ?? (typeof data.paymentId === 'string' ? data.paymentId : null);
    if (!paymentId) {
      throw new Error(
        'payment.succeeded payload is missing paymentId; refusing to confirm on payload ids alone.',
      );
    }
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      select: {
        id: true, purpose: true, status: true,
        eventBookingId: true, enquiryId: true,
      },
    });
    if (!payment) {
      throw new Error(
        `payment.succeeded for payment ${paymentId} refused: payment is missing.`,
      );
    }
    const captured =
      payment.status === 'PAID' || payment.status === 'PARTIALLY_REFUNDED';
    const eligiblePurpose =
      payment.purpose === 'EVENT_TICKET' || payment.purpose === 'ENQUIRY_DEPOSIT';
    if (!captured || !eligiblePurpose) {
      await writeAudit(this.prisma, {
        action: 'payment.succeeded_ignored',
        entityType: 'Payment', entityId: payment.id,
        after: {
          purpose: payment.purpose, status: payment.status,
          eventBookingId: payment.eventBookingId,
          enquiryId: payment.enquiryId,
          note: 'Payment is not a captured event/enquiry payment; nothing confirmed.',
        },
      });
      return;
    }
    if (typeof payment.eventBookingId === 'string') {
      const eventBookingId = payment.eventBookingId;
      // CAS PENDING_PAYMENT -> CONFIRMED: if the hold already expired
      // and was cancelled, this claims nothing and the payment is
      // audited below for refund review instead of resurrecting seats.
      // The live-hold predicate must be IN the CAS: bookedWhere stops
      // counting an expired hold immediately, so its seats may already
      // have been resold before the expiry sweep cancels the row —
      // confirming on status alone would oversell the event.
      const claimed = await this.prisma.eventBooking.updateMany({
        where: {
          id: eventBookingId,
          status: 'PENDING_PAYMENT',
          paymentStatus: { in: ['PENDING', 'UNPAID', 'FAILED'] },
          totalCents: { gt: 0 },
          OR: [{ holdExpiresAt: { gt: nowAt() } }, { holdExpiresAt: null }],
        },
        data: { status: 'CONFIRMED', paymentStatus: 'PAID', holdExpiresAt: null },
      });
      if (claimed.count === 1) {
        const booking = await this.prisma.eventBooking.findUnique({
          where: { id: eventBookingId },
          // Round 55C: confirmation send reads only these fields.
          select: {
            id: true, guestEmail: true, guestName: true,
            code: true, userId: true,
          },
        });
        if (booking) {
          await this.delivery.send({
            templateKey: 'event.booking.confirmed',
            channel: 'EMAIL',
            to: booking.guestEmail,
            variables: { name: booking.guestName, code: booking.code },
            userId: booking.userId ?? undefined,
            relatedType: 'EventBooking',
            relatedId: booking.id,
            nowAt,
          });
        }
      } else {
        const booking = await this.prisma.eventBooking.findUnique({
          where: { id: eventBookingId },
          select: { id: true, status: true, paymentStatus: true },
        });
        if (booking && booking.paymentStatus !== 'PAID') {
          await writeAudit(this.prisma, {
            action: 'payment.succeeded_ignored',
            entityType: 'EventBooking', entityId: booking.id,
            after: {
              status: booking.status, paymentStatus: booking.paymentStatus,
              note: 'Payment succeeded for a non-confirmable booking; refund review required.',
            },
          });
        }
      }
    }
    if (typeof payment.enquiryId === 'string') {
      const enquiryId = payment.enquiryId;
      const claimed = await this.prisma.enquiry.updateMany({
        where: { id: enquiryId, status: 'QUOTED' },
        data: { status: 'BOOKED', version: { increment: 1 } },
      });
      if (claimed.count === 1) {
        const enquiry = await this.prisma.enquiry.findUnique({
          where: { id: enquiryId },
          select: { id: true, guestEmail: true, guestName: true, code: true },
        });
        if (enquiry) {
          await this.delivery.send({
            templateKey: 'enquiry.booked', channel: 'EMAIL', to: enquiry.guestEmail,
            variables: { name: enquiry.guestName, code: enquiry.code },
            relatedType: 'Enquiry', relatedId: enquiry.id, nowAt,
          });
        }
      }
    }
  }

  /**
   * Round 56B: payment.refunded amount from the Refund ledger.
   * Named refund ids must all belong to the aggregate payment
   * and be SUCCEEDED; their sum is the delta this event
   * announces. No ids (legacy in-flight payload): the
   * shape-guarded payload delta capped at total succeeded
   * refunds. Ids that do not bind: total succeeded refunds
   * (DB truth, never the payload figure). No succeeded refunds
   * at all: undefined — render no amount rather than invent
   * one. A missing refund delegate is a spec double only (the
   * Prisma client always provides it); fall back to the
   * shape-guarded payload there, as with other partial mocks.
   */
  private async refundDeltaCents(
    paymentId: string,
    data: Record<string, unknown>,
  ): Promise<{ delta: number | undefined; total: number | undefined }> {
    const payloadAmount = isNonNegativeInt(data.amountCents)
      ? data.amountCents
      : undefined;
    const refund = this.prisma.refund as
      | { findMany?: unknown }
      | undefined;
    if (typeof refund?.findMany !== 'function') {
      return { delta: payloadAmount, total: undefined };
    }
    const succeeded = await this.prisma.refund.findMany({
      where: { paymentId, status: 'SUCCEEDED' },
      select: { id: true, amountCents: true },
    });
    const total = succeeded.reduce(
      (sum, r) => sum + (isNonNegativeInt(r.amountCents) ? r.amountCents : 0),
      0,
    );
    const ids = new Set<string>();
    if (typeof data.refundId === 'string' && data.refundId) {
      ids.add(data.refundId);
    }
    if (Array.isArray(data.refundIds)) {
      for (const id of data.refundIds) {
        if (typeof id === 'string' && id) ids.add(id);
      }
    }
    if (ids.size > 0) {
      const bound = succeeded.filter((r) => ids.has(r.id));
      if (bound.length === ids.size) {
        return {
          delta: bound.reduce((sum, r) => sum + r.amountCents, 0),
          total,
        };
      }
      return { delta: total > 0 ? total : undefined, total };
    }
    if (payloadAmount === undefined) {
      return { delta: total > 0 ? total : undefined, total };
    }
    return { delta: Math.min(payloadAmount, total), total };
  }

  /**
   * Round 57B: reservation deposit display variables (see the
   * verdict block in handleOutboxEvent). Only runs when the
   * payload carries one of the three; ledger delegates missing
   * = spec double only, shape-guarded snapshot stands.
   */
  private async capReservationDepositDisplay(
    reservationId: string,
    data: Record<string, unknown>,
    variables: Record<string, unknown>,
  ): Promise<void> {
    const keys = [
      'additionalDepositDueCents', 'depositRefundCents',
      'depositForfeitCents',
    ] as const;
    if (!keys.some((key) => key in data)) return;
    const payment = this.prisma.payment as
      | { findMany?: unknown }
      | undefined;
    const outboxEvent = this.prisma.outboxEvent as
      | { findMany?: unknown }
      | undefined;
    if (
      typeof payment?.findMany !== 'function'
      || typeof outboxEvent?.findMany !== 'function'
    ) {
      return;
    }
    const [payments, forfeits] = await Promise.all([
      this.prisma.payment.findMany({
        where: {
          reservationId,
          purpose: 'RESERVATION_DEPOSIT',
          status: { in: ['DEPOSIT_HELD', 'PAID', 'PARTIALLY_REFUNDED'] },
        },
        select: {
          amountCents: true,
          refunds: {
            where: { status: 'SUCCEEDED' },
            select: { amountCents: true },
          },
        },
      }),
      this.prisma.outboxEvent.findMany({
        where: {
          aggregateId: reservationId,
          eventType: 'reservation.deposit_forfeited',
        },
        select: { payload: true },
      }),
    ]);
    const captured = payments.reduce(
      (sum, p) => sum + (isNonNegativeInt(p.amountCents) ? p.amountCents : 0),
      0,
    );
    const succeededRefunds = payments.reduce(
      (sum, p) => sum + (Array.isArray(p.refunds)
        ? p.refunds.reduce(
          (s, r) => s + (isNonNegativeInt(r.amountCents) ? r.amountCents : 0),
          0,
        )
        : 0),
      0,
    );
    const forfeited = forfeits.reduce((sum, e) => {
      const amount = (e.payload as { amountCents?: unknown } | null)
        ?.amountCents;
      return sum + (isPositiveInt(amount) ? amount : 0);
    }, 0);
    if ('additionalDepositDueCents' in data) {
      const required = variables.depositRequiredCents;
      if (isNonNegativeInt(required)) {
        const credit = Math.max(
          0, captured - succeededRefunds - forfeited,
        );
        variables.additionalDepositDueCents = Math.max(
          0, required - credit,
        );
      } else {
        delete variables.additionalDepositDueCents;
      }
    }
    if (isNonNegativeInt(variables.depositForfeitCents)) {
      variables.depositForfeitCents = Math.min(
        variables.depositForfeitCents, forfeited,
      );
    }
    if (isNonNegativeInt(variables.depositRefundCents)) {
      variables.depositRefundCents = Math.min(
        variables.depositRefundCents,
        Math.max(0, captured - forfeited),
      );
    }
  }

  /**
   * Round 57B: order restore display variables plus the order
   * facts creation snapshot (type/paymentStatus/promisedAt),
   * derived from the order row / restore ledgers (see the
   * verdict block in handleOutboxEvent). The extra row fields
   * are fetched only when the payload carries one of these
   * keys, so the common aggregate lookup stays narrow (55C).
   */
  private async capOrderRestoreDisplay(
    orderId: string,
    data: Record<string, unknown>,
    variables: Record<string, unknown>,
  ): Promise<void> {
    const keys = [
      'giftCardRestoredCents', 'pointsRestored', 'type',
      'paymentStatus', 'promisedAt',
    ] as const;
    if (!keys.some((key) => key in data)) return;
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        type: true, paymentStatus: true, promisedAt: true,
        giftCardAppliedCents: true, pointsRedeemed: true,
      },
    });
    if (!order) {
      for (const key of keys) delete variables[key];
      return;
    }
    if ('type' in data) variables.type = order.type;
    if ('paymentStatus' in data) {
      variables.paymentStatus = order.paymentStatus;
    }
    if ('promisedAt' in data) {
      if (order.promisedAt instanceof Date) {
        variables.promisedAt = order.promisedAt.toISOString();
      } else {
        delete variables.promisedAt;
      }
    }
    if (isNonNegativeInt(variables.giftCardRestoredCents)) {
      let cap = isNonNegativeInt(order.giftCardAppliedCents)
        ? order.giftCardAppliedCents
        : 0;
      const giftCardTransaction = this.prisma.giftCardTransaction as
        | { findMany?: unknown }
        | undefined;
      if (typeof giftCardTransaction?.findMany === 'function') {
        const rows = await this.prisma.giftCardTransaction.findMany({
          where: { orderId, type: 'REFUND' },
          select: { amountCents: true },
        });
        const ledger = rows.reduce(
          (sum, r) => sum
            + (isPositiveInt(r.amountCents) ? r.amountCents : 0),
          0,
        );
        cap = Math.min(cap, ledger);
      }
      variables.giftCardRestoredCents = Math.min(
        variables.giftCardRestoredCents, cap,
      );
    }
    if (isNonNegativeInt(variables.pointsRestored)) {
      let cap = isNonNegativeInt(order.pointsRedeemed)
        ? order.pointsRedeemed
        : 0;
      const loyaltyTransaction = this.prisma.loyaltyTransaction as
        | { findMany?: unknown }
        | undefined;
      if (typeof loyaltyTransaction?.findMany === 'function') {
        const rows = await this.prisma.loyaltyTransaction.findMany({
          where: { orderId, type: 'ADMIN_ADJUST' },
          select: { points: true },
        });
        const ledger = rows.reduce(
          (sum, r) => sum + (isPositiveInt(r.points) ? r.points : 0),
          0,
        );
        cap = Math.min(cap, ledger);
      }
      variables.pointsRestored = Math.min(variables.pointsRestored, cap);
    }
  }

  /**
   * Round 57B: waitlist tableLabel derives from the
   * RestaurantTable row the payload tableId names (the binding
   * itself is payload linkage by design, 55B; a different real
   * table still reads as the binding — that residual stands).
   * An unvalidated label never renders.
   */
  private async deriveWaitlistTableDisplay(
    data: Record<string, unknown>,
    variables: Record<string, unknown>,
  ): Promise<void> {
    if (!('tableLabel' in data) && !('tableId' in data)) return;
    const restaurantTable = this.prisma.restaurantTable as
      | { findUnique?: unknown }
      | undefined;
    if (
      typeof data.tableId !== 'string' || !data.tableId
      || typeof restaurantTable?.findUnique !== 'function'
    ) {
      delete variables.tableLabel;
      delete variables.tableId;
      return;
    }
    const table = await this.prisma.restaurantTable.findUnique({
      where: { id: data.tableId },
      select: { id: true, label: true },
    });
    if (!table) {
      delete variables.tableLabel;
      delete variables.tableId;
      return;
    }
    variables.tableId = table.id;
    variables.tableLabel = table.label;
  }

  /**
   * Round 56B: duplicate_paid/paid_after_cancel amount from the
   * payment row the payload names, bound back to the aggregate
   * order/reservation. An unbound or missing payment renders
   * no amount. Missing payment delegate = spec double only.
   */
  private async boundPaymentAmountCents(
    aggregateType: string,
    aggregateId: string,
    data: Record<string, unknown>,
  ): Promise<number | undefined> {
    const payloadAmount = isNonNegativeInt(data.amountCents)
      ? data.amountCents
      : undefined;
    const payment = this.prisma.payment as
      | { findUnique?: unknown }
      | undefined;
    if (typeof payment?.findUnique !== 'function') return payloadAmount;
    if (typeof data.paymentId !== 'string' || !data.paymentId) {
      return undefined;
    }
    const row = await this.prisma.payment.findUnique({
      where: { id: data.paymentId },
      select: { amountCents: true, orderId: true, reservationId: true },
    });
    if (!row) return undefined;
    const bound = aggregateType === 'Order'
      ? row.orderId === aggregateId
      : aggregateType === 'Reservation'
        ? row.reservationId === aggregateId
        : false;
    return bound && isNonNegativeInt(row.amountCents)
      ? row.amountCents
      : undefined;
  }

  private async resolveAggregate(
    aggregateType: string,
    aggregateId: string,
  ): Promise<{
    email?: string; phone?: string; userId?: string;
    smsConsent?: boolean; variables: Record<string, unknown>;
    // Round 57B: waitlist notifiedAt->holdExpiresAt window, the
    // row-side cap for the holdMinutes snapshot (not a template
    // variable itself).
    holdWindowMinutes?: number;
  }> {
    // Round 49B: anonymize scrubs guestPhone to the '0000000'
    // placeholder. Since reservation payloads no longer carry
    // identity, a surviving event resolves its recipient from the
    // scrubbed row — the placeholder must read as "no recipient"
    // (logged FAILED/SKIPPED), never as a number to text.
    const phone = (value: string | null | undefined): string | undefined =>
      value && value !== '0000000' ? value : undefined;
    // Round 54C: derive from the aggregate row only. Payload ids
    // (reservationId/orderId/enquiryId/bookingId) previously won
    // over aggregateId, so a poisoned payload derived the
    // recipient/code/reason/pickupCode from another guest's row
    // and sent it under this event's relatedId. Creation sites
    // always set aggregateId to that same row (the switch below
    // is keyed on aggregateType), so honest rows are unchanged.
    const id = aggregateId;
    // Round 55C: this runs per outbox event (round 55B made the
    // aggregate row the only recipient authority, so it is no
    // longer conditional on payload gaps). One PK lookup per event
    // is the right shape — batching across events would couple
    // handler isolation — but every branch fetched the FULL row
    // (order/reservation/enquiry text columns, gift-card hashes,
    // application cover notes) to read a handful of fields. Each
    // branch now selects exactly what it returns.
    switch (aggregateType) {
      case 'Reservation': {
        const r = await this.prisma.reservation.findUnique({
          where: { id },
          select: {
            guestEmail: true, guestPhone: true, userId: true,
            guestName: true, code: true, partySize: true,
            date: true, time: true, startsAt: true,
            depositRequiredCents: true, cancelReason: true,
            // Round 57B: area/timezone display facts derive from
            // the row, never the presenter payload copies.
            area: { select: { slug: true, name: true } },
            location: { select: { timezone: true } },
          },
        });
        if (!r) return { variables: {} };
        return {
          email: r.guestEmail ?? undefined, phone: phone(r.guestPhone),
          userId: r.userId ?? undefined,
          variables: {
            name: r.guestName, code: r.code, guests: r.partySize,
            date: r.date.toISOString().slice(0, 10), time: r.time,
            // Round 56B: schedule + deposit-required derive from
            // the row; payload snapshots of either never render.
            startsAt: r.startsAt instanceof Date
              ? r.startsAt.toISOString()
              : undefined,
            depositRequiredCents: r.depositRequiredCents,
            areaSlug: r.area?.slug ?? undefined,
            areaName: r.area?.name ?? undefined,
            timezone: r.location?.timezone ?? undefined,
            // Round 49B: {reason} for booking.cancelled templates
            // derives from the row (cancelReason, null after
            // anonymize scrub) — no free text rides in the payload.
            reason: r.cancelReason ?? undefined,
          },
        };
      }
      case 'Order': {
        const o = await this.prisma.order.findUnique({
          where: { id },
          select: {
            guestEmail: true, guestPhone: true, userId: true,
            guestName: true, code: true, totalCents: true,
            cancelReason: true, status: true, pickupCode: true,
          },
        });
        if (!o) return { variables: {} };
        return {
          email: o.guestEmail ?? undefined, phone: phone(o.guestPhone),
          userId: o.userId ?? undefined,
          variables: {
            name: o.guestName, code: o.code, totalCents: o.totalCents,
            // Round 52B: {reason} for order.cancelled templates
            // derives from the row (cancelReason, null after
            // anonymize scrub -> renders empty) — no free text
            // rides in the payload (mirrors Reservation, 49B).
            reason: o.cancelReason ?? undefined,
            // Round 52B: {pickupCode} for order.ready templates
            // derives from the row, gated on the row's current
            // status with the same pickupCodeVisible predicate
            // the creation site applied to the target status —
            // the collection secret is never exposed pre-READY,
            // and a drain after COLLECTED/DELIVERED still
            // renders it while CANCELLED no longer does.
            pickupCode: pickupCodeVisible(o.status)
              ? o.pickupCode ?? undefined
              : undefined,
          },
        };
      }
      case 'Enquiry': {
        const e = await this.prisma.enquiry.findUnique({
          where: { id },
          select: {
            guestEmail: true, guestPhone: true, guestName: true,
            code: true, quoteTotalCents: true, depositDueCents: true,
            // Round 57B: {type} derives from the row.
            type: true,
          },
        });
        if (!e) return { variables: {} };
        return {
          email: e.guestEmail, phone: phone(e.guestPhone),
          variables: {
            name: e.guestName, code: e.code, type: e.type,
            quoteTotalCents: e.quoteTotalCents, depositCents: e.depositDueCents,
          },
        };
      }
      case 'EventBooking': {
        const b = await this.prisma.eventBooking.findUnique({
          where: { id },
          select: {
            guestEmail: true, guestPhone: true, userId: true,
            guestName: true, code: true, holdExpiresAt: true,
            waitlistPosition: true,
            // Round 57B: {eventId} derives from the row.
            eventId: true,
          },
        });
        if (!b) return { variables: {} };
        return {
          email: b.guestEmail, phone: phone(b.guestPhone), userId: b.userId ?? undefined,
          variables: {
            name: b.guestName, code: b.code, eventId: b.eventId,
            // Round 56B: row value wins while present; the
            // creation snapshot is fallback only once cleared.
            holdExpiresAt: b.holdExpiresAt?.toISOString() ?? undefined,
            waitlistPosition: b.waitlistPosition ?? undefined,
          },
        };
      }
      case 'GiftCard': {
        const g = await this.prisma.giftCard.findUnique({
          where: { id },
          select: {
            recipientEmail: true, buyerEmail: true,
            recipientName: true, code: true,
          },
        });
        if (!g) return { variables: {} };
        return {
          email: g.recipientEmail ?? g.buyerEmail ?? undefined,
          variables: { name: g.recipientName ?? 'there', code: g.code },
        };
      }
      case 'WaitlistEntry': {
        const w = await this.prisma.waitlistEntry.findUnique({
          where: { id },
          select: {
            guestPhone: true, smsConsent: true,
            guestName: true, partySize: true,
            // Round 57B: hold window cap + area/hold-expiry
            // display facts derive from the entry row.
            notifiedAt: true, holdExpiresAt: true, areaId: true,
          },
        });
        if (!w) return { variables: {} };
        // Round 53C: anonymize scrubs guestPhone to '0000000' and
        // smsConsent to false; the placeholder is no recipient
        // (was returned raw, so a legacy consent snapshot could
        // text the placeholder number).
        const holdWindowMinutes = w.notifiedAt instanceof Date
          && w.holdExpiresAt instanceof Date
          ? Math.round(
            (w.holdExpiresAt.getTime() - w.notifiedAt.getTime()) / 60_000,
          )
          : undefined;
        return {
          phone: phone(w.guestPhone),
          // Round 55B: consent authority for the SMS gate above.
          smsConsent: w.smsConsent,
          holdWindowMinutes: holdWindowMinutes !== undefined
            && holdWindowMinutes > 0
            ? holdWindowMinutes
            : undefined,
          // Round 56B: guests derives from the entry row too;
          // the payload partySize snapshot never renders.
          variables: {
            name: w.guestName, partySize: w.partySize,
            guests: w.partySize,
            areaId: w.areaId ?? undefined,
            holdExpiresAt: w.holdExpiresAt instanceof Date
              ? w.holdExpiresAt.toISOString()
              : undefined,
          },
        };
      }
      case 'Payment': {
        const payment = await this.prisma.payment.findUnique({
          where: { id },
          select: {
            id: true, amountCents: true,
            order: { select: { guestName: true, guestEmail: true, guestPhone: true, code: true, userId: true } },
            // Round 16: reservation deposit refunds resolved no
            // recipient at all, so payment.refunded emailed nobody.
            reservation: { select: { guestName: true, guestEmail: true, guestPhone: true, code: true, userId: true } },
            eventBooking: { select: { guestName: true, guestEmail: true, guestPhone: true, code: true, userId: true } },
            enquiry: { select: { guestName: true, guestEmail: true, guestPhone: true, code: true } },
            giftCard: { select: { buyerEmail: true, recipientEmail: true, recipientName: true, code: true } },
          },
        });
        if (!payment) return { variables: {} };
        const party = payment.order ?? payment.reservation
          ?? payment.eventBooking ?? payment.enquiry;
        return {
          email: party?.guestEmail ?? payment.giftCard?.buyerEmail
            ?? payment.giftCard?.recipientEmail ?? undefined,
          phone: phone(party?.guestPhone),
          userId: (payment.order?.userId ?? payment.reservation?.userId
            ?? payment.eventBooking?.userId) ?? undefined,
          variables: {
            name: party?.guestName ?? payment.giftCard?.recipientName ?? 'there',
            code: party?.code ?? payment.giftCard?.code ?? payment.id,
            amountCents: payment.amountCents,
          },
        };
      }
      case 'ContactMessage': {
        const m = await this.prisma.contactMessage.findUnique({
          where: { id },
          select: {
            email: true, phone: true, userId: true,
            name: true, code: true, topic: true,
          },
        });
        if (!m) return { variables: {} };
        return {
          email: m.email, phone: phone(m.phone), userId: m.userId ?? undefined,
          variables: { name: m.name, code: m.code, topic: m.topic },
        };
      }
      case 'NewsletterSubscriber': {
        const sub = await this.prisma.newsletterSubscriber.findUnique({
          where: { id },
          select: { email: true, name: true },
        });
        if (!sub) return { variables: {} };
        return { email: sub.email, variables: { name: sub.name ?? 'there' } };
      }
      case 'JobApplication': {
        const app = await this.prisma.jobApplication.findUnique({
          where: { id },
          select: {
            email: true, phone: true, fullName: true, code: true,
            status: true, role: { select: { title: true } },
          },
        });
        if (!app) return { variables: {} };
        return {
          email: app.email, phone: phone(app.phone),
          variables: {
            name: app.fullName, code: app.code, status: app.status,
            roleTitle: app.role?.title ?? 'Talent list',
          },
        };
      }
      case 'Review': {
        // Round 53C: review.recovery_contact payloads carry only
        // the review id; recipient/name derive from the review's
        // user row. Consent is re-checked at drain (creation
        // checked it too): anonymize clears guestConsentContact
        // and scrubs the user, so a surviving event resolves to
        // no recipient and is logged, never sent.
        const review = await this.prisma.review.findUnique({
          where: { id },
          select: {
            guestConsentContact: true, deletedAt: true, userId: true,
            user: {
              select: {
                email: true, phone: true, firstName: true,
                deletedAt: true,
              },
            },
          },
        });
        if (
          !review || review.deletedAt || !review.guestConsentContact
          || !review.user || review.user.deletedAt
        ) {
          return { variables: {} };
        }
        return {
          email: review.user.email,
          phone: phone(review.user.phone),
          userId: review.userId ?? undefined,
          variables: { name: review.user.firstName },
        };
      }
      default:
        return { variables: {} };
    }
  }
}
