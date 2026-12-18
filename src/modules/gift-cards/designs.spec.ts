import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { AppError } from '../../common/errors/app-error';
import { AdminGiftCardDesignsController } from './gift-cards.controller';
import { GiftCardsService } from './gift-cards.service';

/**
 * Round-3 finding 4: gift-card designs were seed-only. Admin CRUD
 * with referential-safe delete (deactivate when issued cards use the
 * design) + audit log, gated gift_cards.read / gift_cards.manage
 * like the neighbouring gift-card admin surface.
 */
function makeService() {
  const prisma = {
    giftCardDesign: {
      findMany: jest.fn(), findUnique: jest.fn(), create: jest.fn(), count: jest.fn(),
      update: jest.fn(), delete: jest.fn(),
    },
    giftCard: { count: jest.fn(), groupBy: jest.fn() },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(
    async (cb: (tx: typeof prisma) => Promise<unknown>) => cb(prisma),
  );
  const service = new GiftCardsService(
    prisma as never,
    { get: jest.fn() } as never,
    {} as never,
    {} as never,
  );
  return { prisma, service };
}

const design = {
  id: 'design-1', slug: 'ember-classic', name: 'Ember Classic',
  imageUrl: null, sortOrder: 1, isActive: true,
};

describe('admin gift-card designs CRUD', () => {
  it('creates with slug derived from name and writes an audit log', async () => {
    const { prisma, service } = makeService();
    prisma.giftCardDesign.findUnique.mockResolvedValue(null);
    prisma.giftCardDesign.create.mockImplementation(
      async ({ data }: never) => ({ id: 'design-9', ...(data as object) }),
    );
    const out = await service.adminCreateDesign(
      { name: 'Oak & Ember!' }, 'actor-1',
    );
    expect(out.slug).toBe('oak-ember');
    expect(out.referenceCount).toBe(0);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'actor-1', action: 'gift_card_design.create',
        entityType: 'GiftCardDesign', entityId: 'design-9',
      }),
    });
  });

  it('rejects a duplicate slug with field details', async () => {
    const { prisma, service } = makeService();
    prisma.giftCardDesign.findUnique.mockResolvedValue(design);
    const err = await service
      .adminCreateDesign({ slug: 'ember-classic', name: 'Copy' }, 'actor-1')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).getStatus()).toBe(409);
    expect((err as AppError).details).toEqual([
      { field: 'slug', messages: [expect.stringContaining('already in use')] },
    ]);
  });

  it('list includes inactive designs with issued-card counts', async () => {
    const { prisma, service } = makeService();
    prisma.giftCardDesign.findMany.mockResolvedValue([
      design, { ...design, id: 'design-2', slug: 'old', isActive: false },
    ]);
    prisma.giftCard.groupBy.mockResolvedValue([
      { designId: 'design-1', _count: { _all: 7 } },
    ]);
    prisma.giftCardDesign.count.mockResolvedValue(2);
    const out = await service.adminListDesigns({ page: 1, limit: 20, skip: 0, take: 20 } as never);
    expect(out.items).toEqual([
      expect.objectContaining({ id: 'design-1', referenceCount: 7 }),
      expect.objectContaining({ id: 'design-2', isActive: false, referenceCount: 0 }),
    ]);
    expect(out.meta).toMatchObject({ page: 1, limit: 20, total: 2, totalPages: 1 });
  });

  it('updates name/image/active with before/after audit', async () => {
    const { prisma, service } = makeService();
    prisma.giftCardDesign.findUnique.mockResolvedValue(design);
    prisma.giftCardDesign.update.mockResolvedValue({
      ...design, name: 'Ember Gold', isActive: false,
    });
    prisma.giftCard.count.mockResolvedValue(7);
    const out = await service.adminUpdateDesign(
      'design-1', { name: 'Ember Gold', isActive: false }, 'actor-1',
    );
    expect(out).toMatchObject({ name: 'Ember Gold', referenceCount: 7 });
    const audit = prisma.auditLog.create.mock.calls[0][0].data;
    expect(audit.action).toBe('gift_card_design.update');
    expect(audit.before.name).toBe('Ember Classic');
    expect(audit.after.name).toBe('Ember Gold');
  });

  it('DELETE deactivates a design used by issued cards (no hard delete)', async () => {
    const { prisma, service } = makeService();
    prisma.giftCardDesign.findUnique.mockResolvedValue(design);
    prisma.giftCard.count.mockResolvedValue(7);
    prisma.giftCardDesign.update.mockResolvedValue({ ...design, isActive: false });
    const out = await service.adminDeleteDesign('design-1', 'actor-1');
    expect(out).toEqual({
      id: 'design-1', deleted: false, deactivated: true,
      isActive: false, referenceCount: 7,
    });
    expect(prisma.giftCardDesign.delete).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'gift_card_design.deactivate' }),
    });
  });

  it('DELETE hard-deletes an unused design; 404 for a missing one', async () => {
    const { prisma, service } = makeService();
    prisma.giftCardDesign.findUnique.mockResolvedValue(design);
    prisma.giftCard.count.mockResolvedValue(0);
    prisma.giftCardDesign.delete.mockResolvedValue(design);
    await expect(service.adminDeleteDesign('design-1', 'actor-1')).resolves.toEqual({
      id: 'design-1', deleted: true, deactivated: false, referenceCount: 0,
    });
    expect(prisma.giftCardDesign.delete).toHaveBeenCalledWith({
      where: { id: 'design-1' },
    });

    prisma.giftCardDesign.findUnique.mockResolvedValue(null);
    await expect(
      service.adminDeleteDesign('nope', 'actor-1'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('routes are gated gift_cards.read / gift_cards.manage', () => {
    const base = Reflect.getMetadata(
      'path', AdminGiftCardDesignsController,
    ) as string;
    expect(base).toBe('admin/gift-cards/designs');
    const byKey = new Map<string, string[]>();
    for (const name of Object.getOwnPropertyNames(
      AdminGiftCardDesignsController.prototype,
    )) {
      if (name === 'constructor') continue;
      const handler = (
        AdminGiftCardDesignsController.prototype as unknown as Record<
          string, object
        >
      )[name] as object;
      const method = Reflect.getMetadata('method', handler) as RequestMethod;
      const sub = (Reflect.getMetadata('path', handler) as string) ?? '';
      byKey.set(
        `${RequestMethod[method]} ${[base, sub].map((x) => x.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')}`,
        Reflect.getMetadata(PERMISSIONS_KEY, handler) as string[],
      );
    }
    expect(byKey.get('GET admin/gift-cards/designs')).toEqual(['gift_cards.read']);
    expect(byKey.get('GET admin/gift-cards/designs/:id')).toEqual(['gift_cards.read']);
    expect(byKey.get('POST admin/gift-cards/designs')).toEqual(['gift_cards.manage']);
    expect(byKey.get('PATCH admin/gift-cards/designs/:id')).toEqual(['gift_cards.manage']);
    expect(byKey.get('DELETE admin/gift-cards/designs/:id')).toEqual(['gift_cards.manage']);
  });
});
