import { parseAuditRange, AuditLogsController } from '../audit-logs/audit-logs.module';
import { redactAuditValue } from '../audit-logs/shared.util';
import {
  DashboardController, sanitizeCommissionRatePercent,
} from '../dashboard/dashboard.service';
import { ReportsController } from '../reports/reports.service';
import { resolveRange } from '../reports/date-range';
import { buildPdf, ExportsController, ExportsService } from './exports.service';

/**
 * Round 19A: exports/dashboard/reports/audit-logs edge hunt.
 * - audit date filters must not silently roll invalid dates over or
 *   parse naive timestamps in the server timezone;
 * - audit redaction must cover signature/private-key/OTP-style keys and
 *   credential-shaped prose (round-18 webhook alerts carry `reason`);
 * - export list must re-check per-type permission like detail/download;
 * - invalid/oversized export filters are rejected before a job row (and
 *   its stored filters JSON) is created;
 * - PDF line truncation is disclosed, download filename is sanitised;
 * - private admin GETs are no-store; export creation is throttled;
 * - a corrupted commission-rate setting cannot produce NaN/huge money;
 * - the 9999-12-31 custom-range bound is a 400, not an Invalid Date.
 */

describe('round19a audit range parsing', () => {
  it('rejects invalid calendar datetimes instead of rolling over', () => {
    expect(() => parseAuditRange('2026-02-31T00:00:00Z')).toThrow(/valid date/);
    expect(() => parseAuditRange('2026-01-01T25:00:00Z')).toThrow(/valid date/);
    expect(() => parseAuditRange(undefined, '2026-04-31T00:00:00Z')).toThrow(/valid date/);
  });

  it('rejects non-ISO and naive (zone-less) timestamps', () => {
    expect(() => parseAuditRange('Jan 1 2026')).toThrow(/valid date/);
    expect(() => parseAuditRange('2026/01/01')).toThrow(/valid date/);
    // Naive ISO would parse in the server timezone — ambiguous filter.
    expect(() => parseAuditRange('2026-01-01T10:00:00')).toThrow(/valid date/);
    expect(() => parseAuditRange('2026-01-01 10:00:00Z')).toThrow(/valid date/);
  });

  it('still accepts date-only and offset timestamps', () => {
    const { from, toExclusive } = parseAuditRange(
      '2026-01-01T05:30:00+05:30', '2026-01-02',
    );
    expect(from?.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(toExclusive?.toISOString()).toBe('2026-01-03T00:00:00.000Z');
  });
});

describe('round19a audit redaction completeness', () => {
  it('redacts signature/private-key/credential/otp/pin/cvv/card keys', () => {
    const out = redactAuditValue({
      signature: 'sig-value', privateKey: 'pk-value', credentials: 'cred-value',
      otpCode: '123456', pinCode: '9876', cvv: '321', cardNumber: '4242424242424242',
      isPinned: true, status: 'PAID',
    }) as Record<string, unknown>;
    const json = JSON.stringify(out);
    for (const leak of ['sig-value', 'pk-value', 'cred-value', '123456',
      '9876', '4242424242424242']) {
      expect(json).not.toContain(leak);
    }
    expect(out.isPinned).toBe(true); // 'pin' substring must not nuke this
    expect(out.status).toBe('PAID');
  });

  it('masks credential-shaped prose and sensitive URL params', () => {
    const out = redactAuditValue({
      reason: 'auth failed: Bearer abc.def-123 with sk_live_51H7example and whsec_example123',
      detail: 'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart card 4242 4242 4242 4242',
      link: 'https://x.test/cb?access_token=tok123&signature=sig456&api_key=key789&ok=1',
    }) as Record<string, string>;
    const json = JSON.stringify(out);
    for (const leak of ['abc.def-123', 'sk_live_51H7example', 'whsec_example123',
      'eyJhbGciOiJIUzI1NiJ9', '4242 4242', 'tok123', 'sig456', 'key789']) {
      expect(json).not.toContain(leak);
    }
    expect(out.link).toContain('ok=1');
  });

  it('round-18 webhook alert payload keeps reconciliation ids, no PII', () => {
    const out = redactAuditValue({
      stripeEventId: 'evt_1', eventType: 'payment_intent.succeeded',
      outcome: 'rejected-intent-mismatch',
      reason: 'intent pi_other does not belong to payment pay-1',
      objectId: 'pi_other', intentId: 'pi_other',
      received: { amountCents: 500, currency: 'usd', status: 'succeeded' },
      expected: { amountCents: 500, currency: 'usd', providerRef: 'pi_mine' },
      disputeId: 'dp_1', refundId: 'ref-1',
    }) as Record<string, unknown>;
    expect(out.stripeEventId).toBe('evt_1');
    expect(out.intentId).toBe('pi_other');
    expect((out.expected as Record<string, unknown>).providerRef).toBe('pi_mine');
  });
});

describe('round19a exports list permission re-check', () => {
  function makeService() {
    const findMany = jest.fn(async (_args: { where: Record<string, unknown> }) => []);
    const count = jest.fn(async (_args: { where: Record<string, unknown> }) => 0);
    const prisma = { exportJob: { findMany, count } };
    return { service: new ExportsService(prisma as never, {} as never), findMany };
  }
  const q = { page: 1, limit: 20, skip: 0, take: 20 } as never;

  it('owner without a type permission does not list that type', async () => {
    const { service, findMany } = makeService();
    await service.list(q, { id: 'owner-1', role: 'OWNER', permissions: ['orders.read'] });
    expect(findMany.mock.calls[0]![0].where.type).toEqual({ in: ['orders'] });
  });

  it('explicit type filter without its permission matches nothing', async () => {
    const { service, findMany } = makeService();
    await service.list(
      { page: 1, limit: 20, skip: 0, take: 20, type: 'customers' } as never,
      { id: 'u1', permissions: ['orders.read'] },
    );
    expect(findMany.mock.calls[0]![0].where.type).toEqual({ in: [] });
  });
});

describe('round19a export filter validation before job creation', () => {
  function makeService() {
    const create = jest.fn(async () => ({ id: 'job-1' }));
    const prisma = { exportJob: { create } };
    return { service: new ExportsService(prisma as never, {} as never), create };
  }
  const actor = { id: 'u1', permissions: ['customers.export'] };

  it('rejects unknown filter keys (incl. stored-range override) pre-create', async () => {
    const { service, create } = makeService();
    await expect(service.create(
      { type: 'customers', format: 'CSV', filters: { from: '1999-01-01' } } as never,
      actor,
    )).rejects.toThrow(/not supported/);
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects oversized filter values pre-create', async () => {
    const { service, create } = makeService();
    await expect(service.create(
      { type: 'customers', format: 'CSV', filters: { tag: 'x'.repeat(201) } } as never,
      actor,
    )).rejects.toThrow(/filters\.tag/);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('round19a pdf + download filename', () => {
  it('PDF discloses 160-char line truncation', () => {
    const pdf = buildPdf('T', ['a'], [['x'.repeat(300)]]).toString();
    expect(pdf).toMatch(/truncated to 160 characters/);
  });

  it('download disposition cannot be split by a legacy job type', async () => {
    const prisma = {
      exportJob: {
        findUnique: jest.fn(async () => ({
          id: 'job-1', type: 'orders";\r\nX-Evil: 1', format: 'CSV',
          status: 'COMPLETED', fileUrl: 'exports/job-1.csv', rowCount: 1,
          requestedById: 'u1', expiresAt: new Date(Date.now() + 60_000),
        })),
      },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const storage = { get: jest.fn(async () => Buffer.from('a,b\r\n')) };
    const service = new ExportsService(prisma as never, storage as never);
    const file = await service.download('job-1', { id: 'u1', permissions: [] });
    const disposition = file.getHeaders().disposition ?? '';
    expect(disposition).not.toContain('\r');
    expect(disposition).not.toContain('\n');
    expect(disposition).not.toContain('X-Evil:');
  });
});

describe('round19a private cache headers + export throttle', () => {
  const headersOf = (proto: object, method: string) =>
    Reflect.getMetadata('__headers__', (proto as Record<string, object>)[method]!) as
      Array<{ name: string; value: string }> | undefined;

  it('dashboard/reports/audit/exports GETs are private, no-store', () => {
    const targets: Array<[object, string]> = [
      [DashboardController.prototype, 'summary'],
      [DashboardController.prototype, 'checklist'],
      [ReportsController.prototype, 'revenue'],
      [ReportsController.prototype, 'reservations'],
      [ReportsController.prototype, 'giftCards'],
      [ReportsController.prototype, 'payments'],
      [ReportsController.prototype, 'customers'],
      [AuditLogsController.prototype, 'list'],
      [AuditLogsController.prototype, 'detail'],
      [ExportsController.prototype, 'list'],
      [ExportsController.prototype, 'detail'],
    ];
    for (const [proto, method] of targets) {
      expect(headersOf(proto, method)).toContainEqual({
        name: 'Cache-Control', value: 'private, no-store',
      });
    }
  });

  it('export creation is throttled (expensive synchronous generation)', () => {
    expect(
      Reflect.getMetadata('THROTTLER:LIMITdefault', ExportsController.prototype.create),
    ).toBe(10);
  });
});

describe('round19a commission rate + range bounds', () => {
  it('sanitises a corrupted commission-rate setting to the 25 default', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, 101, 'abc', null, undefined, {}]) {
      expect(sanitizeCommissionRatePercent(bad)).toBe(25);
    }
    expect(sanitizeCommissionRatePercent(0)).toBe(0);
    expect(sanitizeCommissionRatePercent(20)).toBe(20);
    expect(sanitizeCommissionRatePercent(100)).toBe(100);
  });

  it('custom range ending 9999-12-31 is a validation error, not Invalid Date', () => {
    expect(() => resolveRange({ preset: 'custom', from: '9999-12-01', to: '9999-12-31' }))
      .toThrow(/9999-12-31|maximum/);
  });

  it('leap-day custom range and previous period stay exact', () => {
    const r = resolveRange({
      preset: 'custom', from: '2024-02-28', to: '2024-03-01',
      timeZone: 'America/New_York',
    });
    expect(r.localToExclusive).toBe('2024-03-02');
    expect(r.to.getTime() - r.from.getTime()).toBe(3 * 24 * 3600 * 1000);
    expect(r.previous.to).toEqual(r.from);
  });
});
