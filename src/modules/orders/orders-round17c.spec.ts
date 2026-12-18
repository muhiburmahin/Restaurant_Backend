/** Round 17C adversarial: order cross-field validation + reorder fidelity. */
import { createOrderSchema, quoteOrderSchema } from './orders.validation';
import { OrdersQueries } from './orders-queries';

const line = { menuItemId: 'm1', quantity: 1 };
const pickup = {
  type: 'PICKUP', items: [line], guestName: 'Jane Doe',
  guestPhone: '+12125550123', paymentMethod: 'PAY_AT_PICKUP',
};
const address = { line1: '128 Grove Street', city: 'New York', postalCode: '10014' };

describe('order validation cross-field rules', () => {
  it('rejects a delivery address on a pickup order (was silently stored)', () => {
    const r = createOrderSchema.safeParse({ ...pickup, deliveryAddress: address });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues.some((i) => i.path.join('.') === 'deliveryAddress')).toBe(true);
    }
  });

  it('rejects whitespace-only guest name and delivery address fields', () => {
    expect(createOrderSchema.safeParse({ ...pickup, guestName: '   ' }).success).toBe(false);
    const delivery = {
      ...pickup, type: 'DELIVERY', paymentMethod: 'CARD',
      deliveryAddress: { line1: '  ', city: ' ', postalCode: '   ' },
    };
    const r = createOrderSchema.safeParse(delivery);
    expect(r.success).toBe(false);
    if (!r.success) {
      const paths = r.error.issues.map((i) => i.path.join('.'));
      expect(paths).toContain('deliveryAddress.line1');
      expect(paths).toContain('deliveryAddress.city');
      expect(paths).toContain('deliveryAddress.postalCode');
    }
  });

  it('scheduledFor must carry a time and an offset (naive/date-only is ambiguous)', () => {
    for (const bad of ['2027-01-01', '2027-01-01T19:00', '2027-01-01 19:00:00']) {
      expect(quoteOrderSchema.safeParse({ type: 'PICKUP', items: [line], scheduledFor: bad }).success)
        .toBe(false);
    }
    for (const good of ['2027-01-01T19:00:00Z', '2027-01-01T19:00:00-05:00']) {
      expect(quoteOrderSchema.safeParse({ type: 'PICKUP', items: [line], scheduledFor: good }).success)
        .toBe(true);
    }
  });
});

describe('reorder fidelity', () => {
  function queries(orderItems: unknown[], menuItems: unknown[], options: unknown[] = []) {
    const prisma = {
      menuItem: { findMany: jest.fn(async () => menuItems) },
      modifierOption: { findMany: jest.fn(async () => options) },
    };
    const q = new OrdersQueries(prisma as never, {} as never, {} as never);
    jest.spyOn(q, 'findByCodeVerified').mockResolvedValue({
      code: 'EO-ORD-1001-X', type: 'PICKUP', items: orderItems,
    } as never);
    return q;
  }

  it('recovers the variant from the snapshot instead of silently dropping it', async () => {
    const q = queries(
      [{ menuItemId: 'm1', nameSnapshot: 'Soup (Large)', quantity: 1, unitPriceCents: 1800, note: null, itemModifiers: [] }],
      [{ id: 'm1', name: 'Soup', priceCents: 1200, status: 'LIVE', deletedAt: null,
         variants: [{ id: 'v-large', name: 'Large' }, { id: 'v-small', name: 'Small' }] }],
    );
    const out = await q.reorder('EO-ORD-1001-X', '+12125550123');
    expect(out.items[0]).toMatchObject({ variantId: 'v-large', available: true });
  });

  it('flags a variant dish whose variant no longer exists (never reorders the wrong size)', async () => {
    const q = queries(
      [{ menuItemId: 'm1', nameSnapshot: 'Soup (Large)', quantity: 1, unitPriceCents: 1800, note: null, itemModifiers: [] }],
      [{ id: 'm1', name: 'Soup', priceCents: 1200, status: 'LIVE', deletedAt: null,
         variants: [{ id: 'v-small', name: 'Small' }] }],
    );
    const out = await q.reorder('EO-ORD-1001-X', '+12125550123');
    expect(out.items[0]!.available).toBe(false);
    expect(out.items[0]!.variantId).toBeNull();
  });

  it('flags lines whose modifier option is now unavailable', async () => {
    const q = queries(
      [{ menuItemId: 'm1', nameSnapshot: 'Soup', quantity: 1, unitPriceCents: 1200, note: null,
         itemModifiers: [{ modifierOptionId: 'opt-1' }] }],
      [{ id: 'm1', name: 'Soup', priceCents: 1200, status: 'LIVE', deletedAt: null, variants: [] }],
      [{ id: 'opt-1', isAvailable: false }],
    );
    const out = await q.reorder('EO-ORD-1001-X', '+12125550123');
    expect(out.items[0]!.available).toBe(false);
  });
});
