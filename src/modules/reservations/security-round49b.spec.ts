/**
 * Round 49B: deposit-intent payload credential strip + reservation
 * event-payload PII sweep.
 *
 * reservation.deposit_intent_requested carried the guest code (a
 * credential: code + phone unlocks guest actions) plus a trusted
 * amountCents/idempotencyKey. Anonymize's identity scan could
 * dead-letter the intent event, and a poisoned payload could mint
 * a wrong-amount intent. Now the payload is { reservationId } and
 * the handler re-derives amount due (depositRequiredCents minus
 * deposit credit), code (Stripe description/metadata only) and
 * the idempotency key from the DB row. Legacy in-flight payloads
 * still process — their code/amount/key fields are ignored.
 *
 * The reservation notification payloads (confirmed / hold_created
 * / modified / cancelled / completed / no_show / status_changed /
 * reminder via reservationNotificationPayload, plus hold_expired)
 * likewise carried code + guest name/phone/email, and cancelled
 * carried the free-text reason; the loyalty earn event carried
 * the code. All stripped at creation: the notifications handler
 * re-derives recipient/name/code/reason from the DB row at send
 * time (see notifications security-round49b spec).
 */
import { Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ReservationDepositService } from './reservation-deposit.service';
import { reservationNotificationPayload } from './reservation-presenter';

type Rec = Record<string, unknown>;

interface RigOpts {
  status?: string;
  depositRequiredCents?: number;
  version?: number;
  /** Captured deposit payments (net of succeeded refunds). */
  paidCents?: number[];
  /** Forfeit ledger amounts (DEPOSIT_FORFEIT_EVENT payloads). */
  forfeits?: number[];
  missing?: boolean;
}

function rig(opts: RigOpts = {}) {
  const createIntent = jest.fn(async (params: Rec) => ({
    paymentId: 'pay-new',
    amountCents: params.amountCents,
  }));
  const prisma: Rec = {
    reservation: {
      findUnique: jest.fn(async () =>
        opts.missing
          ? null
          : {
              id: 'res-1',
              status: opts.status ?? 'PENDING',
              code: 'EO-RES-1000-REAL',
              depositRequiredCents: opts.depositRequiredCents ?? 10_000,
              version: opts.version ?? 7,
            },
      ),
    },
    payment: {
      findMany: jest.fn(async () =>
        (opts.paidCents ?? []).map((amountCents) => ({
          amountCents,
          refunds: [],
        })),
      ),
    },
    outboxEvent: {
      findMany: jest.fn(async () =>
        (opts.forfeits ?? []).map((amountCents) => ({
          payload: { reservationId: 'res-1', amountCents },
        })),
      ),
    },
  };
  const service = new ReservationDepositService(
    prisma as never,
    { createIntent } as never,
    {} as never,
    new Logger('round49b'),
  );
  return { service, createIntent };
}

const legacyPayload = {
  reservationId: 'res-1',
  amountCents: 999_999,
  code: 'EO-RES-9999-EVIL ada@example.com',
  idempotencyKey: 'reservation-deposit:res-1:999999:v1',
};

