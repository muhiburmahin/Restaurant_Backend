import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { StreamableFile } from '@nestjs/common';
import { of } from 'rxjs';
import { ResponseInterceptor } from '../../common/interceptors/response.interceptor';
import {
  buildPageMeta,
  paginate,
  PaginationDto,
} from '../../common/dto/pagination.dto';
import { redactAuditValue } from './shared.util';
import { AuditLogsService } from './audit-logs.module';
import { presentPayment, presentRefund } from '../payments/payments-shared';
import { PaymentsService } from '../payments/payments.service';
import { ReviewsService } from '../reviews/reviews.service';
import {
  NotificationsAdminService,
  presentLog,
} from '../notifications/notifications-admin.service';
import { EnquiriesCatalogueService } from '../enquiries/enquiries-catalogue.service';
import { GiftCardsAdminCommands } from '../gift-cards/gift-cards-admin.commands';
import { OutboxService } from '../../common/outbox/outbox.service';
import { presentSpecialDate } from '../restaurant-config/restaurant-config-hours';
import {
  serializeReservation,
  serializeReservationNote,
} from '../reservations/reservation-presenter';
import { presentBooking } from '../events/events-helpers';
import { computeEstimate } from '../enquiries/enquiries-estimate';
import { percentDiscountCents } from '../promotions/promo-validation';
import { formatCents } from '../../common/utils/money.util';

/**
 * Round-15 API response-shape consistency.
 *
 * Contract (docs/api/README.md): every JSON response is the
 * { success:true, data, requestId } envelope; every list response is
 * data:{ items, meta:{ page, limit, total, totalPages, hasNextPage,
 * hasPreviousPage } }; instants are ISO-8601 UTC, business dates
 * YYYY-MM-DD; money is integer cents (*Cents); no passwordHash /
 * token-hash / provider-internal field ever leaves, on public OR
 * admin responses.
 *
 * Method: runtime-sample the serializers and the list/detail services
 * that shape their own payloads (mocked Prisma), plus source scans
 * over every controller route and every serializer-bearing file so a
 * new endpoint cannot silently opt out. Composite documents (public
 * menu tree, story/press pages, dashboard summary, reports,
 * permissions/segments catalogues, weekly hours, checklist) are not
 * lists and carry no pagination meta by design.
 *
 * Defects found and fixed this round:
 *  - admin payments/refunds (list, detail, and the copies nested in
 *    order/reservation/enquiry detail) returned raw rows:
 *    providerMeta (idempotency keys, pending gift-card order details),
 *    attempt rawResponse (verbatim provider payload), refund
 *    idempotencyKey. Now presentPayment/presentRefund strip them.
 *  - admin reviews returned reservationCode (a booking-lookup
 *    credential with the guest phone). Now adminShape strips it.
 *  - admin notification logs returned stored bodies verbatim —
 *    newsletter confirm/unsubscribe token URLs — and claim tokens in
 *    the error column. Now presentLog scrubs both on read.
 *  - audit redaction missed *Hash keys other than pin/code,
 *    idempotencyKey, providerMeta, rawResponse, confirm/unsubscribe
 *    URLs and token= inside string values.
 *  - five admin catalogue lists (suites, set menus, catering
 *    packages, enquiry add-ons, gift-card designs) returned bare,
 *    unbounded arrays; reservation notes silently capped at 200 with
 *    no meta; dead-letter list had {items,total} with no meta. All
 *    now paginate with the standard meta (notes/dead-letter keep
 *    their legacy keys alongside).
 *  - special dates emitted a midnight-UTC datetime for a @db.Date
 *    business date; now YYYY-MM-DD like the input.
 */

const SRC = join(__dirname, '..', '..');
const API_ROOT = join(SRC, '..');
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Keys that must never appear in any response payload. */
const FORBIDDEN_KEYS = new Set([
  'passwordHash',
  'mfaSecret',
  'tokenHash',
  'refreshTokenHash',
  'pinHash',
  'codeHash',
  'ipHash',
  'requestHash',
  'voterKey',
  'providerMeta',
  'rawResponse',
  'idempotencyKey',
  'reservationCode',
  'publicId',
  'fileUrl',
]);

