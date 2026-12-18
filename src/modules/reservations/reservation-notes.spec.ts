import { ReservationsService } from './reservations.service';
import { ReservationsController } from './reservations.controller';
import {
  createReservationNoteSchema,
  reservationNoteIdParamSchema,
} from './reservation-notes.validation';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';

/**
 * Round-8: ReservationNote wiring. Internal staff notes are admin-only:
 * list (reservations.read), add/delete (reservations.update), audited
 * in the same transaction, isInternal forced, body never copied into
 * the audit log, and never present on guest/account serializers.
 */

type Rec = Record<string, unknown>;

const noteRow = (over: Rec = {}): Rec => ({
  id: 'note-1',
  reservationId: 'res-1',
  authorId: 'staff-1',
  body: 'VIP guest, quiet corner.',
  isInternal: true,
  createdAt: new Date('2026-12-18T10:00:00.000Z'),
  ...over,
});

function makeService(opts: { reservationExists?: boolean } = {}) {
  const auditCreate = jest.fn(async () => ({}));
  const noteCreate = jest.fn(async ({ data }: { data: Rec }) =>
    noteRow({ ...data, id: 'note-new' }),
  );
  const noteFindFirst = jest.fn(async () => noteRow());
  const noteDeleteMany = jest.fn(async () => ({ count: 1 }));
  const tx: Rec = {
    reservation: {
      findUnique: jest.fn(async () =>
        opts.reservationExists === false ? null : { id: 'res-1' },
      ),
    },
    reservationNote: {
      create: noteCreate,
      findFirst: noteFindFirst,
      deleteMany: noteDeleteMany,
    },
    auditLog: { create: auditCreate },
  };
  const prisma: Rec = {
    $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx)),
    reservation: {
      findUnique: jest.fn(async () =>
        opts.reservationExists === false ? null : { id: 'res-1' },
      ),
    },
    reservationNote: {
      findMany: jest.fn(async () => [
        noteRow({ id: 'note-2', body: 'Latest', createdAt: new Date('2026-12-18T11:00:00.000Z') }),
        noteRow(),
      ]),
      count: jest.fn(async () => 2),
      findFirst: jest.fn(async () =>
        noteRow({ id: 'note-2', body: 'Latest', createdAt: new Date('2026-12-18T11:00:00.000Z') }),
      ),
    },
  };
  const service = new ReservationsService(prisma as never, {} as never);
  return { service, prisma, tx, auditCreate, noteCreate, noteFindFirst, noteDeleteMany };
}

describe('reservation notes validation', () => {
  it('accepts a trimmed body and rejects empty/oversized/unknown keys', () => {
    expect(createReservationNoteSchema.parse({ body: '  hello  ' })).toEqual({
      body: 'hello',
    });
    expect(createReservationNoteSchema.safeParse({ body: '   ' }).success).toBe(false);
    expect(createReservationNoteSchema.safeParse({ body: '' }).success).toBe(false);
    expect(
      createReservationNoteSchema.safeParse({ body: 'x'.repeat(2001) }).success,
    ).toBe(false);
    // isInternal is server-forced; clients cannot set it (or anything else).
    expect(
      createReservationNoteSchema.safeParse({ body: 'hi', isInternal: false }).success,
    ).toBe(false);
    expect(reservationNoteIdParamSchema.safeParse('note-1').success).toBe(true);
    expect(reservationNoteIdParamSchema.safeParse('').success).toBe(false);
  });
});

