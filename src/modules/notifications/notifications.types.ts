import type { NotificationChannel } from '@prisma/client';
import { restaurantName } from '../../config/brand';

export interface NotificationsConfig {
  quietHours: { startHour: number; endHour: number; timezone: string };
  /** Staff inbox for contact-form alerts; falls back to restaurant profile email. */
  staffEmail?: string;
  [key: string]: unknown;
}
export const NOTIFICATIONS_DEFAULTS: NotificationsConfig = {
  quietHours: { startHour: 22, endHour: 8, timezone: 'America/New_York' },
};

/** Built-in fallbacks when no DB template exists (admin templates override). */
export const DEFAULT_TEMPLATES: Record<string, { subject?: string; body: string }> = {
  'booking.confirm': {
    subject: 'Your {restaurantName} reservation {code}',
    body: 'Hi {name}, your table for {guests} on {date} at {time} is confirmed. Code {code}.',
  },
  'booking.cancelled': {
    subject: 'Your {restaurantName} reservation {code} was cancelled',
    body: 'Hi {name}, reservation {code} has been cancelled. We hope to see you another time.',
  },
  'booking.reminder': {
    body: '{restaurantName}: reminder, table for {guests} today at {time}. Code {code}.',
  },
  'waitlist.ready': {
    body: '{restaurantName}: your table is ready. We will hold it for 10 minutes.',
  },
  'order.placed': {
    subject: 'Your {restaurantName} order {code}',
    body: 'Hi {name}, we received order {code}. Total {total}. We will let you know when it is ready.',
  },
  'order.ready': { body: '{restaurantName}: order {code} is ready for pickup.' },
  'order.cancelled': {
    subject: 'Your {restaurantName} order {code} was cancelled',
    body: 'Hi {name}, order {code} has been cancelled.',
  },
  'giftcard.deliver': {
    subject: 'You received an {restaurantName} gift card',
    body: 'Hi {name}, you received a gift card. Reference {code}. It never expires.',
  },
  'enquiry.received': {
    subject: 'We received your {restaurantName} enquiry {code}',
    body: 'Hi {name}, thanks for your enquiry {code}. We reply within 4 hours.',
  },
  'enquiry.quoted': {
    subject: 'Your {restaurantName} quote {code}',
    body: 'Hi {name}, your quote {code} is ready. Total {quoteTotal}, deposit {deposit}.',
  },
  'event.booking.confirmed': {
    subject: 'You are booked: {restaurantName} event {code}',
    body: 'Hi {name}, your event booking {code} is confirmed.',
  },
  'careers.application.received': {
    subject: 'We received your {restaurantName} application {code}',
    body: 'Hi {name}, thanks for applying ({roleTitle}). Reference {code}.',
  },
  'booking.modified': {
    subject: 'Your {restaurantName} reservation {code} was updated',
    body: 'Hi {name}, reservation {code} is now for {guests} on {date} at {time}.',
  },
  'review.recovery': {
    subject: 'Thank you for your feedback',
    body: 'Hi {name}, thank you for telling us about your visit. We would love to make it right.',
  },
  'waitlist.expired': {
    body: '{restaurantName}: your waitlist hold has expired and the table was released. Join the waitlist again any time.',
  },
  'contact.received': {
    subject: 'New {restaurantName} contact message {code} ({topic})',
    body: 'A guest sent a contact message. Reference {code}, topic {topic}, from {name}. Open Admin > Content > Contact inbox to reply.',
  },
  'contact.acknowledged': {
    subject: 'We received your message {code}',
    body: 'Hi {name}, thanks for writing to {restaurantName}. Reference {code}. We reply by email within 1 business day.',
  },
  'newsletter.confirm': {
    subject: 'Confirm your {restaurantName} newsletter subscription',
    body: 'Hi {name}, please confirm your subscription: {confirmUrl} If you did not sign up, ignore this email.',
  },
  'newsletter.welcome': {
    subject: 'Welcome to the {restaurantName} list',
    body: 'Hi {name}, you are subscribed to {restaurantName} news and events. Unsubscribe any time: {unsubscribeUrl}',
  },
  'payment.refunded': {
    subject: 'Your {restaurantName} refund',
    body: 'Hi {name}, a refund of {amount} has been issued to your original payment method. Reference {code}.',
  },
  'careers.application.status': {
    subject: 'Update on your {restaurantName} application {code}',
    body: 'Hi {name}, your application {code} status is now {status}. We will email you with next steps.',
  },
  'event.booking.payment_pending': {
    subject: 'Complete payment for your {restaurantName} event {code}',
    body: 'Hi {name}, your seats for booking {code} are held until {holdExpiresAt}. Complete payment to confirm.',
  },
  'event.booking.promoted': {
    subject: 'Seats opened up: {restaurantName} event {code}',
    body: 'Hi {name}, seats opened up for booking {code}. They are held until {holdExpiresAt} — complete payment to confirm.',
  },
  'event.booking.cancelled': {
    subject: 'Your {restaurantName} event booking {code} was cancelled',
    body: 'Hi {name}, event booking {code} has been cancelled. Any payment will be refunded to the original method.',
  },
  'enquiry.booked': {
    subject: 'Your {restaurantName} event is booked {code}',
    body: 'Hi {name}, your deposit was received and enquiry {code} is booked. We will be in touch with details.',
  },
  // Round-10: these events were emitted with no handler/template and
  // dead-lettered after 5 retries on every completion/no-show.
  'booking.completed': {
    subject: 'Thank you for visiting {restaurantName}',
    body: 'Hi {name}, thank you for dining with us (reservation {code}). We hope to see you again soon.',
  },
  'booking.no_show': {
    subject: 'We missed you at {restaurantName} ({code})',
    body: 'Hi {name}, we held your table for reservation {code} but you did not arrive, so it was released. Please contact us if this was a mistake.',
  },
  'booking.hold_expired': {
    subject: 'Your {restaurantName} reservation hold expired ({code})',
    body: 'Hi {name}, the deposit hold for reservation {code} expired unpaid and the table was released. Please book again or call us.',
  },
  'booking.seated': {
    subject: 'Your {restaurantName} reservation {code}',
    body: 'Hi {name}, your party for reservation {code} has been seated. Enjoy your meal.',
  },
  'waitlist.seated': {
    body: '{restaurantName}: your party has been seated. Enjoy your meal.',
  },
  // Round 15: payment.duplicate_paid / payment.paid_after_cancel were
  // emitted with NO handler, so every duplicate/after-cancel payment
  // retried 5x and dead-lettered, and the guest was never told the
  // extra payment would be refunded.
  'payment.duplicate': {
    subject: 'Your {restaurantName} duplicate payment ({code})',
    body: 'Hi {name}, we received a duplicate payment of {amount} for {code}. The duplicate will be refunded to your original payment method; no action is needed.',
  },
  'payment.paid_after_cancel': {
    subject: 'Your {restaurantName} payment after cancellation ({code})',
    body: 'Hi {name}, we received a payment of {amount} for {code} after it was cancelled. It will be refunded to your original payment method; no action is needed.',
  },
  // Round 16: reservation.hold_created (every deposit booking) was
  // emitted with NO handler/template and dead-lettered after 5
  // retries; the guest was never told a deposit was due.
  'booking.hold_created': {
    subject: 'Complete your {restaurantName} reservation {code}',
    body: 'Hi {name}, your table for {guests} on {date} at {time} is held. Pay the {deposit} deposit to confirm reservation {code}.',
  },
  // Round 16: a waitlisted event booking got no email at all until
  // (maybe) promotion.
  'event.booking.waitlisted': {
    subject: 'You are on the waitlist: {restaurantName} event {code}',
    body: 'Hi {name}, booking {code} is waitlisted at position {waitlistPosition}. We will email you if seats open up; no payment is due yet.',
  },
  // Round 19B: staff-only alert for payment money that did not (or
  // must not yet) apply locally — webhook mismatch, dispute
  // reinstatement, refund failed after being recorded. Routed to
  // the staff inbox by handleOutboxEvent, never to the guest.
  'payment.alert': {
    subject: '[{restaurantName}] Payment alert: {action}',
    body: 'Payment alert {action} ({outcome}). Reason: {reason}. Payment {paymentId}, Stripe event {stripeEventId} ({eventType}), amount {amount}. Open Admin > Audit logs and filter by {action} for reconciliation details; no automatic money movement was made.',
  },
};