/** JSON round-trip: exactly what the client receives. */
function wire<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Recursively assert the wire shape: no forbidden keys, *Cents are
 * integer numbers, *At instants are ISO strings (or null), and
 * date/day business dates are YYYY-MM-DD.
 */
function assertWireShape(value: unknown, path = 'data'): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertWireShape(item, `${path}[${i}]`));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    // A forbidden key may only survive as an audit-redaction marker.
    expect([
      `${path}.${key}`,
      FORBIDDEN_KEYS.has(key) && v !== '[redacted]',
    ]).toEqual([`${path}.${key}`, false]);
    if (key.endsWith('Cents') && v !== null) {
      expect([`${path}.${key}`, typeof v, Number.isInteger(v)]).toEqual([
        `${path}.${key}`,
        'number',
        true,
      ]);
    }
    if (key.endsWith('At') && v !== null) {
      expect([`${path}.${key}`, typeof v === 'string' && ISO_INSTANT.test(v)]).toEqual([
        `${path}.${key}`,
        true,
      ]);
    }
    if ((key === 'date' || key === 'day') && typeof v === 'string') {
      expect([`${path}.${key}`, DATE_ONLY.test(v)]).toEqual([
        `${path}.${key}`,
        true,
      ]);
    }
    assertWireShape(v, `${path}.${key}`);
  }
}

function assertListShape(value: unknown): void {
  const list = wire(value) as {
    items: unknown[];
    meta: Record<string, unknown>;
  };
  expect(Array.isArray(list.items)).toBe(true);
  expect(Object.keys(list.meta).sort()).toEqual([
    'hasNextPage',
    'hasPreviousPage',
    'limit',
    'page',
    'total',
    'totalPages',
  ]);
  expect(Number.isInteger(list.meta.page)).toBe(true);
  expect(Number.isInteger(list.meta.limit)).toBe(true);
  expect(Number.isInteger(list.meta.total)).toBe(true);
  expect(Number.isInteger(list.meta.totalPages)).toBe(true);
  expect(typeof list.meta.hasNextPage).toBe('boolean');
  expect(typeof list.meta.hasPreviousPage).toBe('boolean');
  assertWireShape(list);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return name.endsWith('.ts') && !name.endsWith('.spec.ts') ? [full] : [];
  });
}

const pageQuery = (page = 1, limit = 20): PaginationDto => {
  const q = new PaginationDto();
  q.page = page;
  q.limit = limit;
  return q;
};

const D = new Date('2026-12-18T11:00:00.000Z');

// ---------------------------------------------------------------- envelope
describe('round15 envelope', () => {
  const intercept = (data: unknown, requestId?: string) => {
    const interceptor = new ResponseInterceptor();
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({ requestId }) }),
    } as never;
    let out: unknown;
    interceptor
      .intercept(ctx, { handle: () => of(data) } as never)
      .subscribe((v) => (out = v));
    return out;
  };

  it('wraps detail, list, scalar and null payloads identically', () => {
    for (const data of [
      { id: 'x', totalCents: 100 },
      paginate([{ id: 'x' }], 1, 1, 20),
      'ok',
      null,
    ]) {
      expect(intercept(data, 'req_1')).toEqual({
        success: true,
        data,
        requestId: 'req_1',
      });
    }
    expect(intercept({ id: 'x' })).toMatchObject({ requestId: 'unknown' });
  });

  it('passes file downloads through unwrapped (only exception)', () => {
    const file = new StreamableFile(Buffer.from('a,b'));
    expect(intercept(file, 'req_1')).toBe(file);
    const buf = Buffer.from('x');
    expect(intercept(buf, 'req_1')).toBe(buf);
  });

  it('is registered globally and every route declares an envelope response', () => {
    const appModule = readFileSync(join(SRC, 'app.module.ts'), 'utf8');
    expect(appModule).toContain(
      '{ provide: APP_INTERCEPTOR, useClass: ResponseInterceptor }',
    );
    let routes = 0;
    const missing: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const text = readFileSync(file, 'utf8');
      if (!text.includes('@Controller')) continue;
      for (const match of text.matchAll(/@(Get|Post|Patch|Put|Delete)\(/g)) {
        routes += 1;
        const before = text.slice(Math.max(0, match.index - 800), match.index);
        if (
          !/Api(Ok|Created)(Typed)?EnvelopeResponse|ApiFileDownloadResponse/.test(before)
        ) {
          missing.push(`${file}:${text.slice(0, match.index).split('\n').length}`);
        }
      }
    }
    expect(routes).toBeGreaterThan(300);
    expect(missing).toEqual([]);
  });
});

