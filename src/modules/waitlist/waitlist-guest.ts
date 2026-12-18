/** Guest waitlist flow: join, lookup, claim, extend, leave
 * (round-11 split from WaitlistService). */
import { HttpStatus } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { isPlausiblePhone, normalizePhone } from '../reservations/reservation-engine';
import type { JoinWaitlistDto } from './waitlist.dto';
import { ACTIVE, type WaitlistContext } from './waitlist-context';

export class WaitlistGuest {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: WaitlistContext,
  ) {}

  async join(dto: JoinWaitlistDto) {
    if (!isPlausiblePhone(dto.guestPhone)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'guestPhone must contain 10 to 15 digits (country code optional) so we can text you.',
        HttpStatus.BAD_REQUEST,
        { field: 'guestPhone' },
      );
    }
    const location = await this.context.location(this.prisma, dto.locationSlug);
    // Advisory lock on (location, phone): the partial-unique substitute
    // that makes dedupe + create atomic per phone.
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`waitlist-join:${location.id}:${normalizePhone(dto.guestPhone)}`}))`;
      const [freshLocation, settings] = await Promise.all([
        tx.location.findUniqueOrThrow({ where: { id: location.id } }),
        tx.locationSettings.findUnique({ where: { locationId: location.id } }),
      ]);
      if (freshLocation.isComingSoon || settings?.reservationsEnabled === false) {
        throw new AppError(
          ErrorCodes.CONFLICT,
          freshLocation.isComingSoon
            ? `${freshLocation.name} is coming soon and is not taking waitlist entries yet.`
            : 'The waitlist is currently paused for this location. Please call the restaurant.',
          HttpStatus.CONFLICT,
          { field: 'locationSlug' },
        );
      }
      let areaId: string | null = null;
      if (dto.areaSlug) {
        const area = await tx.diningArea.findFirst({
          where: { locationId: location.id, slug: dto.areaSlug, isActive: true, deletedAt: null },
        });
        if (!area) {
          throw new AppError(
            ErrorCodes.VALIDATION_ERROR,
            `areaSlug "${dto.areaSlug}" is not a dining area.`,
            HttpStatus.BAD_REQUEST,
            { field: 'areaSlug' },
          );
        }
        areaId = area.id;
      }
      // Narrow by phone suffix in the DB: capping an unfiltered scan
      // at 500 rows silently missed the duplicate once the queue grew
      // past it (same phone could join twice).
      const active = await tx.waitlistEntry.findMany({
        where: {
          locationId: location.id,
          status: { in: ACTIVE },
          joinedAt: { gte: this.context.staleCutoff() },
          guestPhone: { contains: normalizePhone(dto.guestPhone).slice(-4) },
        },
        include: { area: true },
        orderBy: { joinedAt: 'asc' },
        take: 500,
      });
      const mine = active.find(
        (r) => normalizePhone(r.guestPhone) === normalizePhone(dto.guestPhone),
      );
      if (mine) return { entry: mine, alreadyWaiting: true };
      const entry = await tx.waitlistEntry.create({
        data: {
          locationId: location.id,
          areaId,
          guestName: dto.guestName.trim(),
          guestPhone: dto.guestPhone.trim(),
          partySize: dto.partySize,
          preferredWindow: dto.preferredWindow ?? 'ASAP',
          occasion: dto.occasion,
          allergyNote: dto.allergyNote,
          smsConsent: dto.smsConsent ?? false,
          status: 'WAITING',
        },
        include: { area: true },
      });
      const serialized = await this.context.serialize(entry, { guest: true, client: tx });
      if (serialized.estimatedWaitMinutes) {
        await tx.waitlistEntry.updateMany({
          where: { id: entry.id, status: 'WAITING' },
          data: {
            quotedWaitMinMinutes: serialized.estimatedWaitMinutes.min,
            quotedWaitMaxMinutes: serialized.estimatedWaitMinutes.max,
          },
        });
      }
      return { entry, alreadyWaiting: false, serialized };
    });
    const serialized =
      result.serialized ?? (await this.context.serialize(result.entry, { guest: true }));
    return { ...serialized, alreadyWaiting: result.alreadyWaiting };
  }

  async getByCode(code: string, phone: string) {
    const entry = await this.context.mustFindVerified(this.prisma, code, phone);
    return this.context.serialize(entry, { guest: true });
  }

  /** Guest claims the table inside the hold window. */
  async claim(code: string, phone: string) {
    const updated = await this.prisma.$transaction(async (tx) => {
      if (!(await this.context.lockEntry(tx, code))) {
        throw new AppError(ErrorCodes.NOT_FOUND, 'No waitlist entry matches that code and phone number. Check both and try again.', HttpStatus.NOT_FOUND, { field: 'code' });
      }
      const entry = await this.context.mustFindVerified(tx, code, phone);
      const now = new Date();
      // AT the deadline the hold is expired — same boundary as extend
      // (<=) and fittingFreeTables (table free once holdExpiresAt is
      // not > now), so claim cannot resurrect a table already
      // re-notified to the next party at the expiry instant.
      if (entry.status === 'NOTIFIED' && entry.holdExpiresAt && entry.holdExpiresAt <= now) {
        await this.context.transitionTx(tx, entry, 'EXPIRED');
        throw new AppError(
          ErrorCodes.CONFLICT,
          'Your table hold has expired. Please rejoin the waitlist and we will seat you as soon as we can.',
          HttpStatus.CONFLICT,
          { field: 'code', status: 'EXPIRED' },
        );
      }
      const { extensionMinutes } = entry.locationId
        ? await this.context.policy(tx, entry.locationId)
        : { extensionMinutes: 5 };
      // Claiming extends the deadline so the sweep cannot expire a
      // guest who is on their way to the host stand.
      const extended = new Date(now.getTime() + extensionMinutes * 60_000);
      const holdExpiresAt =
        entry.holdExpiresAt && entry.holdExpiresAt > extended ? entry.holdExpiresAt : extended;
      return this.context.transitionTx(tx, entry, 'CLAIMED', { claimedAt: now, holdExpiresAt });
    });
    return this.context.serialize(updated, { guest: true });
  }

  /** Guest asks for the +5 minute extension (once per hold). */
  async extend(code: string, phone: string) {
    const updated = await this.prisma.$transaction(async (tx) => {
      if (!(await this.context.lockEntry(tx, code))) {
        throw new AppError(ErrorCodes.NOT_FOUND, 'No waitlist entry matches that code and phone number. Check both and try again.', HttpStatus.NOT_FOUND, { field: 'code' });
      }
      const entry = await this.context.mustFindVerified(tx, code, phone);
      if (entry.status !== 'NOTIFIED' && entry.status !== 'CLAIMED') {
        throw new AppError(
          ErrorCodes.INVALID_STATE_TRANSITION,
          `A ${entry.status.toLowerCase()} waitlist entry cannot be extended; extension applies while your table is being held.`,
          HttpStatus.CONFLICT,
          { field: 'status', status: entry.status },
        );
      }
      if (!entry.holdExpiresAt || !entry.notifiedAt || !entry.locationId) {
        throw AppError.conflict('This entry has no active table hold to extend.');
      }
      // Entry was re-read under the row lock, so this deadline check
      // cannot race the expiry sweep: an already-expired hold (table
      // possibly re-notified to the next party) is never resurrected.
      // The sweep performs the EXPIRED transition.
      if (entry.holdExpiresAt <= new Date()) {
        throw new AppError(
          ErrorCodes.CONFLICT,
          'Your table hold has expired and can no longer be extended. Please rejoin the waitlist and we will seat you as soon as we can.',
          HttpStatus.CONFLICT,
          { field: 'code', status: 'EXPIRED' },
        );
      }
      const { holdMinutes, extensionMinutes } = await this.context.policy(tx, entry.locationId);
      const maxHold = new Date(
        entry.notifiedAt.getTime() + (holdMinutes + extensionMinutes) * 60_000,
      );
      // One extension total; claimed entries get claim grace on top.
      const cap = new Date(
        maxHold.getTime() + (entry.status === 'CLAIMED' ? extensionMinutes * 60_000 : 0),
      );
      if (entry.holdExpiresAt >= cap) {
        throw new AppError(
          ErrorCodes.CONFLICT,
          `Your hold has already been extended by ${extensionMinutes} minutes; please check in with the host stand.`,
          HttpStatus.CONFLICT,
          { field: 'code' },
        );
      }
      const claimed = await tx.waitlistEntry.updateMany({
        where: {
          id: entry.id,
          status: entry.status,
          holdExpiresAt: entry.holdExpiresAt,
        },
        data: {
          holdExpiresAt: new Date(entry.holdExpiresAt.getTime() + extensionMinutes * 60_000),
        },
      });
      if (claimed.count === 0) {
        throw AppError.conflict('This waitlist entry changed just now. Please reload and try again.');
      }
      return tx.waitlistEntry.findUniqueOrThrow({
        where: { id: entry.id },
        include: { area: true },
      });
    });
    return this.context.serialize(updated, { guest: true });
  }

  async leave(code: string, phone: string) {
    const updated = await this.prisma.$transaction(async (tx) => {
      if (!(await this.context.lockEntry(tx, code))) {
        throw new AppError(ErrorCodes.NOT_FOUND, 'No waitlist entry matches that code and phone number. Check both and try again.', HttpStatus.NOT_FOUND, { field: 'code' });
      }
      const entry = await this.context.mustFindVerified(tx, code, phone);
      return this.context.transitionTx(tx, entry, 'LEFT', { leftAt: new Date(), holdExpiresAt: null });
    });
    return this.context.serialize(updated, { guest: true });
  }
}
