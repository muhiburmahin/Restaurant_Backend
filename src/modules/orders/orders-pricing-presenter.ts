import { HttpStatus } from '@nestjs/common';
import { formatCents } from '../../common/utils/money.util';
import { ConfigService } from '@nestjs/config';
import type { Order, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { hashGiftCardSecret, resolveGiftCardHmacKey } from '../../common/utils/security.util';
import type { Env } from '../../config/env.schema';
import {
  localDateOf,
  localTimeOf,
  timeToMinutes,
  dayOfWeekOf,
  DEFAULT_TIMEZONE,
} from '../reservations/reservation-engine';
import {
  assertUnitPriceCents,
  maskEmail,
  maskPhone,
  normalizeGiftCardSecret,
  pickupCodeVisible,
  priceOrder,
  sanitizeConfigInt,
  type PricingBreakdown,
} from './pricing';
import { resolveOptionalAuthUserId } from './optional-auth';
import { evaluateMenuAvailability } from '../menu/menu-availability';
import { sanitizeLoyaltyConfig } from '../loyalty/loyalty.service';
import type { OrderLineDto, QuoteOrderDto } from './orders.dto';

export interface PricedLine {
  menuItemId: string;
  nameSnapshot: string;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
  note?: string;
  prepMinutes: number;
  modifiers: Array<{
    modifierOptionId: string;
    groupName: string;
    optionName: string;
    priceDeltaCents: number;
  }>;
}

export interface OrderContext {
  location: { id: string; slug: string; name: string; timezone: string };
  orderingEnabled: boolean;
  orderingPaused: boolean;
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  deliveryFeeCents: number;
  deliveryMinimumCents: number;
  freeDeliveryThresholdCents: number | null;
  prepMinutesDefault: number;
  deliveryEtaMinutes: number | null;
  taxRateMilliPercent: number;
  loyalty: {
    earnPointsPerDollar: number; redeemPoints: number; redeemValueCents: number;
    tiers: Array<{ name: 'MEMBER' | 'REGULAR' | 'VIP'; minLifetimePoints: number }>;
  };
}

/** Pricing + presentation collaborator for OrdersService (see facade). */
export class OrdersPricingPresenter {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Authenticated user id from the Bearer token on a public route.
   * Mirrors AuthGuard's account checks (pwdAt stamp, suspension,
   * deactivation, deletion) so a stale/suspended token cannot spend
   * loyalty points on this @Public route; anything else is a guest.
   */
  authUserId(
    authorization?: string,
    client: PrismaService | Prisma.TransactionClient = this.prisma,
  ): Promise<string | null> {
    return resolveOptionalAuthUserId(
      authorization,
      this.config.get('JWT_ACCESS_SECRET', { infer: true }),
      (userId) =>
        client.user.findFirst({
          where: { id: userId, deletedAt: null },
          select: {
            status: true,
            suspendedAt: true,
            deletedAt: true,
            passwordChangedAt: true,
          },
        }),
    );
  }

  // ------------------------------------------------------------- context

  async loadContext(
    client: PrismaService | Prisma.TransactionClient,
    locationSlug?: string,
  ): Promise<OrderContext> {
    const location = await client.location.findFirst({
      where: {
        isActive: true,
        deletedAt: null,
        ...(locationSlug ? { slug: locationSlug } : {}),
      },
      orderBy: [{ isFlagship: 'desc' }, { sortOrder: 'asc' }],
      include: { settings: true },
    });
    if (!location) throw AppError.notFound('Location');
    const [tax, orderingSetting, loyaltySetting] = await Promise.all([
      client.taxConfiguration.findFirst({
        where: {
          isActive: true,
          OR: [{ locationId: location.id }, { locationId: null }],
          appliesTo: { has: 'ORDER' },
        },
        // Location-specific tax must beat the global (locationId=null)
        // row; Postgres puts NULLs FIRST on DESC, so say nulls last.
        orderBy: { locationId: { sort: 'desc', nulls: 'last' } },
      }),
      client.siteSetting.findUnique({ where: { key: 'ordering.config' } }),
      client.siteSetting.findUnique({ where: { key: 'loyalty.config' } }),
    ]);
    const ordering = (orderingSetting?.value ?? {}) as Record<string, unknown>;
    const loyaltyCfg = (loyaltySetting?.value ?? {}) as Record<string, unknown>;
    const s = location.settings;
    // JSON config money/count values are validated to sane integer
    // ranges; anything else (negative, fractional, absurd) falls back.
    const rawThreshold =
      s?.freeDeliveryThresholdCents ?? ordering.freeDeliveryThresholdCents;
    const freeDeliveryThresholdCents =
      rawThreshold === null || rawThreshold === undefined
        ? null
        : sanitizeConfigInt(rawThreshold, -1, 0, 1_000_000) >= 0
          ? sanitizeConfigInt(rawThreshold, 0, 0, 1_000_000)
          : null;
    return {
      location: {
        id: location.id, slug: location.slug, name: location.name,
        timezone: location.timezone || DEFAULT_TIMEZONE,
      },
      orderingEnabled: s?.orderingEnabled ?? ordering.orderingEnabled !== false,
      orderingPaused: s?.orderingPaused ?? ordering.orderingPaused === true,
      pickupEnabled: s?.pickupEnabled ?? ordering.pickupEnabled !== false,
      deliveryEnabled: s?.deliveryEnabled ?? ordering.deliveryEnabled !== false,
      deliveryFeeCents: sanitizeConfigInt(s?.deliveryFeeCents ?? ordering.deliveryFeeCents, 495, 0, 100_000),
      deliveryMinimumCents: sanitizeConfigInt(s?.deliveryMinimumCents ?? ordering.deliveryMinimumCents, 0, 0, 1_000_000),
      freeDeliveryThresholdCents,
      prepMinutesDefault: sanitizeConfigInt(s?.prepMinutesDefault ?? ordering.prepMinutesDefault, 25, 1, 240),
      deliveryEtaMinutes: sanitizeConfigInt(s?.deliveryEtaMinutes ?? ordering.deliveryEtaMinutes, 45, 0, 600),
      taxRateMilliPercent: sanitizeConfigInt(
        tax?.rateMilliPercent ?? ordering.taxRateMilliPercent, 8875, 0, 30_000,
      ),
      // Single sanitizer shared with the loyalty module, incl. the
      // tier ladder completion earn must honour (round-10: it was
      // hardcoded 1000/5000 in the lifecycle commands).
      loyalty: (() => {
        const cfg = sanitizeLoyaltyConfig(loyaltyCfg);
        return {
          earnPointsPerDollar: cfg.earnPointsPerDollar,
          redeemPoints: cfg.redeemPoints,
          redeemValueCents: cfg.redeemValueCents,
          tiers: cfg.tiers,
        };
      })(),
    };
  }

  assertOrderingOpen(ctx: OrderContext, type: 'PICKUP' | 'DELIVERY'): void {
    if (!ctx.orderingEnabled || ctx.orderingPaused) {
      throw new AppError(
        ErrorCodes.CONFLICT,
        'Online ordering is paused right now. Please call the restaurant to order.',
        HttpStatus.CONFLICT,
        { field: 'type' },
      );
    }
    if (type === 'PICKUP' && !ctx.pickupEnabled) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'Pickup ordering is not available right now; please choose delivery.',
        HttpStatus.BAD_REQUEST,
        { field: 'type' },
      );
    }
    if (type === 'DELIVERY' && !ctx.deliveryEnabled) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'Delivery is not available right now; please choose pickup.',
        HttpStatus.BAD_REQUEST,
        { field: 'type' },
      );
    }
  }

  // --------------------------------------------------------------- lines

  async priceLines(
    client: PrismaService | Prisma.TransactionClient,
    ctx: OrderContext,
    type: 'PICKUP' | 'DELIVERY',
    lines: OrderLineDto[],
    effectiveAt = new Date(),
  ): Promise<PricedLine[]> {
    const ids = [...new Set(lines.map((l) => l.menuItemId))];
    const items = await client.menuItem.findMany({
      where: { id: { in: ids } },
      include: {
        variants: { where: { isActive: true } },
        modifierGroups: { include: { options: true } },
        itemModifierGroups: {
          include: { modifierGroup: { include: { options: true } } },
        },
        category: { include: { menuSection: { include: { menu: true, schedules: true } } } },
        menuSection: { include: { menu: true, schedules: true } },
        availabilitySchedules: true,
      },
    });
    const byId = new Map(items.map((i) => [i.id, i]));
    const localDow = dayOfWeekOf(localDateOf(effectiveAt, ctx.location.timezone));
    const localMinutes = timeToMinutes(localTimeOf(effectiveAt, ctx.location.timezone));

    return lines.map((line, index) => {
      const item = byId.get(line.menuItemId);
      const field = `items[${index}].menuItemId`;
      if (!item || item.deletedAt) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          `items[${index}] is not on the menu any more. Please remove it and try again.`,
          HttpStatus.BAD_REQUEST,
          { field },
        );
      }
      if (item.status === 'SOLD_OUT') {
        throw new AppError(
          ErrorCodes.CONFLICT,
          `"${item.name}" is sold out right now. Please remove it from your order.`,
          HttpStatus.CONFLICT,
          { field, menuItemId: item.id },
        );
      }
      if (item.status !== 'LIVE') {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          `"${item.name}" is not available to order online.`,
          HttpStatus.BAD_REQUEST,
          { field, menuItemId: item.id },
        );
      }
      if (item.dineInOnly || !item.orderableFor.includes(type)) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          `"${item.name}" is not available for ${type.toLowerCase()}.`,
          HttpStatus.BAD_REQUEST,
          { field, menuItemId: item.id },
        );
      }
      // Category / section / menu must be live, and item+section
      // availability schedules are enforced at order time (same rules
      // as the public menu), not just the availableDays shorthand.
      const section = item.menuSection ?? item.category?.menuSection ?? null;
      if (
        !item.category ||
        !item.category.isActive ||
        item.category.deletedAt ||
        (section &&
          (!section.isActive ||
            section.deletedAt ||
            !section.menu.isActive ||
            section.menu.deletedAt))
      ) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          `"${item.name}" is not available to order online.`,
          HttpStatus.BAD_REQUEST,
          { field, menuItemId: item.id },
        );
      }
      const availability = evaluateMenuAvailability(
        {
          status: item.status,
          availableDays: item.availableDays,
          availableFrom: item.availableFrom,
          availableTo: item.availableTo,
          schedules: [
            ...item.availabilitySchedules,
            ...(section?.schedules ?? []),
          ],
        },
        { dayOfWeek: localDow, minutes: localMinutes },
      );
      if (!availability.availableNow) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          availability.reason === 'SOLD_OUT'
            ? `"${item.name}" is sold out right now. Please remove it from your order.`
            : `"${item.name}" is not available at this time.`,
          HttpStatus.BAD_REQUEST,
          { field, menuItemId: item.id },
        );
      }

      assertUnitPriceCents(item.priceCents);
      let unitPrice = item.priceCents;
      let variantName: string | null = null;
      if (item.variants.length > 0 && !line.variantId) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          `items[${index}].variantId is required: "${item.name}" has variants (choose a size/portion).`,
          HttpStatus.BAD_REQUEST,
          { field: `items[${index}].variantId` },
        );
      }
      if (line.variantId) {
        const variant = item.variants.find((v) => v.id === line.variantId);
        if (!variant) {
          throw new AppError(
            ErrorCodes.VALIDATION_ERROR,
            `items[${index}].variantId is not a variant of "${item.name}".`,
            HttpStatus.BAD_REQUEST,
            { field: `items[${index}].variantId` },
          );
        }
        // Variant price is capped to the menu price range; a negative
        // delta can never take the unit price below zero.
        unitPrice = assertUnitPriceCents(
          variant.priceCents ?? item.priceCents + variant.priceDeltaCents,
        );
        variantName = variant.name;
      }

      const groups = [
        ...item.modifierGroups,
        ...item.itemModifierGroups.map((link) => link.modifierGroup),
      ];
      const optionIndex = new Map<string, { group: (typeof groups)[number]; option: (typeof groups)[number]['options'][number] }>();
      for (const group of groups) {
        for (const option of group.options) optionIndex.set(option.id, { group, option });
      }
      const chosen = line.modifierOptionIds ?? [];
      if (new Set(chosen).size !== chosen.length) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          `items[${index}].modifierOptionIds contains duplicates.`,
          HttpStatus.BAD_REQUEST,
          { field: `items[${index}].modifierOptionIds` },
        );
      }
      const perGroup = new Map<string, number>();
      const modifiers: PricedLine['modifiers'] = [];
      let modifiersTotal = 0;
      for (const optionId of chosen) {
        const found = optionIndex.get(optionId);
        if (!found) {
          throw new AppError(
            ErrorCodes.VALIDATION_ERROR,
            `items[${index}] has a modifier that does not belong to "${item.name}".`,
            HttpStatus.BAD_REQUEST,
            { field: `items[${index}].modifierOptionIds` },
          );
        }
        if (!found.option.isAvailable) {
          throw new AppError(
            ErrorCodes.CONFLICT,
            `"${found.option.name}" is unavailable right now. Please choose another option.`,
            HttpStatus.CONFLICT,
            { field: `items[${index}].modifierOptionIds` },
          );
        }
        perGroup.set(found.group.id, (perGroup.get(found.group.id) ?? 0) + 1);
        modifiersTotal += found.option.priceDeltaCents;
        modifiers.push({
          modifierOptionId: found.option.id,
          groupName: found.group.name,
          optionName: found.option.name,
          priceDeltaCents: found.option.priceDeltaCents,
        });
      }
      for (const group of groups) {
        const count = perGroup.get(group.id) ?? 0;
        const min = group.isRequired ? Math.max(1, group.minSelect) : group.minSelect;
        if (count < min) {
          throw new AppError(
            ErrorCodes.VALIDATION_ERROR,
            `"${item.name}" needs ${min} choice${min === 1 ? '' : 's'} for "${group.name}" (you chose ${count}).`,
            HttpStatus.BAD_REQUEST,
            { field: `items[${index}].modifierOptionIds`, group: group.name },
          );
        }
        if (count > group.maxSelect) {
          throw new AppError(
            ErrorCodes.VALIDATION_ERROR,
            `"${item.name}" allows at most ${group.maxSelect} choice${group.maxSelect === 1 ? '' : 's'} for "${group.name}" (you chose ${count}).`,
            HttpStatus.BAD_REQUEST,
            { field: `items[${index}].modifierOptionIds`, group: group.name },
          );
        }
      }

      let unitWithModifiers: number;
      try {
        unitWithModifiers = assertUnitPriceCents(unitPrice + modifiersTotal);
      } catch {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          `"${item.name}" with those modifiers has an invalid price. Please review your choices.`,
          HttpStatus.BAD_REQUEST,
          { field },
        );
      }
      return {
        menuItemId: item.id,
        nameSnapshot: variantName ? `${item.name} (${variantName})` : item.name,
        unitPriceCents: unitWithModifiers,
        quantity: line.quantity,
        lineTotalCents: unitWithModifiers * line.quantity,
        note: line.note,
        prepMinutes: item.prepMinutes,
        modifiers,
      };
    });
  }

  // ------------------------------------------------------- promo / gift

  async resolvePromo(
    client: PrismaService | Prisma.TransactionClient,
    code: string | undefined,
    subtotalCents: number,
  ) {
    if (!code) return null;
    const promo = await client.promoCode.findFirst({
      where: { code: { equals: code.trim().toUpperCase(), mode: 'insensitive' }, deletedAt: null },
    });
    const invalid = (message: string) =>
      new AppError(ErrorCodes.VALIDATION_ERROR, message, HttpStatus.BAD_REQUEST, {
        field: 'promoCode',
      });
    if (!promo || !promo.isActive) throw invalid(`Promo code "${code}" is not valid.`);
    const now = new Date();
    if (promo.startsAt && promo.startsAt > now) {
      throw invalid(`Promo code "${promo.code}" is not active yet.`);
    }
    if (promo.endsAt && promo.endsAt < now) {
      throw invalid(`Promo code "${promo.code}" has expired.`);
    }
    if (promo.usageLimit !== null && promo.usedCount >= promo.usageLimit) {
      throw invalid(`Promo code "${promo.code}" has reached its usage limit.`);
    }
    if (subtotalCents < promo.minSubtotalCents) {
      throw invalid(
        `Promo code "${promo.code}" needs a subtotal of at least ${formatCents(promo.minSubtotalCents)} (yours is ${formatCents(subtotalCents)}).`,
      );
    }
    return promo;
  }

  /**
   * Gift-card lookup by redemption secret ONLY (HMAC hash of the
   * normalized secret). The public sequential EO-GIFT-#### reference is
   * never spendable: scheduled cards sit ACTIVE with codeHash=null
   * until delivery, and guessing their reference must not spend them.
   */
  async resolveGiftCard(
    client: PrismaService | Prisma.TransactionClient,
    code: string | undefined,
  ) {
    if (!code) return null;
    const secret = normalizeGiftCardSecret(code);
    const hmacKey = resolveGiftCardHmacKey(this.config);
    const card = await client.giftCard.findUnique({
      where: { codeHash: hashGiftCardSecret(secret, hmacKey) },
    });
    if (!card || !card.codeHash) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'That gift-card code was not recognised. Check the code and try again.',
        HttpStatus.BAD_REQUEST,
        { field: 'giftCardCode' },
      );
    }
    if (card.scheduledAt && card.scheduledAt > new Date()) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'That gift card has not been delivered yet and cannot be spent.',
        HttpStatus.BAD_REQUEST,
        { field: 'giftCardCode' },
      );
    }
    if (
      (card.status !== 'ACTIVE' && card.status !== 'PARTIALLY_REDEEMED') ||
      card.balanceCents <= 0
    ) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'That gift card has no balance available.',
        HttpStatus.BAD_REQUEST,
        { field: 'giftCardCode' },
      );
    }
    if (card.expiresAt && card.expiresAt <= new Date()) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'That gift card has expired.',
        HttpStatus.BAD_REQUEST,
        { field: 'giftCardCode' },
      );
    }
    return card;
  }

  /**
   * Loyalty redemption requires the authenticated account owner.
   * Phone + a claimed userId is not proof of ownership, and a quote
   * must never reveal another member's balance.
   */
  async loyaltyPreview(
    client: PrismaService | Prisma.TransactionClient,
    dto: QuoteOrderDto,
    authUserId: string | null,
  ) {
    if (!dto.pointsToRedeem) return null;
    if (!authUserId || (dto.userId && dto.userId !== authUserId)) {
      throw new AppError(
        ErrorCodes.UNAUTHORIZED,
        'Sign in to redeem loyalty points; points can only be spent by the account owner.',
        HttpStatus.UNAUTHORIZED,
        { field: 'pointsToRedeem' },
      );
    }
    const account = await client.loyaltyAccount.findUnique({
      where: { userId: authUserId },
    });
    if (!account) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'No loyalty account exists for this user, so points cannot be redeemed.',
        HttpStatus.BAD_REQUEST,
        { field: 'pointsToRedeem' },
      );
    }
    return { account, pointsRequested: dto.pointsToRedeem };
  }

  async buildQuote(
    client: PrismaService | Prisma.TransactionClient,
    dto: QuoteOrderDto,
    authUserId: string | null = null,
  ): Promise<{
    ctx: OrderContext;
    lines: PricedLine[];
    breakdown: PricingBreakdown;
    promo: Awaited<ReturnType<OrdersPricingPresenter['resolvePromo']>>;
    giftCard: Awaited<ReturnType<OrdersPricingPresenter['resolveGiftCard']>>;
    loyalty: Awaited<ReturnType<OrdersPricingPresenter['loyaltyPreview']>>;
    promoNotApplied: string | null;
  }> {
    const ctx = await this.loadContext(client, dto.locationSlug);
    this.assertOrderingOpen(ctx, dto.type);
    const scheduledFor = dto.scheduledFor ? new Date(dto.scheduledFor) : null;
    const lines = await this.priceLines(
      client, ctx, dto.type, dto.items,
      scheduledFor && !Number.isNaN(scheduledFor.getTime()) ? scheduledFor : new Date(),
    );
    const subtotal = lines.reduce((sum, l) => sum + l.lineTotalCents, 0);
    const [resolvedPromo, giftCard, loyalty] = await Promise.all([
      this.resolvePromo(client, dto.promoCode, subtotal),
      this.resolveGiftCard(client, dto.giftCardCode),
      this.loyaltyPreview(client, dto, authUserId),
    ]);
    // FREE_DELIVERY on pickup grants nothing and is not consumed.
    const candidatePromo =
      resolvedPromo?.type === 'FREE_DELIVERY' && dto.type !== 'DELIVERY'
        ? null
        : resolvedPromo;
    const breakdown = priceOrder({
      subtotalCents: subtotal,
      promo: candidatePromo
        ? {
            type: candidatePromo.type,
            percentOff: candidatePromo.percentOff,
            amountOffCents: candidatePromo.amountOffCents,
            maxDiscountCents: candidatePromo.maxDiscountCents,
          }
        : null,
      orderType: dto.type,
      deliveryFeeCents: ctx.deliveryFeeCents,
      freeDeliveryThresholdCents: ctx.freeDeliveryThresholdCents,
      taxRateMilliPercent: ctx.taxRateMilliPercent,
      tipCents: dto.tipCents ?? 0,
      giftCardBalanceCents: giftCard?.balanceCents ?? 0,
      loyalty: loyalty
        ? {
            pointsBalance: loyalty.account.pointsBalance,
            pointsRequested: loyalty.pointsRequested,
            redeemPoints: ctx.loyalty.redeemPoints,
            redeemValueCents: ctx.loyalty.redeemValueCents,
          }
        : null,
    });
    if (
      dto.type === 'DELIVERY' &&
      breakdown.subtotalCents - breakdown.discountCents < ctx.deliveryMinimumCents
    ) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        `Delivery needs a minimum order of ${formatCents(ctx.deliveryMinimumCents)} after discounts (yours is ${formatCents((breakdown.subtotalCents - breakdown.discountCents))}). Add a dish or choose pickup.`,
        HttpStatus.BAD_REQUEST,
        { field: 'items', deliveryMinimumCents: ctx.deliveryMinimumCents },
      );
    }
    // Round-10: any zero-benefit promo (0%/$0/rounds to 0/free
    // delivery already earned) is dropped here so checkout never
    // consumes its usage allowance.
    const promo = breakdown.promoApplied ? candidatePromo : null;
    return {
      ctx, lines, breakdown, promo, giftCard, loyalty,
      promoNotApplied:
        resolvedPromo && !promo
          ? resolvedPromo.type === 'FREE_DELIVERY' && dto.type !== 'DELIVERY'
            ? 'Free-delivery promo codes only apply to delivery orders; it was not used.'
            : 'That promo code gives no discount on this order; it was not used.'
          : null,
    };
  }

  // ------------------------------------------------------------ serialize

  serialize(
    o: Order & {
      items?: Array<{
        id: string; menuItemId: string | null; nameSnapshot: string;
        unitPriceCents: number; quantity: number; lineTotalCents: number;
        note: string | null;
        itemModifiers?: Array<{
          modifierOptionId: string | null; groupNameSnapshot: string;
          optionNameSnapshot: string; priceDeltaCents: number;
        }>;
      }>;
    },
    admin = false,
  ) {
    return {
      id: o.id,
      code: o.code,
      type: o.type,
      status: o.status,
      paymentStatus: o.paymentStatus,
      refundStatus: o.refundStatus,
      guestName: o.guestName,
      // Guest-facing payloads mask PII; admin sees the real values.
      guestPhone: admin ? o.guestPhone : maskPhone(o.guestPhone),
      guestEmail: admin ? o.guestEmail : maskEmail(o.guestEmail),
      items: (o.items ?? []).map((i) => ({
        id: i.id,
        menuItemId: i.menuItemId,
        name: i.nameSnapshot,
        quantity: i.quantity,
        unitPriceCents: i.unitPriceCents,
        lineTotalCents: i.lineTotalCents,
        note: i.note,
        modifiers: (i.itemModifiers ?? []).map((m) => ({
          modifierOptionId: m.modifierOptionId,
          group: m.groupNameSnapshot,
          option: m.optionNameSnapshot,
          priceDeltaCents: m.priceDeltaCents,
        })),
      })),
      subtotalCents: o.subtotalCents,
      discountCents: o.discountCents,
      taxRateMilliPercent: o.taxRateMilliPercent,
      taxCents: o.taxCents,
      deliveryFeeCents: o.deliveryFeeCents,
      tipCents: o.tipCents,
      giftCardAppliedCents: o.giftCardAppliedCents,
      pointsRedeemed: o.pointsRedeemed,
      pointsValueCents: o.pointsValueCents,
      totalCents: o.totalCents,
      loyaltyPointsEarned: o.loyaltyPointsEarned,
      scheduledFor: o.scheduledFor?.toISOString() ?? null,
      promisedAt: o.promisedAt?.toISOString() ?? null,
      prepMinutes: o.prepMinutes,
      pickupCode: admin || pickupCodeVisible(o.status) ? o.pickupCode : null,
      driverName: o.driverName,
      deliveryAddress: o.deliveryAddress,
      allergyNote: o.allergyNote,
      customerNote: o.customerNote,
      cancelReason: o.cancelReason,
      placedAt: o.placedAt.toISOString(),
      acceptedAt: o.acceptedAt?.toISOString() ?? null,
      readyAt: o.readyAt?.toISOString() ?? null,
      completedAt: o.completedAt?.toISOString() ?? null,
      cancelledAt: o.cancelledAt?.toISOString() ?? null,
      version: o.version,
    };
  }
}
