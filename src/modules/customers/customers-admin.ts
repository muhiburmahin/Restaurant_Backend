/** Admin customer list/detail/create/update + segment rules
 * (round-11 split from CustomersService). */
import { randomUUID } from 'crypto';
import { Prisma, type ConsentType } from '@prisma/client';
import { parseSort } from '../../common/dto/list-query.dto';
import { paginate } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../database/prisma.service';
import { noEmailPlaceholder } from '../../config/brand';
import { assertPhone, normalizePhoneE164, phoneVariants, validationError, writeAudit } from '../audit-logs/shared.util';
import { CUSTOMER_SEGMENTS, segmentFor, type CreateCustomerDto, type CustomerQueryDto, type UpdateCustomerDto } from './customers.dto';
import { recordConsent } from './customers-consent';

export class CustomersAdmin {
  constructor(private readonly prisma: PrismaService) {}

  private segmentWhere(segment: string | undefined): Prisma.UserWhereInput {
    switch (segment) {
      case 'repeat':
        return { profile: { visitCount: { gte: 2 } } };
      case 'vip':
        return {
          OR: [
            { loyaltyAccount: { tier: 'VIP' } },
            { profile: { lifetimeSpendCents: { gte: 50000 } } },
          ],
        };
      case 'new':
        return {
          createdAt: { gte: new Date(Date.now() - 30 * 24 * 3600 * 1000) },
          profile: { visitCount: { lte: 1 } },
        };
      case 'no-show-risk':
        return { profile: { noShowCount: { gte: 2 } } };
      case 'allergy-note':
        return {
          profile: {
            OR: [
              { allergenNotes: { not: null } },
              { dietaryTags: { isEmpty: false } },
            ],
          },
        };
      default:
        return {};
    }
  }

