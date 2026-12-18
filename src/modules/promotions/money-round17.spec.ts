/**
 * Round 17D money adversarial regressions (promotions):
 *  - a soft-deleted promo code permanently burned its code: the
 *    unique constraint spans deleted rows, so recreating WELCOME10
 *    next season failed with a raw unique-violation instead of
 *    resurrecting the code with fresh terms and a fresh usage count;
 *  - creating a code that is still live must be an exact conflict,
 *    never a second row or a raw constraint error.
 */
import { PromotionsService } from './promotions.service';

type Rec = Record<string, unknown>;

function fakes(existing: Rec | null) {
  const create = jest.fn(async (arg: Rec) => ({ id: 'new', ...(arg.data as Rec) }));
  const update = jest.fn(async (arg: Rec) => ({
    ...(existing ?? {}), ...(arg.data as Rec),
  }));
  const prisma: Rec = {
    promoCode: {
      findUnique: jest.fn(async () => existing),
      create,
      update,
    },
    auditLog: { create: jest.fn(async () => ({})) },
  };
  return { service: new PromotionsService(prisma as never), create, update };
}

describe('round17 promo code lifecycle', () => {
  it('recreating a soft-deleted code resurrects it with fresh usage', async () => {
    const { service, create, update } = fakes({
      id: 'p1', code: 'WELCOME10', type: 'PERCENT', percentOff: 5,
      amountOffCents: null, minSubtotalCents: 0, maxDiscountCents: null,
      startsAt: null, endsAt: null, usageLimit: 100, usedCount: 100,
      isActive: false, deletedAt: new Date('2026-01-01T00:00:00Z'),
    });
    const out = await service.createPromo(
      { code: 'welcome10', type: 'PERCENT', percentOff: 10, usageLimit: 50 } as never,
      'admin1',
    );
    expect(create).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p1' },
        data: expect.objectContaining({
          code: 'WELCOME10', percentOff: 10, usageLimit: 50,
          usedCount: 0, deletedAt: null, isActive: true,
        }),
      }),
    );
    expect(out.id).toBe('p1');
  });

  it('creating a code that is still live is an exact conflict', async () => {
    const { service, create } = fakes({
      id: 'p1', code: 'WELCOME10', type: 'PERCENT', percentOff: 5,
      deletedAt: null, usedCount: 3, isActive: true,
    });
    await expect(
      service.createPromo(
        { code: 'WELCOME10', type: 'PERCENT', percentOff: 10 } as never,
        'admin1',
      ),
    ).rejects.toThrow(/already exists/);
    expect(create).not.toHaveBeenCalled();
  });
});
