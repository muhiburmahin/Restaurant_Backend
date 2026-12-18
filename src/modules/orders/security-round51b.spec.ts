/**
 * Round 51B: creation-side payload strips (orders/reservations).
 *
 * Rounds 49B/50B made every money/notification handler DB-derive,
 * but the creation sites still snapshotted identity into outbox
 * payloads:
 * - loyalty.earn_reservation {reservationId,userId,depositCreditCents}
 *   and loyalty.earn_order {orderId,code,userId,points,balanceAfter}
 *   — both handlers ignore the payload (50B); now ids only, so the
 *   order code credential no longer sits in a stored payload.
 * - order.created {code,guest PII,items notes,allergyNote},
 *   order.cancelled {code,guest PII,...} and
 *   order.status_changed {code,guest PII,pickupCode} — the
 *   notifications handler DB-derives recipient/name/code/
 *   totalCents from the Order row (resolveAggregate), so code +
 *   guest identity are stripped; an anonymized row now resolves
 *   to no recipient instead of mailing/texting the snapshot, and
 *   anonymize's identity scan cannot dead-letter these events.
 *   items/allergyNote were provably unused (no template renders
 *   them; handler never reads them) and are stripped too.
 *
 * Kept + documented residuals at the time (handler did not
 * DB-derive them): order.cancelled `reason` and
 * order.status_changed `pickupCode` — both stripped in round
 * 52B once resolveAggregate('Order') learned to derive them
 * (see security-round52b.spec.ts; the scans below now pin the
 * stripped shape). The numeric/enum/schedule facts
 * (totalCents, giftCardRestoredCents, pointsRestored, type,
 * paymentStatus, promisedAt, from/toStatus) remain.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { NotificationsOutboxService } from '../notifications/notifications-outbox.service';
import {
  DEFAULT_TEMPLATES, renderTemplate,
} from '../notifications/notifications.types';

type Rec = Record<string, unknown>;

/** Source slice of one enqueue call, from its eventType to `});`. */
function enqueueSlice(source: string, eventType: string): string {
  const start = source.indexOf(`eventType: '${eventType}'`);
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = source.slice(start);
  const end = rest.search(/\n\s*\}\);/);
  expect(end).toBeGreaterThan(0);
  return rest.slice(0, end);
}

const IDENTITY_KEYS = /^\s+(code|guestName|guestPhone|guestEmail):/m;

describe('round51B creation payload minimization (source scan)', () => {
  const read = (f: string) => readFileSync(join(__dirname, f), 'utf8');
  const checkout = read('orders-checkout.commands.ts');
  const lifecycle = read('orders-lifecycle.commands.ts');
  const reservationsAdmin = readFileSync(
    join(__dirname, '..', 'reservations', 'reservations-admin.service.ts'),
    'utf8',
  );

  it('order.created carries no code, guest PII, items or allergyNote', () => {
    const slice = enqueueSlice(checkout, 'order.created');
    expect(slice).not.toMatch(IDENTITY_KEYS);
    expect(slice).not.toMatch(/^\s+(items|allergyNote):/m);
    expect(slice).toContain('orderId: order.id');
    expect(slice).toContain('totalCents: order.totalCents');
  });

  it('order.cancelled carries no code, guest PII or free-text reason', () => {
    const slice = enqueueSlice(lifecycle, 'order.cancelled');
    expect(slice).not.toMatch(IDENTITY_KEYS);
    expect(slice).toContain('orderId: id');
    // Round 52B: reason stripped (handler derives {reason} from
    // cancelReason); numeric facts stay.
    expect(slice).not.toMatch(/^\s+reason[,:]/m);
    expect(slice).toContain('giftCardRestoredCents');
    expect(slice).toContain('pointsRestored: order.pointsRedeemed');
  });

  it('order.status_changed carries no code, guest PII or pickupCode', () => {
    const slice = enqueueSlice(lifecycle, 'order.status_changed');
    expect(slice).not.toMatch(IDENTITY_KEYS);
    expect(slice).toContain('toStatus: to');
    // Round 52B: pickupCode stripped (handler derives it from
    // the row, visible-status gated).
    expect(slice).not.toMatch(/^\s+pickupCode:/m);
  });

  it('loyalty earn payloads are ids only', () => {
    const earnOrder = enqueueSlice(lifecycle, 'loyalty.earn_order');
    expect(earnOrder).toContain('payload: { orderId: id }');
    expect(earnOrder).not.toMatch(/^\s+(code|userId|points|balanceAfter):/m);
    const earnReservation = enqueueSlice(
      reservationsAdmin, 'loyalty.earn_reservation',
    );
    expect(earnReservation).toContain('payload: { reservationId: id }');
    expect(earnReservation).not.toMatch(
      /^\s+(code|userId|depositCreditCents):/m,
    );
  });
});

function deliveryRig() {
  const send = jest.fn(async (_params: Rec) => ({ status: 'SENT' }));
  const log = jest.fn(async (..._args: unknown[]) => undefined);
  return { send, log };
}

function orderRow(overrides: Rec = {}): Rec {
  return {
    id: 'ord-1',
    code: 'EO-ORD-1000-REAL',
    guestName: 'Ada Lovelace',
    guestPhone: '+15550100',
    guestEmail: 'ada@example.com',
    userId: null,
    totalCents: 4200,
    ...overrides,
  };
}