/** Event type → template/channel mapping for outbox handlers. */
export const EVENT_NOTIFICATIONS: Record<
  string,
  { templateKey: string; channels: NotificationChannel[]; marketing?: boolean; urgent?: boolean }
> = {
  'reservation.confirmed': { templateKey: 'booking.confirm', channels: ['EMAIL', 'SMS'] },
  'reservation.cancelled': { templateKey: 'booking.cancelled', channels: ['EMAIL', 'SMS'] },
  'reservation.reminder': { templateKey: 'booking.reminder', channels: ['SMS'] },
  'waitlist.ready': { templateKey: 'waitlist.ready', channels: ['SMS'], urgent: true },
  // Names emitted by the waitlist / orders / reservations modules:
  'waitlist.notified': { templateKey: 'waitlist.ready', channels: ['SMS'], urgent: true },
  'order.created': { templateKey: 'order.placed', channels: ['EMAIL'] },
  'order.placed': { templateKey: 'order.placed', channels: ['EMAIL'] },
  'reservation.modified': { templateKey: 'booking.modified', channels: ['EMAIL', 'SMS'] },
  'order.ready': { templateKey: 'order.ready', channels: ['SMS'], urgent: true },
  'order.cancelled': { templateKey: 'order.cancelled', channels: ['EMAIL', 'SMS'] },
  'gift-card.delivered': { templateKey: 'giftcard.deliver', channels: ['EMAIL'] },
  'enquiry.received': { templateKey: 'enquiry.received', channels: ['EMAIL'] },
  'enquiry.quoted': { templateKey: 'enquiry.quoted', channels: ['EMAIL'] },
  'event.booking.confirmed': { templateKey: 'event.booking.confirmed', channels: ['EMAIL'] },
  'careers.application.received': {
    templateKey: 'careers.application.received',
    channels: ['EMAIL'],
  },
  'review.recovery_contact': { templateKey: 'review.recovery', channels: ['EMAIL'] },
  // Contact alerts go to STAFF (see handleOutboxEvent), never only to the guest.
  'contact.message.received': { templateKey: 'contact.received', channels: ['EMAIL'] },
  'newsletter.subscribed': {
    templateKey: 'newsletter.welcome',
    channels: ['EMAIL'],
    marketing: true,
  },
  'order.paid': { templateKey: 'order.placed', channels: ['EMAIL'] },
  'payment.refunded': { templateKey: 'payment.refunded', channels: ['EMAIL'] },
  'waitlist.expired': { templateKey: 'waitlist.expired', channels: ['SMS'] },
  // Round 16: 'gift-card.purchase.refunded' is deliberately NOT
  // notification-mapped here. The admin refund path emits both it
  // and 'payment.refunded', so mapping both sent the buyer two
  // identical refund emails; the provider-sync path now emits
  // 'payment.refunded' too (see OUTBOX_EVENT_ACKS).
  'careers.application.status_changed': {
    templateKey: 'careers.application.status',
    channels: ['EMAIL'],
  },
  'event.booking.payment_pending': {
    templateKey: 'event.booking.payment_pending',
    channels: ['EMAIL'],
  },
  'event.booking.promoted': { templateKey: 'event.booking.promoted', channels: ['EMAIL'] },
  'event.booking.cancelled': { templateKey: 'event.booking.cancelled', channels: ['EMAIL'] },
  'newsletter.confirmation_requested': { templateKey: 'newsletter.confirm', channels: ['EMAIL'] },
  'enquiry.booked': { templateKey: 'enquiry.booked', channels: ['EMAIL'] },
  'reservation.completed': { templateKey: 'booking.completed', channels: ['EMAIL'] },
  'reservation.no_show': { templateKey: 'booking.no_show', channels: ['EMAIL', 'SMS'] },
  'reservation.hold_expired': { templateKey: 'booking.hold_expired', channels: ['EMAIL', 'SMS'] },
  'reservation.status_changed': { templateKey: 'booking.seated', channels: ['EMAIL'] },
  'waitlist.seated': { templateKey: 'waitlist.seated', channels: ['SMS'] },
  'payment.duplicate_paid': { templateKey: 'payment.duplicate', channels: ['EMAIL'] },
  'payment.paid_after_cancel': { templateKey: 'payment.paid_after_cancel', channels: ['EMAIL'] },
  'reservation.hold_created': { templateKey: 'booking.hold_created', channels: ['EMAIL', 'SMS'] },
  'event.booking.waitlisted': { templateKey: 'event.booking.waitlisted', channels: ['EMAIL'] },
  // Round 19B: staff alert, special-cased in handleOutboxEvent
  // (staff inbox + internal send, like contact.message.received);
  // the generic guest-recipient path must never see it. Payments
  // emits this from alertWebhook alongside the audit row.
  'payment.alert': { templateKey: 'payment.alert', channels: ['EMAIL'] },
};

