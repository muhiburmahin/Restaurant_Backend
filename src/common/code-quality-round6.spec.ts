import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { divideRoundHalfUp, formatCents } from './utils/money.util';
import { csvSafeCell, normalizeCode } from './utils/security.util';
import { percentDiscountCents, normalizePromoCode } from '../modules/promotions/promo-validation';
import { normalizeGiftCardSecret as giftNormalize } from '../modules/gift-cards/gift-card-money';
import { normalizeGiftCardSecret as pricingNormalize } from '../modules/orders/pricing';
import { csvCell } from '../modules/exports/exports.service';
import { isRealDateOnly } from '../modules/reports/date-range';
import { isValidDateString } from '../modules/reservations/reservation-engine';
import { AuditLogQueryDto } from '../modules/audit-logs/audit-logs.module';
import { UpdateMenuItemDto } from '../modules/menu/dto';
import { UpsertHoursDto } from '../modules/restaurant-config/dto';
import { writeAudit } from '../modules/restaurant-config/shared';
import type { PrismaService } from '../database/prisma.service';

describe('round-6 money/code dedupe', () => {
  it('formatCents matches the previous inline toFixed rendering', () => {
    expect(formatCents(0)).toBe('$0.00');
    expect(formatCents(5)).toBe('$0.05');
    expect(formatCents(123456)).toBe('$1234.56');
    expect(formatCents(-250)).toBe('$-2.50');
  });

  it('percent discount uses the same half-up division as order tax', () => {
    for (const [subtotal, percent] of [[999, 15], [1, 50], [3333, 33], [10000, 100]] as const) {
      expect(percentDiscountCents(subtotal, percent)).toBe(
        divideRoundHalfUp(subtotal * percent, 100),
      );
    }
    expect(divideRoundHalfUp(105, 10)).toBe(11); // .5 rounds up
    expect(divideRoundHalfUp(104, 10)).toBe(10);
  });

  it('gift-card and promo code normalization share one implementation', () => {
    expect(normalizeCode(' ab-c ')).toBe('AB-C');
    expect(giftNormalize(' ab-c ')).toBe(normalizeCode(' ab-c '));
    expect(pricingNormalize(' ab-c ')).toBe(giftNormalize(' ab-c '));
    expect(normalizePromoCode(' save10 ')).toBe('SAVE10');
  });

  it('exports csvCell is the canonical cell (CR-prefixed formula neutralised)', () => {
    // The old exports-local copy missed \r in the leading-whitespace
    // guard, so "\r=2+5" reached spreadsheets as a formula.
    expect(csvCell('\r=2+5')).toBe(csvSafeCell('\r=2+5'));
    expect(csvCell('\r=2+5')).toContain("'\r=2+5");
    expect(csvCell('a,b')).toBe('"a,b"');
  });

  it('report date-only check is the reservation-engine check', () => {
    for (const v of ['2026-02-28', '2026-02-31', '2026-13-01', 'x', '2026-1-1']) {
      expect(isRealDateOnly(v)).toBe(isValidDateString(v));
    }
  });
});

describe('round-6 DTO bounds (huge strings/arrays are 400s)', () => {
  const errorsFor = (cls: new () => object, payload: Record<string, unknown>) =>
    validateSync(plainToInstance(cls, payload)).map((e) => e.property);

  it('audit-log date filters are length-capped', () => {
    expect(errorsFor(AuditLogQueryDto, { from: 'x'.repeat(65) })).toContain('from');
    expect(errorsFor(AuditLogQueryDto, { from: '2026-01-01', to: '2026-01-31' })).toEqual([]);
  });

  it('menu item arrays and entries are capped', () => {
    expect(
      errorsFor(UpdateMenuItemDto, { spiceLevels: Array(21).fill('Hot') }),
    ).toContain('spiceLevels');
    expect(
      errorsFor(UpdateMenuItemDto, { spiceLevels: ['x'.repeat(41)] }),
    ).toContain('spiceLevels');
    expect(
      errorsFor(UpdateMenuItemDto, { availableDays: [0, 1, 2, 3, 4, 5, 6, 0] }),
    ).toContain('availableDays');
    expect(errorsFor(UpdateMenuItemDto, { sortOrder: 1_000_001 })).toContain('sortOrder');
  });

  it('weekly hours cannot exceed 7 days', () => {
    const day = { dayOfWeek: 1 };
    expect(errorsFor(UpsertHoursDto, { days: Array(8).fill(day) })).toContain('days');
  });
});

describe('round-6 writeAudit unification', () => {
  it('config/menu/promotions audit snapshots are redacted like everywhere else', async () => {
    const create = jest.fn().mockResolvedValue({});
    const prisma = { auditLog: { create } } as unknown as PrismaService;
    await writeAudit(prisma, {
      actorId: 'u1',
      action: 'menu.update',
      entityType: 'MenuItem',
      entityId: 'm1',
      after: { contactEmail: 'guest@example.com', apiKey: 'sk-live-123' },
    });
    const data = create.mock.calls[0][0].data;
    expect(JSON.stringify(data.after)).not.toContain('guest@example.com');
    expect(JSON.stringify(data.after)).not.toContain('sk-live-123');
  });

  it('stays best-effort: an audit failure never fails the committed write', async () => {
    const prisma = {
      auditLog: { create: jest.fn().mockRejectedValue(new Error('db down')) },
    } as unknown as PrismaService;
    await expect(
      writeAudit(prisma, { action: 'x', entityType: 'Y' }),
    ).resolves.toBeUndefined();
  });
});
