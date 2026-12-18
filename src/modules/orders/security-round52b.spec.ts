/**
 * Round 52B: order reason/pickupCode DB derivation + strip.
 *
 * Round 51B stripped order notification identity snapshots but
 * kept two residuals because resolveAggregate('Order') did not
 * derive them: order.cancelled carried the free-text `reason`
 * and order.status_changed carried the `pickupCode` collection
 * secret (admin templates may render {reason}/{pickupCode}).
 * Now the handler derives both from the Order row — reason from
 * cancelReason (null after anonymize scrub -> empty render,
 * mirroring Reservation in 49B) and pickupCode gated by
 * pickupCodeVisible on the row's current status (the same
 * predicate the creation site applied to the target status, so
 * the secret is never exposed pre-READY) — and both creation
 * payloads are stripped. Legacy payloads still process with
 * their values honoured, consistent with 49B legacy handling
 * (payload spread first, DB derivation fills only undefined).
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

describe('round52B creation payload strip (source scan)', () => {
  const lifecycle = readFileSync(
    join(__dirname, 'orders-lifecycle.commands.ts'), 'utf8',
  );

  it('order.cancelled carries no identity and no free-text reason', () => {
    const slice = enqueueSlice(lifecycle, 'order.cancelled');
    expect(slice).not.toMatch(IDENTITY_KEYS);
    expect(slice).not.toMatch(/^\s+reason[,:]/m);
    expect(slice).toContain('orderId: id');
    expect(slice).toContain('giftCardRestoredCents');
    expect(slice).toContain('pointsRestored: order.pointsRedeemed');
  });

  it('order.status_changed carries no identity and no pickupCode', () => {
    const slice = enqueueSlice(lifecycle, 'order.status_changed');
    expect(slice).not.toMatch(IDENTITY_KEYS);
    expect(slice).not.toMatch(/^\s+pickupCode:/m);
    expect(slice).toContain('orderId: id');
    expect(slice).toContain('fromStatus: order.status');
    expect(slice).toContain('toStatus: to');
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
    status: 'CANCELLED',
    cancelReason: 'kitchen closed',
    pickupCode: null,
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

function sentParams(
  delivery: ReturnType<typeof deliveryRig>, channel: string,
): Rec {
  return delivery.send.mock.calls
    .map((c) => c[0] as Rec)
    .find((p) => p.channel === channel)!;
}

describe('round52B stripped order payloads derive reason/pickupCode', () => {
  it('order.cancelled: {reason} derives from cancelReason', async () => {
    const { service, delivery } = handlerRig(orderRow());
    await service.handleOutboxEvent(
      'order.cancelled', 'Order', 'ord-1',
      {
        orderId: 'ord-1', totalCents: 4200,
        giftCardRestoredCents: 500, pointsRestored: 10,
      },
      'evt-1',
    );
    expect(delivery.send).toHaveBeenCalledTimes(2); // EMAIL + SMS
    const email = sentParams(delivery, 'EMAIL');
    expect(email.to).toBe('ada@example.com');
    const variables = email.variables as Rec;
    expect(variables.name).toBe('Ada Lovelace');
    expect(variables.code).toBe('EO-ORD-1000-REAL');
    expect(variables.reason).toBe('kitchen closed');
    // Admin template rendering {reason} keeps working.
    const adminBody = renderTemplate(
      'Order {code} cancelled. Reason: {reason}.', variables,
    );
    expect(adminBody).toBe(
      'Order EO-ORD-1000-REAL cancelled. Reason: kitchen closed.',
    );
    const body = renderTemplate(
      DEFAULT_TEMPLATES['order.cancelled']!.body, variables,
    );
    expect(body).not.toContain('{');
  });

  it('order.ready: {pickupCode} derives from the READY row', async () => {
    const { service, delivery } = handlerRig(orderRow({
      status: 'READY', cancelReason: null, pickupCode: '4821',
    }));
    // Facade forwards order.status_changed to order.ready with
    // the same (now stripped) payload on READY.
    await service.handleOutboxEvent(
      'order.ready', 'Order', 'ord-1',
      {
        orderId: 'ord-1', fromStatus: 'PREPARING', toStatus: 'READY',
        promisedAt: null,
      },
      'evt-2',
    );
    expect(delivery.send).toHaveBeenCalledTimes(1); // SMS only
    const sms = sentParams(delivery, 'SMS');
    expect(sms.to).toBe('+15550100');
    const variables = sms.variables as Rec;
    expect(variables.code).toBe('EO-ORD-1000-REAL');
    expect(variables.pickupCode).toBe('4821');
    const adminBody = renderTemplate(
      'Order {code} ready. Pickup code {pickupCode}.', variables,
    );
    expect(adminBody).toBe(
      'Order EO-ORD-1000-REAL ready. Pickup code 4821.',
    );
    const body = renderTemplate(
      DEFAULT_TEMPLATES['order.ready']!.body, variables,
    );
    expect(body).not.toContain('{');
  });

  it.each(['READY', 'OUT_FOR_DELIVERY', 'COLLECTED', 'DELIVERED'])(
    'pickupCode still derives when the drain lands at %s',
    async (status) => {
      const { service, delivery } = handlerRig(orderRow({
        status, cancelReason: null, pickupCode: '4821',
      }));
      await service.handleOutboxEvent(
        'order.ready', 'Order', 'ord-1',
        { orderId: 'ord-1', fromStatus: 'PREPARING', toStatus: 'READY' },
        'evt-visible',
      );
      const variables = sentParams(delivery, 'SMS').variables as Rec;
      expect(variables.pickupCode).toBe('4821');
    },
  );

  it.each(['NEW', 'ACCEPTED', 'PREPARING', 'CANCELLED'])(
    'pickupCode is not leaked when the row status is %s',
    async (status) => {
      // Defensive: a code present on the row (e.g. set at READY,
      // then cancelled before drain) must not render while the
      // status does not make it guest-visible.
      const { service, delivery } = handlerRig(orderRow({
        status, pickupCode: '4821',
      }));
      await service.handleOutboxEvent(
        'order.ready', 'Order', 'ord-1',
        { orderId: 'ord-1', fromStatus: 'PREPARING', toStatus: 'READY' },
        'evt-hidden',
      );
      const variables = sentParams(delivery, 'SMS').variables as Rec;
      expect(variables.pickupCode).toBeUndefined();
      const adminBody = renderTemplate(
        'Pickup code {pickupCode}.', variables,
      );
      expect(adminBody).toBe('Pickup code .');
      expect(adminBody).not.toContain('4821');
    },
  );

  it('null cancelReason renders {reason} empty, send still happens', async () => {
    const { service, delivery } = handlerRig(orderRow({
      cancelReason: null,
    }));
    await service.handleOutboxEvent(
      'order.cancelled', 'Order', 'ord-1',
      { orderId: 'ord-1', totalCents: 4200 },
      'evt-3',
    );
    expect(delivery.send).toHaveBeenCalledTimes(2);
    const variables = sentParams(delivery, 'EMAIL').variables as Rec;
    expect(variables.reason).toBeUndefined();
    expect(renderTemplate('Reason: {reason}.', variables))
      .toBe('Reason: .');
  });

  it('anonymized row: no recipient, nothing sent, failure logged', async () => {
    const { service, delivery } = handlerRig(orderRow({
      guestName: 'Deleted Customer',
      guestPhone: '0000000',
      guestEmail: null,
      cancelReason: null,
      pickupCode: null,
    }));
    await service.handleOutboxEvent(
      'order.cancelled', 'Order', 'ord-1',
      { orderId: 'ord-1', totalCents: 4200 },
      'evt-4',
    );
    expect(delivery.send).not.toHaveBeenCalled();
    expect(delivery.log).toHaveBeenCalledTimes(1);
    expect(delivery.log.mock.calls[0]![1]).toBe('FAILED');
  });

  it('legacy payload reason/pickupCode ignored for the row (55B, supersedes 49B)', async () => {
    const cancelled = handlerRig(orderRow());
    await cancelled.service.handleOutboxEvent(
      'order.cancelled', 'Order', 'ord-1',
      {
        orderId: 'ord-1', code: 'EO-ORD-1000-REAL',
        guestName: 'Ada Lovelace', guestPhone: '+15550100',
        guestEmail: 'ada@example.com', reason: 'legacy reason',
        totalCents: 4200,
      },
      'evt-5',
    );
    expect(cancelled.delivery.send).toHaveBeenCalledTimes(2);
    const email = sentParams(cancelled.delivery, 'EMAIL');
    expect((email.variables as Rec).reason).toBe('kitchen closed');

    const ready = handlerRig(orderRow({
      status: 'READY', cancelReason: null, pickupCode: '4821',
    }));
    await ready.service.handleOutboxEvent(
      'order.ready', 'Order', 'ord-1',
      {
        orderId: 'ord-1', fromStatus: 'PREPARING', toStatus: 'READY',
        promisedAt: null, pickupCode: '1234',
      },
      'evt-6',
    );
    expect(ready.delivery.send).toHaveBeenCalledTimes(1);
    const sms = sentParams(ready.delivery, 'SMS');
    expect((sms.variables as Rec).pickupCode).toBe('4821');
  });

  it('legacy pickupCode null is backfilled from the READY row (55B)', async () => {
    // Aggregate authority supersedes the 49B fill-only-undefined
    // mechanism: the payload pickupCode (null or a wrong code)
    // never renders; the aggregate row's visible code does.
    const { service, delivery } = handlerRig(orderRow({
      status: 'READY', cancelReason: null, pickupCode: '4821',
    }));
    await service.handleOutboxEvent(
      'order.ready', 'Order', 'ord-1',
      {
        orderId: 'ord-1', fromStatus: 'PREPARING', toStatus: 'READY',
        promisedAt: null, pickupCode: null,
      },
      'evt-7',
    );
    const variables = sentParams(delivery, 'SMS').variables as Rec;
    expect(variables.pickupCode).toBe('4821');
    expect(renderTemplate('Pickup code {pickupCode}.', variables))
      .toBe('Pickup code 4821.');
  });
});