/**
 * Round-16 completeness registry: emitted outbox event types that
 * intentionally have NO EVENT_NOTIFICATIONS template, with the
 * reason. Each still has a registered handler (money movement,
 * direct email with a secret that must not sit in a notification
 * log, or an explicit acknowledgement). The round-16 spec scans
 * production sources and fails if an emitted event type is in
 * neither this registry nor EVENT_NOTIFICATIONS, so a new emitter
 * cannot silently dead-letter the way reservation.hold_created did.
 */
export const OUTBOX_EVENT_ACKS: Record<string, string> = {
  'gift-card.purchase.paid':
    'Gift-cards handler issues the card and emails the redemption secret directly; a template send would persist the secret in NotificationLog.',
  'gift-card.purchase.refunded':
    'Gift-cards handler voids/adjusts the card; the buyer refund email is sent once via payment.refunded.',
  'loyalty.earn_reservation':
    'Loyalty handler grants points on the deposit credit; no guest message.',
  'loyalty.earn_order':
    'Acknowledgement only: points are granted inside the order-completion transaction (never double-grant).',
  'reservation.deposit_intent_requested':
    'Reservations handler creates the deposit payment intent; guest is told via reservation.hold_created / reservation.confirmed.',
  'reservation.deposit_refund_requested':
    'Reservations handler moves the refund; guest is told via payment.refunded.',
  'order.refund_requested':
    'Orders handler moves the refund; guest is told via order.cancelled and payment.refunded.',
  'reservation.deposit_forfeited':
    'Reservations handler forfeits the deposit; guest is told via reservation.no_show / reservation.cancelled.',
  'staff.invited':
    'Staff handler emails the set-password token directly and strips it from the stored payload; a template send would persist it in NotificationLog.',
  'payment.succeeded':
    'Notifications handler confirms the event booking / enquiry and sends event.booking.confirmed / enquiry.booked directly.',
  'order.status_changed':
    'Notifications handler texts order.ready on READY only; other transitions are an explicit acknowledgement (no guest message).',
};