describe('reservation notes service', () => {
  it('addNote creates an internal note with author and audits without the body', async () => {
    const { service, noteCreate, auditCreate } = makeService();
    const out = await service.addNote('res-1', { body: '  VIP guest  ' }, 'staff-1');
    expect(noteCreate).toHaveBeenCalledWith({
      data: {
        reservationId: 'res-1',
        authorId: 'staff-1',
        body: 'VIP guest',
        isInternal: true,
      },
    });
    expect(out).toMatchObject({ id: 'note-new', body: 'VIP guest', isInternal: true });
    expect(auditCreate).toHaveBeenCalledTimes(1);
    const audit = (auditCreate.mock.calls[0] as unknown as [{ data: Rec }])[0].data;
    expect(audit).toMatchObject({
      actorId: 'staff-1',
      action: 'reservation.note.create',
      entityType: 'Reservation',
      entityId: 'res-1',
    });
    expect(JSON.stringify(audit)).not.toContain('VIP guest');
  });

  it('addNote 404s for a missing reservation and rejects a blank body', async () => {
    const missing = makeService({ reservationExists: false });
    await expect(
      missing.service.addNote('nope', { body: 'hi' }, 'staff-1'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(missing.noteCreate).not.toHaveBeenCalled();

    const { service, noteCreate } = makeService();
    await expect(service.addNote('res-1', { body: '   ' }, 'staff-1')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(noteCreate).not.toHaveBeenCalled();
  });

  it('listNotes returns newest first with count + latest, 404 when missing', async () => {
    const { service } = makeService();
    const out = await service.listNotes('res-1', { page: 1, limit: 20, skip: 0, take: 20 } as never);
    expect(out.notesCount).toBe(2);
    expect(out.notes.map((n) => n.id)).toEqual(['note-2', 'note-1']);
    expect(out.latestNote?.id).toBe('note-2');
    expect(out.notes[0]?.createdAt).toBe('2026-12-18T11:00:00.000Z');

    const missing = makeService({ reservationExists: false });
    await expect(missing.service.listNotes('nope', { page: 1, limit: 20, skip: 0, take: 20 } as never)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('deleteNote is scoped to the reservation and audits without the body', async () => {
    const { service, noteFindFirst, noteDeleteMany, auditCreate } = makeService();
    const out = await service.deleteNote('res-1', 'note-1', 'staff-2');
    expect(out).toEqual({ deleted: true, id: 'note-1' });
    expect(noteFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'note-1', reservationId: 'res-1' } }),
    );
    expect(noteDeleteMany).toHaveBeenCalledWith({
      where: { id: 'note-1', reservationId: 'res-1' },
    });
    const audit = (auditCreate.mock.calls[0] as unknown as [{ data: Rec }])[0].data;
    expect(audit).toMatchObject({
      actorId: 'staff-2',
      action: 'reservation.note.delete',
      entityId: 'res-1',
    });
    expect(JSON.stringify(audit)).not.toContain('VIP guest');
  });

  it('deleteNote 404s for a note belonging to another reservation', async () => {
    const { service, noteFindFirst, noteDeleteMany } = makeService();
    noteFindFirst.mockResolvedValueOnce(null as never);
    await expect(service.deleteNote('res-1', 'note-other', 'staff-1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(noteDeleteMany).not.toHaveBeenCalled();
  });

  it('getAdmin embeds notes, notesCount and latestNote', async () => {
    const { service, prisma } = makeService();
    const row = {
      id: 'res-1',
      code: 'EO-RES-1000-ABCDEF',
      status: 'CONFIRMED',
      source: 'DIRECT_WEB',
      guestName: 'Alex',
      guestPhone: '+12125550123',
      guestEmail: null,
      partySize: 2,
      date: new Date('2026-12-19T00:00:00.000Z'),
      time: '19:30',
      startsAt: new Date('2026-12-20T00:30:00.000Z'),
      endsAt: null,
      durationMinutes: 105,
      area: { slug: 'dining-room', name: 'Dining Room' },
      reservationTables: [],
      occasion: null,
      allergyNote: null,
      guestNote: null,
      depositRequiredCents: 0,
      depositStatus: 'UNPAID',
      holdExpiresAt: null,
      locationId: 'loc-1',
      seatedAt: null,
      completedAt: null,
      cancelledAt: null,
      cancelReason: null,
      noShowAt: null,
      version: 1,
      createdAt: new Date('2026-12-18T09:00:00.000Z'),
      updatedAt: new Date('2026-12-18T09:00:00.000Z'),
      statusHistory: [],
      payments: [],
      notes: [
        noteRow({ id: 'note-2', body: 'Latest', createdAt: new Date('2026-12-18T11:00:00.000Z') }),
        noteRow(),
      ],
    };
    (prisma.reservation as Rec).findUnique = jest.fn(async () => row);
    (service as unknown as Rec).contextForReservation = jest.fn(async () => ({
      location: { id: 'loc-1', slug: 'flagship', name: 'Flagship', timezone: 'America/New_York' },
      freeCancelHours: 24,
    }));
    const out = await service.getAdmin('res-1');
    expect(out.notesCount).toBe(2);
    expect(out.latestNote?.id).toBe('note-2');
    expect(out.notes.map((n) => n.id)).toEqual(['note-2', 'note-1']);
  });
});

describe('reservation notes routes are admin-only', () => {
  const proto = ReservationsController.prototype as unknown as Record<string, unknown>;
  it('list requires reservations.read; add/delete require reservations.update; none public', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.listNotes as object)).toEqual([
      'reservations.read',
    ]);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.addNote as object)).toEqual([
      'reservations.update',
    ]);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.deleteNote as object)).toEqual([
      'reservations.update',
    ]);
    for (const method of ['listNotes', 'addNote', 'deleteNote']) {
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, proto[method] as object)).toBeUndefined();
    }
  });
});