describe('round49B deposit intent payload distrust', () => {
  it('legacy/poisoned payload: amount, code and key all derive from the DB row', async () => {
    const r = rig({ paidCents: [4000] });
    await r.service.processDepositIntent(legacyPayload);
    expect(r.createIntent).toHaveBeenCalledTimes(1);
    const params = r.createIntent.mock.calls[0]![0] as Rec;
    // 10_000 required - 4_000 credit, never the payload 999_999.
    expect(params.amountCents).toBe(6000);
    expect(params.reservationId).toBe('res-1');
    expect(params.idempotencyKey).toBe('reservation-deposit:res-1:6000:v7');
    // Code comes from the row, not the payload credential.
    expect(params.metadata).toEqual({ reservationCode: 'EO-RES-1000-REAL' });
    expect(params.description).toContain('EO-RES-1000-REAL');
    expect(JSON.stringify(params)).not.toContain('EVIL');
    expect(JSON.stringify(params)).not.toContain('ada@example.com');
  });

  it('minimal payload: forfeit ledger nets against credit (modify top-up shape)', async () => {
    const r = rig({ paidCents: [10_000], forfeits: [3000] });
    await r.service.processDepositIntent({ reservationId: 'res-1' });
    const params = r.createIntent.mock.calls[0]![0] as Rec;
    // Credit 10_000 - 3_000 forfeited = 7_000; due 3_000.
    expect(params.amountCents).toBe(3000);
    expect(params.idempotencyKey).toBe('reservation-deposit:res-1:3000:v7');
  });

  it('covered deposit: poisoned amount mints nothing', async () => {
    const r = rig({ paidCents: [10_000] });
    await expect(
      r.service.processDepositIntent(legacyPayload),
    ).resolves.toBeNull();
    expect(r.createIntent).not.toHaveBeenCalled();
  });

  it('no deposit required: poisoned amount mints nothing', async () => {
    const r = rig({ depositRequiredCents: 0 });
    await expect(
      r.service.processDepositIntent(legacyPayload),
    ).resolves.toBeNull();
    expect(r.createIntent).not.toHaveBeenCalled();
  });

  it.each(['CANCELLED', 'NO_SHOW'])(
    '%s reservation: no intent, whatever the payload says',
    async (status) => {
      const r = rig({ status });
      await expect(
        r.service.processDepositIntent(legacyPayload),
      ).resolves.toBeNull();
      expect(r.createIntent).not.toHaveBeenCalled();
    },
  );

  it('missing reservation: no intent (nothing to charge)', async () => {
    const r = rig({ missing: true });
    await expect(
      r.service.processDepositIntent(legacyPayload),
    ).resolves.toBeNull();
    expect(r.createIntent).not.toHaveBeenCalled();
  });

  it('missing reservationId throws (visible dead-letter, no money moved)', async () => {
    const r = rig();
    await expect(
      r.service.processDepositIntent({} as never),
    ).rejects.toThrow(/missing reservationId/);
    await expect(
      r.service.processDepositIntent(null as never),
    ).rejects.toThrow(/missing reservationId/);
    expect(r.createIntent).not.toHaveBeenCalled();
  });
});

describe('round49B reservation payload minimization at creation', () => {
  it('notification payload carries no identity strings', () => {
    const payload = reservationNotificationPayload(
      {
        id: 'res-1',
        code: 'EO-RES-1000-REAL',
        guestName: 'Ada Lovelace',
        guestPhone: '+1-555-0100',
        guestEmail: 'ada@example.com',
        partySize: 4,
        date: new Date('2026-12-20T00:00:00.000Z'),
        time: '19:00',
        startsAt: new Date('2026-12-20T19:00:00.000Z'),
        depositRequiredCents: 10_000,
        area: { slug: 'main', name: 'Main dining' },
      } as never,
      {
        location: { timezone: 'America/New_York' },
        freeCancelHours: 24,
      } as never,
    );
    expect(payload.reservationId).toBe('res-1');
    for (const key of ['code', 'guestName', 'guestPhone', 'guestEmail']) {
      expect(payload).not.toHaveProperty(key);
    }
    const serialized = JSON.stringify(payload);
    for (const identity of [
      'EO-RES-1000-REAL', 'Ada', '555-0100', 'ada@example.com',
    ]) {
      expect(serialized).not.toContain(identity);
    }
  });

  it('no creation site builds an intent/cancelled/hold_expired/loyalty payload with identity', () => {
    const read = (f: string) => readFileSync(join(__dirname, f), 'utf8');
    const commands = read('reservations-commands.service.ts');
    const admin = read('reservations-admin.service.ts');
    const presenter = read('reservation-presenter.ts');
    // Deposit intent (create + modify sites, inline calls). The
    // admin-create audit row still records the code — that is an
    // audit record, not an outbox payload.
    expect(commands).not.toMatch(/amountCents: (depositCents|additionalDue),/);
    expect(commands).not.toMatch(/code: (current|created\.reservation)\.code/);
    expect(commands).not.toMatch(/reservation-deposit:\$\{/);
    // Cancelled notification: free-text reason stripped (status
    // history / audit rows still record it).
    expect(commands).not.toMatch(/reason: opts\.reason,\s+byGuest/);
    // Hold-expired + loyalty earn: guest code stripped.
    expect(admin).not.toMatch(/code: (row|candidate)\.code/);
    // Notification payload builder: no identity fields at all
    // (serializeReservation below it legitimately returns them to
    // the guest/admin API, so scope the scan to the builder).
    const builder = presenter.slice(
      presenter.indexOf('export function reservationNotificationPayload'),
      presenter.indexOf('export function serializeReservationNote'),
    );
    expect(builder).not.toMatch(/code: r\.code/);
    expect(builder).not.toMatch(/guest(Name|Phone|Email): r\./);
  });
});