/** Template keys whose SMS must not wait out quiet hours (derived). */
export const URGENT_TEMPLATE_KEYS = new Set(
  Object.values(EVENT_NOTIFICATIONS)
    .filter((m) => m.urgent)
    .map((m) => m.templateKey),
);

/** Template keys that are marketing (consent + quiet hours apply on flush). */
export const MARKETING_TEMPLATE_KEYS = new Set(['newsletter.welcome']);

/**
 * Round 19B: template keys that are always internal staff mail.
 * The internal flag is also persisted in the retry marker (admin
 * test-sends use arbitrary keys), but a FAILED staff-alert row
 * retried by an admin has no marker — the key alone must exempt it
 * from the guest-consent recheck.
 */
export const INTERNAL_TEMPLATE_KEYS = new Set(['contact.received', 'payment.alert']);

/**
 * Round 18A: interpolated values are guest-controlled (guestName,
 * recipientName, contact name, applicant fullName, newsletter name,
 * topic, roleTitle…) and were rendered verbatim — a name with
 * newlines injected extra paragraphs/links into the greeting of
 * mail/SMS from the restaurant's own sender (the round-17B
 * greetingName hole, still open here), and an admin template
 * putting {name} in the subject allowed CRLF header injection.
 * Collapse every control character (CR/LF included) and bidi
 * override in VALUES to a single space; the template's own
 * (admin-authored) newlines are untouched.
 */