// -------------------------------------------------------------- pagination
describe('round15 pagination meta', () => {
  it('buildPageMeta is exact at empty/exact/overflow boundaries', () => {
    expect(buildPageMeta(1, 20, 0)).toEqual({
      page: 1, limit: 20, total: 0, totalPages: 0,
      hasNextPage: false, hasPreviousPage: false,
    });
    expect(buildPageMeta(2, 20, 40)).toEqual({
      page: 2, limit: 20, total: 40, totalPages: 2,
      hasNextPage: false, hasPreviousPage: true,
    });
    expect(buildPageMeta(3, 20, 41)).toMatchObject({
      totalPages: 3, hasNextPage: false, hasPreviousPage: true,
    });
    expect(buildPageMeta(1, 20, 41)).toMatchObject({
      totalPages: 3, hasNextPage: true, hasPreviousPage: false,
    });
    // Out-of-range page/limit clamp instead of lying.
    expect(buildPageMeta(99_999, 500, 10)).toMatchObject({
      page: 10_000, limit: 100, totalPages: 1,
    });
  });

  it('every paginated list service goes through paginate/buildPageMeta', () => {
    // Public + admin list endpoints, by implementing file. A list
    // endpoint added without the shared helper fails the route scan
    // above only if it also drops its envelope decorator, so pin the
    // known set here.
    const listFiles = [
      'modules/account/account.service.ts',
      'modules/audit-logs/audit-logs.module.ts',
      'modules/careers/careers.service.ts',
      'modules/customers/customers-admin.ts',
      'modules/enquiries/enquiries.service.ts',
      'modules/enquiries/enquiries-catalogue.service.ts',
      'modules/events/events-queries.service.ts',
      'modules/exports/exports.service.ts',
      'modules/gift-cards/gift-cards-admin.commands.ts',
      'modules/loyalty/loyalty.service.ts',
      'modules/media/media.service.ts',
      'modules/menu/menu-admin-catalogue.commands.ts',
      'modules/menu/menu-admin-options.commands.ts',
      'modules/notifications/notifications-admin.service.ts',
      'modules/orders/orders-queries.ts',
      'modules/payments/payments-intents.ts',
      'modules/payments/payments-refunds.ts',
      'modules/promotions/promotions.service.ts',
      'modules/public-content/public-content-admin.ts',
      'modules/public-content/public-content-inbox.ts',
      'modules/public-content/public-content-queries.ts',
      'modules/reservations/reservations-queries.service.ts',
      'modules/restaurant-config/restaurant-config-hours.ts',
      'modules/restaurant-config/restaurant-config-policies.ts',
      'modules/restaurant-config/restaurant-config-settings.ts',
      'modules/restaurant-config/restaurant-config-tables.ts',
      'modules/reviews/reviews.service.ts',
      'modules/staff/staff-admin.service.ts',
      'modules/waitlist/waitlist-admin.ts',
      'common/outbox/outbox.service.ts',
    ];
    for (const rel of listFiles) {
      const text = readFileSync(join(SRC, rel), 'utf8');
      expect([rel, /paginate\(|buildPageMeta\(/.test(text)]).toEqual([rel, true]);
    }
  });

  it('no list service returns a bare mapped array any more', () => {
    const bare =
      /return (suites|menus|packages|designs|addOns)\.map\(/;
    const offenders = sourceFiles(SRC).filter((file) =>
      bare.test(readFileSync(file, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});

// ------------------------------------------------- sampled list/detail I/O
describe('round15 sampled list/detail responses (mocked Prisma)', () => {
  it('admin catalogue lists paginate (suites + gift-card designs)', async () => {
    const suite = {
      id: 'suite-1', name: 'Hearth', minimumSpendCents: 50000,
      roomFeeCents: 10000, createdAt: D, updatedAt: D, deletedAt: null,
    };
    const enquiries = new EnquiriesCatalogueService({
      suite: {
        findMany: async () => [suite],
        count: async () => 1,
      },
      enquiry: { groupBy: async () => [] },
    } as never);
    const suites = await enquiries.adminListSuites(pageQuery());
    assertListShape(suites);
    expect(suites.meta).toMatchObject({ total: 1, totalPages: 1 });

    const designs = new GiftCardsAdminCommands(
      {
        giftCardDesign: {
          findMany: async () => [
            { id: 'd1', slug: 'classic', name: 'Classic', isActive: true },
          ],
          count: async () => 1,
        },
        giftCard: { groupBy: async () => [] },
      } as never,
      {} as never,
      {} as never,
    );
    assertListShape(await designs.adminListDesigns(pageQuery()));
  });

  it('admin payments list/detail and refunds strip provider internals', async () => {
    const payment = {
      id: 'pay-1', purpose: 'ORDER', provider: 'STRIPE', status: 'PAID',
      amountCents: 2599, currency: 'usd', providerRef: 'pi_1',
      providerMeta: { idempotencyKey: 'k-1', buyerEmail: 'a@example.com' },
      orderId: 'ord-1', createdAt: D, updatedAt: D,
      attempts: [
        {
          id: 'att-1', attemptNumber: 1, status: 'SUCCEEDED',
          providerRef: 'pi_1', rawResponse: { client_secret: 'pi_1_secret_x' },
          createdAt: D, updatedAt: D,
        },
      ],
      refunds: [
        {
          id: 'ref-1', paymentId: 'pay-1', amountCents: 500, status: 'SUCCEEDED',
          providerRef: 're_1', idempotencyKey: 'refund-k', createdAt: D, updatedAt: D,
        },
      ],
    };
    const prisma = {
      $transaction: async (ops: unknown[]) => Promise.all(ops),
      payment: {
        findMany: async () => [payment],
        findUnique: async () => payment,
        count: async () => 1,
      },
      refund: {
        findMany: async () => payment.refunds,
        count: async () => 1,
      },
    };
    const payments = new PaymentsService(
      prisma as never,
      {} as never,
      { get: () => undefined } as never,
    );
    const list = await payments.listPayments(pageQuery() as never);
    assertListShape(list);
    const detail = await payments.getPayment('pay-1');
    assertWireShape(wire(detail));
    expect(JSON.stringify(detail)).not.toContain('secret');
    expect(JSON.stringify(detail)).not.toContain('idempotencyKey');
    assertListShape(await payments.listRefunds(pageQuery() as never));
    // Nested copies (order/reservation/enquiry detail) share the presenter.
    expect(presentPayment(payment)).not.toHaveProperty('providerMeta');
    expect(presentRefund(payment.refunds[0]!)).not.toHaveProperty('idempotencyKey');
  });

  it('admin reviews strip reservationCode; public shape never had it', async () => {
    const review = {
      id: 'rev-1', userId: 'u1', authorName: 'Jane D.', rating: 5,
      title: null, body: 'Great', source: 'DIRECT_BOOKING',
      reservationCode: 'EO-RES-0001', isVerified: true, dishTags: [],
      occasion: null, status: 'PUBLISHED', moderationReason: null,
      isPinned: false, helpfulCount: 0, ownerReply: null,
      ownerRepliedAt: null, recoveryTaskDueAt: null, recoveryNote: null,
      guestConsentContact: false, visitedAt: D, createdAt: D,
      updatedAt: D, deletedAt: null,
    };
    const reviews = new ReviewsService({
      review: {
        findMany: async () => [review],
        count: async () => 1,
        groupBy: async () => [],
      },
    } as never);
    const admin = await reviews.adminList(pageQuery() as never);
    assertListShape(admin);
    expect(JSON.stringify(admin)).not.toContain('EO-RES-0001');
    const pub = await reviews.publicList(pageQuery() as never);
    assertListShape(pub);
    expect(JSON.stringify(pub)).not.toContain('reservationCode');
  });

  it('admin notification logs scrub token URLs and claim tokens', async () => {
    const log = {
      id: 'log-1', channel: 'EMAIL', templateKey: 'newsletter.welcome',
      toAddress: 'a@example.com', subject: 'Welcome',
      body: 'Unsubscribe: https://x.test/newsletter/unsubscribe?token=abc123.sig',
      status: 'SENT', providerRef: null,
      error: 'retry-claimed:2026-12-18T11:00:00.000Z:log-1',
      relatedType: null, relatedId: null, createdAt: D, sentAt: D,
    };
    const admin = new NotificationsAdminService(
      {
        notificationLog: {
          findMany: async () => [log],
          count: async () => 1,
        },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const list = await admin.listLogs(pageQuery() as never);
    assertListShape(list);
    const text = JSON.stringify(list);
    expect(text).not.toContain('abc123');
    expect(text).not.toContain('retry-claimed');
    expect(presentLog(log).body).toContain('token=[redacted]');
  });

  it('audit list/detail redact hashes, idempotency keys and token URLs', async () => {
    const row = {
      id: 'aud-1', actorId: 'u1', action: 'user.update',
      entityType: 'User', entityId: 'u2', ipAddress: null, createdAt: D,
      actor: { id: 'u1', email: 'a@example.com', firstName: 'A', lastName: 'B' },
      before: { passwordHash: '$argon2id$xyz', ipHash: 'deadbeef' },
      after: {
        idempotencyKey: 'k-9',
        providerMeta: { buyerEmail: 'b@example.com' },
        confirmUrl: 'https://x.test/confirm?token=tok123',
        note: 'see https://x.test/c?token=tok456 for details',
        totalCents: 1200,
      },
    };
    const audit = new AuditLogsService({
      auditLog: {
        findMany: async () => [row],
        findUnique: async () => row,
        count: async () => 1,
      },
    } as never);
    const list = await audit.list(pageQuery() as never);
    assertListShape(list);
    const detail = wire(await audit.detail('aud-1'));
    const text = JSON.stringify(detail);
    for (const leaked of ['argon2', 'deadbeef', 'k-9', 'tok123', 'tok456']) {
      expect(text).not.toContain(leaked);
    }
    expect(redactAuditValue({ refreshTokenHash: 'x', codeHash: 'y' })).toEqual({
      refreshTokenHash: '[redacted]',
      codeHash: '[redacted]',
    });
  });

  it('dead-letter list carries meta and withholds payloads', async () => {
    const outbox = new OutboxService({
      outboxEvent: {
        findMany: async () => [
          {
            id: 'evt-1', eventType: 'staff.invited', aggregateType: 'User',
            aggregateId: 'u1', attempts: 5, lastError: 'boom',
            payload: { token: 'invite-token' }, createdAt: D, updatedAt: D,
          },
        ],
        count: async () => 1,
      },
    } as never);
    const list = await outbox.listDeadLetters(50);
    assertListShape(list);
    expect(list.total).toBe(1);
    expect(JSON.stringify(list)).not.toContain('invite-token');
  });
});

// ------------------------------------------------------- serializer shapes
describe('round15 serializer shapes (dates ISO, money integer cents)', () => {
  it('reservation + note: date-only business date, ISO instants, int cents', () => {
    const reservation = {
      id: 'res-1', code: 'EO-RES-0001', status: 'CONFIRMED', source: 'WEB',
      guestName: 'Jane', guestPhone: '+15551234567', guestEmail: null,
      partySize: 2, date: new Date('2026-12-20T00:00:00.000Z'), time: '19:00',
      startsAt: D, endsAt: null, durationMinutes: 120, occasion: null,
      allergyNote: null, guestNote: null, depositRequiredCents: 5000,
      depositStatus: 'DEPOSIT_HELD', holdExpiresAt: null, locationId: 'loc-1',
      seatedAt: null, completedAt: null, cancelledAt: null,
      cancelReason: null, noShowAt: null, version: 1,
      createdAt: D, updatedAt: D,
    };
    const ctx = {
      location: { timezone: 'America/New_York', slug: 'flagship' },
      freeCancelHours: 24,
    } as never;
    const out = wire(serializeReservation(reservation as never, ctx));
    assertWireShape(out);
    expect(out.date).toBe('2026-12-20');
    const note = wire(
      serializeReservationNote({
        id: 'n1', reservationId: 'res-1', authorId: 's1', body: 'VIP',
        isInternal: true, createdAt: D,
      }),
    );
    assertWireShape(note);
    expect(note.createdAt).toBe('2026-12-18T11:00:00.000Z');
  });

  it('special date and event booking presenters emit ISO/date-only', () => {
    const special = wire(
      presentSpecialDate({
        id: 'sd-1', date: new Date('2026-12-25T00:00:00.000Z'),
        label: 'Christmas', createdAt: D, updatedAt: D,
      }),
    );
    assertWireShape(special);
    expect(special.date).toBe('2026-12-25');
    const booking = wire(
      presentBooking({
        id: 'bk-1', status: 'PENDING_PAYMENT', totalCents: 4500,
        holdExpiresAt: D, createdAt: D,
      }),
    );
    assertWireShape(booking);
    expect(booking.holdExpiresAt).toBe('2026-12-18T11:00:00.000Z');
  });

  it('computed money stays integer cents (estimate, promo, formatting)', () => {
    const estimate = computeEstimate({
      guests: 13, perPersonCents: 4999, roomFeeCents: 10001,
      minimumSpendCents: 90000, serviceFeePercent: 18, depositPercent: 25,
      addOns: [
        { slug: 'wine', name: 'Wine', priceCents: 3333, isPerPerson: true },
      ],
    });
    assertWireShape(wire(estimate));
    expect(Number.isInteger(percentDiscountCents(9999, 15))).toBe(true);
    expect(formatCents(1234)).toBe('$12.34');
    expect(formatCents(-250)).toBe('$-2.50');
  });

  it('schema money is Int cents everywhere (no Float/Decimal money)', () => {
    const schema = readFileSync(join(API_ROOT, 'prisma', 'schema.prisma'), 'utf8');
    const moneyFields = [...schema.matchAll(/^\s+(\w*Cents)\s+(\w+)/gm)];
    expect(moneyFields.length).toBeGreaterThan(30);
    for (const [, field, type] of moneyFields) {
      expect([field, type]).toEqual([field, 'Int']);
    }
    expect(schema).not.toMatch(/\w*(Price|Amount|Total|Balance)\w*\s+(Float|Decimal)/);
  });

  it('no serializer returns a sensitive key; raw-row includes are internal-only', () => {
    // A sensitive key assigned in a return object literal is leakage.
    const returnKey =
      /return\s*\{[^}]*\b(passwordHash|mfaSecret|tokenHash|refreshTokenHash|pinHash|codeHash|ipHash|requestHash)\s*:/;
    const offenders = sourceFiles(SRC).filter((file) =>
      returnKey.test(readFileSync(file, 'utf8')),
    );
    expect(offenders).toEqual([]);
    // Whole-row includes of credential-bearing relations: only the two
    // internal loads that never return the row (refresh-session user
    // lookup, scheduled gift-card delivery).
    const wholeRow = sourceFiles(SRC).flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      return [...text.matchAll(/include:\s*\{\s*(user|giftCard):\s*true/g)].map(
        (m) => `${file.replace(`${SRC}/`, '')}:${m[1]}`,
      );
    });
    expect(wholeRow.sort()).toEqual([
      'modules/auth/auth-credentials.ts:user',
      'modules/gift-cards/gift-cards-issue.commands.ts:giftCard',
    ]);
    // One-time credential returns stay confined to their issuing flows.
    const credentialReturns = sourceFiles(SRC)
      .filter((file) =>
        /\b(accessToken|refreshToken|clientSecret|redemptionCode)\s*:/.test(
          readFileSync(file, 'utf8'),
        ),
      )
      .map((file) => file.replace(`${SRC}/`, ''))
      .sort();
    expect(credentialReturns).toEqual([
      'integrations/stripe/stripe.service.ts',
      'modules/auth/auth-credentials.ts',
      'modules/auth/auth-session.ts',
      'modules/auth/auth.service.ts',
      'modules/auth/auth.validation.ts',
      'modules/events/events-booking.service.ts',
      'modules/gift-cards/gift-cards-admin.commands.ts',
      'modules/gift-cards/gift-cards-purchase.commands.ts',
      'modules/payments/payments-intents.ts',
      'modules/payments/payments-shared.ts',
    ]);
  });
});
