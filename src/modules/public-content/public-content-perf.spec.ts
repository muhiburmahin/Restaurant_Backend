import { PublicContentService, PUBLIC_CONTENT_CAP } from './public-content.service';

/**
 * Round-3 perf: newsletter export is cursor-batched (was one 50k-row
 * fetch) and unpaginated public CMS lists carry a guardrail cap.
 */
describe('PublicContentService (round-3 perf)', () => {
  it('newsletter export pages through subscribers with a cursor', async () => {
    const all = Array.from({ length: 12000 }, (_, i) => ({
      id: `sub${String(i).padStart(6, '0')}`,
      email: `user${i}@example.com`,
      name: `User ${i}`,
      source: 'footer',
      consentAt: new Date('2026-12-01T00:00:00Z'),
    }));
    const findMany = jest.fn(
      async (args: { take: number; cursor?: { id: string }; skip?: number }) => {
        const start = args.cursor
          ? all.findIndex((r) => r.id === args.cursor!.id) + (args.skip ?? 0)
          : 0;
        return all.slice(start, start + args.take);
      },
    );
    const prisma = {
      newsletterSubscriber: { findMany },
      auditLog: {
        create: jest.fn(
          async (_args: { data: { after: { rowCount: number } } }) => ({}),
        ),
      },
    };
    const service = new PublicContentService(prisma as never);
    const csv = await service.adminNewsletterExport('admin1');

    const lines = csv.trimEnd().split('\r\n');
    // Round 20A: UTF-8 BOM before the header (Excel-on-Windows unicode).
    expect(lines[0]).toBe('\uFEFFemail,name,source,consentAt');
    expect(lines).toHaveLength(12001);
    expect(lines[1]).toContain('user0@example.com');
    expect(lines[12000]).toContain('user11999@example.com');
    // 5000 + 5000 + 2000: three batched queries, never one 50k fetch.
    expect(findMany).toHaveBeenCalledTimes(3);
    for (const call of findMany.mock.calls) {
      expect(call[0].take).toBeLessThanOrEqual(5000);
    }
    const auditArgs = prisma.auditLog.create.mock.calls[0]![0];
    expect(auditArgs.data.after.rowCount).toBe(12000);
  });

  it('public story lists carry the guardrail cap', async () => {
    const capped = () => jest.fn(async (_args: { take: number }) => []);
    const prisma = {
      contentBlock: { findMany: capped() },
      teamMember: { findMany: capped() },
      timelineItem: { findMany: capped() },
      supplier: { findMany: capped() },
    };
    const service = new PublicContentService(prisma as never);
    await service.getStory();
    for (const model of Object.values(prisma)) {
      const args = model.findMany.mock.calls[0]![0];
      expect(args.take).toBe(PUBLIC_CONTENT_CAP);
    }
  });
});