export function sanitizeTemplateValue(value: string): string {
  return (
    value
      // eslint-disable-next-line no-control-regex -- intentional control-char stripping
      .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** Subjects are single-line headers: collapse all whitespace/control. */
export function sanitizeSubject(subject: string): string {
  return sanitizeTemplateValue(subject);
}

export function renderTemplate(template: string, variables: Record<string, unknown>): string {
  // {restaurantName} is always available (built-in templates use it;
  // admin DB templates may too). Explicit variable wins.
  const vars: Record<string, unknown> = { restaurantName: restaurantName(), ...variables };
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => {
    const value = vars[key];
    return value === undefined || value === null ? '' : sanitizeTemplateValue(String(value));
  });
}

export function isQuietHour(now: Date, quiet: NotificationsConfig['quietHours']): boolean {
  // Defensive (round 16): a malformed stored config (bad timezone,
  // out-of-range hours) must never throw into the outbox drainer or
  // the flush job — getConfig sanitises, and this stays total.
  const start = ((Math.trunc(quiet?.startHour) % 24) + 24) % 24;
  const end = ((Math.trunc(quiet?.endHour) % 24) + 24) % 24;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start === end) {
    return false;
  }
  let hour: number;
  try {
    hour =
      Number(
        new Intl.DateTimeFormat('en-US', {
          timeZone: quiet.timezone,
          hour: 'numeric',
          hour12: false,
        }).format(now),
      ) % 24;
  } catch {
    return false;
  }
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

export interface SendParams {
  templateKey: string;
  channel: NotificationChannel;
  to: string;
  variables?: Record<string, unknown>;
  userId?: string;
  relatedType?: string;
  relatedId?: string;
  marketing?: boolean;
  urgent?: boolean;
  /**
   * Internal mail (staff contact alert, admin test-send to a staff
   * address on file): guest consent records and quiet hours do not
   * apply — a staff member who opted out as a customer must still
   * receive the staff inbox alert.
   */
  internal?: boolean;
  /** Admin test-send surfaces a missing template as 400; outbox sends log instead. */
  throwOnMissingTemplate?: boolean;
  /**
   * Round 40B: exactly-once key for retryable callers (outbox
   * redelivery). One key per intended message — the outbox handler
   * passes `<eventId>:<templateKey>:<channel>`, so a redelivered
   * event is suppressed while a genuinely new event with identical
   * recipient/body still sends. Omit for deliberate repeats (admin
   * test-send): no key, no dedupe. See NotificationsDeliveryService
   * for the claim protocol and the migration-0008 replacement spec.
   */
  dedupeKey?: string;
  /**
   * Round 53B: advancing DB-anchored now from the outbox handler
   * context (claim stamp + elapsed; see OutboxHandler.nowAt).
   * Quiet-hours, retry not-before and sentAt read it so a skewed
   * instance cannot queue/send against the wrong clock domain —
   * the flush job re-judges QUEUED rows on its own anchored now
   * (round 41B), so the retry stamp must be in that domain too.
   * Omit for direct calls (admin test-send, specs): the instance
   * clock is the only anchor an HTTP-triggered call has.
   */
  nowAt?: () => Date;
}