  async adminList(q: CustomerQueryDto) {
    if (q.segment && !(CUSTOMER_SEGMENTS as readonly string[]).includes(q.segment)) {
      throw validationError(
        `Unknown segment "${q.segment}". Use: ${CUSTOMER_SEGMENTS.join(', ')}.`,
        'segment',
      );
    }
    // AND composition: spreading segment + search used to let the search
    // OR overwrite the VIP segment OR (audit: VIP+search returned everyone).
    const where: Prisma.UserWhereInput = {
      role: 'CUSTOMER',
      deletedAt: null,
      AND: [
        this.segmentWhere(q.segment),
        ...(q.search
          ? [{
              OR: [
                { email: { contains: q.search, mode: 'insensitive' as const } },
                { firstName: { contains: q.search, mode: 'insensitive' as const } },
                { lastName: { contains: q.search, mode: 'insensitive' as const } },
                { phone: { contains: q.search } },
              ],
            }]
          : []),
      ],
    };
    const [items, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: parseSort(q.sort, ['createdAt', 'lastActiveAt', 'firstName']),
        skip: q.skip, take: q.take,
        select: {
          id: true, email: true, phone: true, firstName: true, lastName: true,
          status: true, createdAt: true, lastActiveAt: true,
          profile: {
            select: {
              visitCount: true, lifetimeSpendCents: true, noShowCount: true,
              lastVisitAt: true, tags: true, consentSms: true, consentEmail: true,
              allergenNotes: true, dietaryTags: true, seatingPreference: true,
            },
          },
          loyaltyAccount: { select: { pointsBalance: true, tier: true } },
        },
      }),
      this.prisma.user.count({ where }),
    ]);
    return paginate(
      items.map((u) => ({
        ...u,
        segments: u.profile
          ? segmentFor({ ...u.profile, createdAt: u.createdAt, loyaltyTier: u.loyaltyAccount?.tier })
          : ['all'],
      })),
      total, q.page, q.limit,
    );
  }

  async adminSegments() {
    const base: Prisma.UserWhereInput = { role: 'CUSTOMER', deletedAt: null };
    const counts = await Promise.all(
      CUSTOMER_SEGMENTS.map(async (segment) => ({
        segment,
        count: await this.prisma.user.count({
          where: { ...base, ...this.segmentWhere(segment) },
        }),
      })),
    );
    return { segments: counts };
  }

  async adminDetail(id: string) {
    const user = await this.prisma.user.findFirst({
      where: { id, role: 'CUSTOMER', deletedAt: null },
      select: {
        id: true, email: true, phone: true, firstName: true, lastName: true,
        status: true, createdAt: true, lastLoginAt: true, lastActiveAt: true,
        profile: true,
        loyaltyAccount: {
          include: { transactions: { orderBy: { createdAt: 'desc' }, take: 50 } },
        },
        consentRecords: { orderBy: { recordedAt: 'desc' }, take: 50 },
      },
    });
    if (!user) throw AppError.notFound('Customer');
    const [reservations, orders] = await Promise.all([
      // userId only: matching on phone leaked other guests' history when
      // a number was shared/recycled (audit finding 2).
      this.prisma.reservation.findMany({
        where: { userId: id },
        orderBy: { startsAt: 'desc' }, take: 200,
        select: {
          id: true, code: true, partySize: true, startsAt: true, status: true,
          occasion: true, allergyNote: true,
        },
      }),
      this.prisma.order.findMany({
        where: { userId: id },
        orderBy: { placedAt: 'desc' }, take: 200,
        select: {
          id: true, code: true, type: true, status: true, totalCents: true,
          paymentStatus: true, placedAt: true,
        },
      }),
    ]);
    return { ...user, reservations, orders };
  }

  async adminCreate(dto: CreateCustomerDto, actorId: string) {
    assertPhone(dto.phone);
    const phone = normalizePhoneE164(dto.phone) ?? dto.phone;
    const duplicate = await this.prisma.user.findFirst({
      where: {
        deletedAt: null,
        OR: [
          { phone: { in: phoneVariants(dto.phone) } },
          ...(dto.email ? [{ email: dto.email.trim().toLowerCase() }] : []),
        ],
      },
      select: { id: true, email: true, phone: true },
    });
    if (duplicate) {
      throw AppError.conflict(
        `A customer with this ${phoneVariants(dto.phone).includes(duplicate.phone ?? '') ? 'phone' : 'email'} already exists (${duplicate.id}). Open that profile instead.`,
      );
    }
    const user = await this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
      data: {
        email: dto.email?.trim().toLowerCase() ?? noEmailPlaceholder(`guest-${randomUUID()}`),
        phone,
        // Invited guest record: no usable password until they register/claim.
        passwordHash: '!',
        firstName: dto.firstName.trim(),
        lastName: dto.lastName?.trim() ?? null,
        role: 'CUSTOMER',
        status: 'INVITED',
        profile: {
          create: {
            allergenNotes: dto.allergenNotes ?? null,
            seatingPreference: dto.seatingPreference ?? null,
            // Consent is never fabricated by an admin create (finding 6).
            consentSms: false,
            consentEmail: false,
          },
        },
      },
      select: { id: true, email: true, phone: true, firstName: true, lastName: true, status: true },
      });
      await writeAudit(tx, {
        actorId, action: 'customer.create', entityType: 'User', entityId: created.id,
        after: { phone: created.phone },
      });
      return created;
    });
    return user;
  }

  async adminUpdate(id: string, dto: UpdateCustomerDto, actorId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id, role: 'CUSTOMER', deletedAt: null },
      include: { profile: true },
    });
    if (!user) throw AppError.notFound('Customer');
    if (dto.phone) assertPhone(dto.phone);
    const phone = dto.phone ? (normalizePhoneE164(dto.phone) ?? dto.phone) : undefined;
    if (phone && phone !== user.phone) {
      const duplicate = await this.prisma.user.findFirst({
        where: {
          id: { not: id }, deletedAt: null,
          phone: { in: phoneVariants(dto.phone) },
        },
        select: { id: true },
      });
      if (duplicate) {
        throw AppError.conflict(
          `Another customer already uses this phone (${duplicate.id}).`,
        );
      }
    }
    // Admins may revoke marketing consent, never grant it for a customer.
    if (dto.consentSms === true && user.profile?.consentSms !== true) {
      throw validationError(
        'SMS marketing consent can only be granted by the customer themselves.',
        'consentSms',
      );
    }
    if (dto.consentEmail === true && user.profile?.consentEmail !== true) {
      throw validationError(
        'Email marketing consent can only be granted by the customer themselves.',
        'consentEmail',
      );
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.user.update({
        where: { id },
        data: {
          ...(dto.firstName !== undefined ? { firstName: dto.firstName } : {}),
          ...(dto.lastName !== undefined ? { lastName: dto.lastName } : {}),
          ...(phone !== undefined ? { phone } : {}),
        },
      });
      const profile = await tx.customerProfile.upsert({
        where: { userId: id },
        update: {
          ...(dto.tags !== undefined ? { tags: dto.tags } : {}),
          ...(dto.adminNotes !== undefined ? { adminNotes: dto.adminNotes } : {}),
          ...(dto.allergenNotes !== undefined ? { allergenNotes: dto.allergenNotes } : {}),
          ...(dto.seatingPreference !== undefined ? { seatingPreference: dto.seatingPreference } : {}),
          ...(dto.consentSms !== undefined ? { consentSms: dto.consentSms } : {}),
          ...(dto.consentEmail !== undefined ? { consentEmail: dto.consentEmail } : {}),
        },
        create: {
          userId: id,
          tags: dto.tags ?? [],
          adminNotes: dto.adminNotes ?? null,
          allergenNotes: dto.allergenNotes ?? null,
          seatingPreference: dto.seatingPreference ?? null,
          consentSms: dto.consentSms ?? false,
          consentEmail: dto.consentEmail ?? false,
        },
      });
      const consentChanges: Array<{ type: ConsentType; granted: boolean }> = [];
      if (dto.consentSms !== undefined && dto.consentSms !== user.profile?.consentSms) {
        consentChanges.push({ type: 'SMS_MARKETING', granted: dto.consentSms });
      }
      if (dto.consentEmail !== undefined && dto.consentEmail !== user.profile?.consentEmail) {
        consentChanges.push({ type: 'EMAIL_MARKETING', granted: dto.consentEmail });
      }
      if (dto.transactionalSmsOptOut !== undefined) {
        consentChanges.push({ type: 'SMS_TRANSACTIONAL', granted: !dto.transactionalSmsOptOut });
      }
      if (dto.transactionalEmailOptOut !== undefined) {
        consentChanges.push({ type: 'EMAIL_TRANSACTIONAL', granted: !dto.transactionalEmailOptOut });
      }
      await recordConsent(tx, id, u.email, u.phone, consentChanges, 'admin-customers');
      await writeAudit(tx, {
        actorId, action: 'customer.update', entityType: 'User', entityId: id,
        before: {
          consentSms: user.profile?.consentSms, consentEmail: user.profile?.consentEmail,
          tags: user.profile?.tags,
        },
        after: {
          consentSms: profile.consentSms, consentEmail: profile.consentEmail,
          tags: profile.tags,
        },
      });
      return { user: u, profile };
    });
    return {
      id: updated.user.id, email: updated.user.email, phone: updated.user.phone,
      firstName: updated.user.firstName, lastName: updated.user.lastName,
      profile: updated.profile,
    };
  }
}