function handlerRig(row: Rec | null) {
  const delivery = deliveryRig();
  const prisma: Rec = {
    order: { findUnique: jest.fn(async () => row) },
  };
  const service = new NotificationsOutboxService(
    prisma as never, delivery as never,
  );
  return { service, delivery };
}

function sentParams(delivery: ReturnType<typeof deliveryRig>, channel: string): Rec {
  return delivery.send.mock.calls
    .map((c) => c[0] as Rec)
    .find((p) => p.channel === channel)!;
}

describe('round51B stripped order payloads still render (handler pins)', () => {
  it('order.created: recipient, name, code and total derive from the row', async () => {
    const { service, delivery } = handlerRig(orderRow());
    await service.handleOutboxEvent(
      'order.created', 'Order', 'ord-1',
      {
        orderId: 'ord-1', type: 'PICKUP', totalCents: 4200,
        paymentStatus: 'PAID', promisedAt: '2026-12-20T19:00:00.000Z',
      },
      'evt-1',
    );
    expect(delivery.send).toHaveBeenCalledTimes(1); // EMAIL only
    const email = sentParams(delivery, 'EMAIL');
    expect(email.to).toBe('ada@example.com');
    const variables = email.variables as Rec;
    expect(variables.name).toBe('Ada Lovelace');
    expect(variables.code).toBe('EO-ORD-1000-REAL');
    expect(variables.total).toBe('$42.00');
    const body = renderTemplate(DEFAULT_TEMPLATES['order.placed']!.body, variables);
    expect(body).toContain('Ada Lovelace');
    expect(body).toContain('EO-ORD-1000-REAL');
    expect(body).toContain('$42.00');
    expect(body).not.toContain('{');
  });

  it('order.cancelled: EMAIL+SMS derive recipient/name/code/reason from the row (55B)', async () => {
    const { service, delivery } = handlerRig(orderRow({
      status: 'CANCELLED', cancelReason: 'kitchen closed', pickupCode: null,
    }));
    await service.handleOutboxEvent(
      'order.cancelled', 'Order', 'ord-1',
      {
        orderId: 'ord-1', reason: 'kitchen closed', totalCents: 4200,
        giftCardRestoredCents: 500, pointsRestored: 10,
      },
      'evt-2',
    );
    expect(delivery.send).toHaveBeenCalledTimes(2);
    const email = sentParams(delivery, 'EMAIL');
    expect(email.to).toBe('ada@example.com');
    const variables = email.variables as Rec;
    expect(variables.name).toBe('Ada Lovelace');
    expect(variables.code).toBe('EO-ORD-1000-REAL');
    expect(variables.reason).toBe('kitchen closed');
    expect(sentParams(delivery, 'SMS').to).toBe('+15550100');
    const body = renderTemplate(DEFAULT_TEMPLATES['order.cancelled']!.body, variables);
    expect(body).toContain('EO-ORD-1000-REAL');
    expect(body).not.toContain('{');
  });

  it('order.ready (status_changed READY payload): SMS derives phone/code', async () => {
    const { service, delivery } = handlerRig(orderRow({
      status: 'READY', cancelReason: null, pickupCode: '1234',
    }));
    // The facade forwards order.status_changed to order.ready with
    // the same payload on READY; pin that handler leg directly.
    await service.handleOutboxEvent(
      'order.ready', 'Order', 'ord-1',
      {
        orderId: 'ord-1', fromStatus: 'PREPARING', toStatus: 'READY',
        promisedAt: null, pickupCode: '1234',
      },
      'evt-3',
    );
    expect(delivery.send).toHaveBeenCalledTimes(1); // SMS only
    const sms = sentParams(delivery, 'SMS');
    expect(sms.to).toBe('+15550100');
    const variables = sms.variables as Rec;
    expect(variables.code).toBe('EO-ORD-1000-REAL');
    expect(variables.pickupCode).toBe('1234');
    const body = renderTemplate(DEFAULT_TEMPLATES['order.ready']!.body, variables);
    expect(body).toContain('EO-ORD-1000-REAL');
    expect(body).not.toContain('{');
  });

  it('anonymized row: no recipient, nothing sent, failure logged', async () => {
    const { service, delivery } = handlerRig(orderRow({
      guestName: 'Deleted Customer',
      guestPhone: '0000000',
      guestEmail: null,
    }));
    await service.handleOutboxEvent(
      'order.cancelled', 'Order', 'ord-1',
      { orderId: 'ord-1', reason: 'kitchen closed', totalCents: 4200 },
      'evt-4',
    );
    expect(delivery.send).not.toHaveBeenCalled();
    expect(delivery.log).toHaveBeenCalledTimes(1);
    expect(delivery.log.mock.calls[0]![1]).toBe('FAILED');
  });

  it('legacy payload with identity still processes as before', async () => {
    const { service, delivery } = handlerRig(orderRow());
    await service.handleOutboxEvent(
      'order.created', 'Order', 'ord-1',
      {
        orderId: 'ord-1', code: 'EO-ORD-1000-REAL',
        guestName: 'Ada Lovelace', guestPhone: '+15550100',
        guestEmail: 'ada@example.com', totalCents: 4200,
        items: [{ name: 'Soup', quantity: 1, note: null }],
        allergyNote: 'nuts',
      },
      'evt-5',
    );
    expect(delivery.send).toHaveBeenCalledTimes(1);
    expect(sentParams(delivery, 'EMAIL').to).toBe('ada@example.com');
  });
});
