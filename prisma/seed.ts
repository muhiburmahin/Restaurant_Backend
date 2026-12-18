/**
 * Ember & Oak seed — canonical sample dataset from the design handover.
 * Idempotent and NON-destructive on re-run: admin-editable rows use
 * update:{} so settings/prices/status/points/suspensions survive.
 * Sample rows are labelled as sample where guest-visible; press/legal
 * stay placeholders.
 *
 * Passwords (audit finding 1): no hardcoded passwords anywhere. Each
 * account takes its password from its SEED_*_PASSWORD env var; outside
 * production a missing one is generated randomly and printed ONCE when
 * the account is first created. Production seeding is refused unless
 * SEED_ALLOW_PRODUCTION=true AND every account password is set in env
 * (min 12 chars); a set-but-weak (<12) env password is refused in any
 * environment. Re-seed also repairs half-provisioned seed accounts
 * (missing role grant / staff profile / customer profile) left by a
 * crashed earlier run, without resetting passwords or suspensions.
 *
 * Run: npm run db:seed   (needs DATABASE_URL)
 */
import { randomBytes } from 'crypto';
import { PrismaClient, type RoleName } from '@prisma/client';
import {
  PERMISSIONS,
  ROLE_DESCRIPTIONS,
  ROLE_NAMES,
  ROLE_PERMISSIONS,
} from '../src/modules/auth/permissions';
import { hashPassword } from '../src/modules/auth/password.util';
import {
  DEFAULT_RESTAURANT_NAME, brandSlug, codePrefix, restaurantCurrency,
  restaurantDomain, restaurantLocale, restaurantName, restaurantTimezone,
} from '../src/config/brand';
import { formatCents } from '../src/common/utils/money.util';
import {
  DEFAULT_PRESET_KEY, DEFAULT_THEME,
} from '../src/modules/theme/theme.presets';
import {
  SEED_CAREERS, SEED_DISHES, SEED_EVENTS, SEED_FAQS, SEED_GALLERY,
  SEED_MENU_SECTIONS, SEED_REVIEW_DISH_TAGS, SEED_REVIEW_OCCASIONS,
  SEED_SUPPLIERS, SEED_TEAM, SEED_TIMELINE,
} from './seed-demo-content';

/**
 * Seed identity (round 7): parameterized via the same RESTAURANT_*
 * env vars the API uses, plus SEED_* overrides. Defaults reproduce
 * the Ember & Oak demo exactly. Set these BEFORE the first seed on a
 * new client database: re-seeding never rewrites existing rows
 * (update:{}), so changing them later does not rebrand a live DB —
 * use Admin settings for that. See docs/TEMPLATE-REUSE-GUIDE.md.
 */
export interface SeedIdentity {
  name: string; timezone: string; currency: string; locale: string;
  domain: string; contactEmail: string; ownerEmail: string;
  ownerName: string; demoEmail: string; locationSlug: string;
  city: string; country: string; isDefaultBrand: boolean;
  employeeCodePrefix: string;
}
/** Sample-location country for common timezones (admin replaces it). */
const TZ_COUNTRY: Record<string, string> = {
  'America/New_York': 'US', 'America/Chicago': 'US', 'America/Denver': 'US',
  'America/Los_Angeles': 'US', 'America/Phoenix': 'US',
  'Europe/London': 'GB', 'Europe/Dublin': 'IE', 'Europe/Paris': 'FR',
  'Europe/Berlin': 'DE', 'Europe/Madrid': 'ES', 'Europe/Rome': 'IT',
  'Europe/Amsterdam': 'NL', 'Europe/Brussels': 'BE', 'Europe/Zurich': 'CH',
  'Europe/Vienna': 'AT', 'Europe/Stockholm': 'SE', 'Europe/Oslo': 'NO',
  'Europe/Copenhagen': 'DK', 'Europe/Helsinki': 'FI', 'Europe/Warsaw': 'PL',
  'Europe/Prague': 'CZ', 'Europe/Lisbon': 'PT', 'Europe/Athens': 'GR',
  'America/Toronto': 'CA', 'America/Vancouver': 'CA',
  'Australia/Sydney': 'AU', 'Australia/Melbourne': 'AU',
  'Australia/Brisbane': 'AU', 'Australia/Perth': 'AU',
  'Pacific/Auckland': 'NZ', 'Asia/Dhaka': 'BD', 'Asia/Kolkata': 'IN',
  'Asia/Karachi': 'PK', 'Asia/Dubai': 'AE', 'Asia/Singapore': 'SG',
  'Asia/Tokyo': 'JP', 'Asia/Shanghai': 'CN', 'Asia/Hong_Kong': 'HK',
  'Asia/Seoul': 'KR', 'Asia/Bangkok': 'TH', 'Asia/Jakarta': 'ID',
  'Asia/Kuala_Lumpur': 'MY', 'Asia/Manila': 'PH', 'Asia/Colombo': 'LK',
  'Asia/Kathmandu': 'NP', 'Africa/Cairo': 'EG', 'Africa/Lagos': 'NG',
  'Africa/Johannesburg': 'ZA', 'America/Mexico_City': 'MX',
  'America/Sao_Paulo': 'BR', 'America/Santiago': 'CL',
  'America/Bogota': 'CO', 'America/Lima': 'PE',
};
export function resolveSeedIdentity(env: NodeJS.ProcessEnv = process.env): SeedIdentity {
  const name = restaurantName(env);
  const domain = restaurantDomain(env);
  const timezone = restaurantTimezone(env);
  const isDefaultBrand = name === DEFAULT_RESTAURANT_NAME;
  // City follows the timezone's city segment (Europe/London -> London)
  // instead of always seeding "New York" (round-15 rehearsal: a London
  // GBP restaurant was seeded as "Blue Fork Bistro \u2014 New York").
  const tzCity = timezone.split('/').pop()?.replace(/_/g, ' ') || 'New York';
  return {
    name,
    timezone,
    currency: restaurantCurrency(env),
    locale: restaurantLocale(env),
    domain,
    contactEmail: (env.SEED_CONTACT_EMAIL || `hello@${domain}`).toLowerCase(),
    ownerEmail: (env.SEED_OWNER_EMAIL || `owner@${domain}`).toLowerCase(),
    ownerName: env.SEED_OWNER_NAME || `${name} Owner`,
    demoEmail: (env.SEED_DEMO_CUSTOMER_EMAIL || `demo@${domain}`).toLowerCase(),
    // Historical slug preserved for the default brand (idempotent
    // re-seed on existing databases); new brands derive from name.
    locationSlug: env.SEED_LOCATION_SLUG
      || (isDefaultBrand ? 'ember-and-oak-nyc' : brandSlug(name)),
    city: env.SEED_CITY || tzCity,
    // SEED_COUNTRY (ISO 3166-1 alpha-2) wins; otherwise derive from the
    // timezone where known. Unknown zones fall back to US (sample row,
    // admin replaces it) rather than guessing from the zone name.
    country: /^[A-Za-z]{2}$/.test(env.SEED_COUNTRY ?? '')
      ? (env.SEED_COUNTRY as string).toUpperCase()
      : (TZ_COUNTRY[timezone] ?? 'US'),
    isDefaultBrand,
    employeeCodePrefix: codePrefix(env),
  };
}

/**
 * Round-15 rebrand rehearsal: the sample catalogue is written in the
 * demo brand's voice (Ember Steak, Oak Room, EMBER10, $25 deposit).
 * Seeding it verbatim into a rebranded database leaked "Ember/Oak/$"
 * through the public menu/restaurant/gift-card/enquiry payloads.
 * For a non-default brand, sample strings are neutralised (curated
 * renames first, generic Ember/Oak sweep last) and $ amounts take the
 * configured currency symbol. The default brand seeds byte-identical
 * sample data, so existing databases converge on re-seed.
 */
const SAMPLE_RENAMES: Array<[RegExp, string]> = [
  [/\/images\/dish-ember-steak\.webp/g, '/images/gallery-plating.webp'],
  [/\/images\/private-oak-room\.webp/g, '/images/private-buyout.webp'],
  [/Ember Steak/g, 'Signature Steak'],
  [/ember-steak/g, 'signature-steak'],
  [/Ember Cauliflower/g, 'Charred Cauliflower'],
  [/Crispy Ember Potatoes/g, 'Crispy Hearth Potatoes'],
  [/ember-potatoes/g, 'hearth-potatoes'],
  [/Ember Spritz/g, 'House Spritz'],
  [/ember-spritz/g, 'house-spritz'],
  [/ember-charred/g, 'flame-charred'],
  [/ember-roasted/g, 'fire-roasted'],
  [/finished over oak embers/g, 'finished over the wood fire'],
  [/Oak-Grilled/g, 'Wood-Grilled'],
  [/lamb chops over oak/g, 'lamb chops over wood fire'],
  [/oak-roasted/g, 'wood-roasted'],
  [/Oak-Fired/g, 'Wood-Fired'],
  [/oak-fired/g, 'wood-fired'],
  [/Smoked Oak Old Fashioned/g, 'Smoked Old Fashioned'],
  [/oak smoke/g, 'wood smoke'],
  [/Ember Classic/g, 'House Classic'],
  [/ember-classic/g, 'house-classic'],
  [/Oak Minimal/g, 'Minimal'],
  [/oak-minimal/g, 'minimal'],
  [/Ember Set Menu/g, 'House Set Menu'],
  [/seed-setmenu-ember/g, 'seed-setmenu-house'],
  [/Oak Set Menu/g, 'Premium Set Menu'],
  [/seed-setmenu-oak/g, 'seed-setmenu-premium'],
  [/Oak Room/g, 'Garden Room'],
  [/oak-room/g, 'garden-room'],
  [/\bEmber\b/g, 'House'],
  [/\bember\b/g, 'house'],
  [/\bOak\b/g, 'Garden'],
  [/\boak\b/g, 'garden'],
];
export function neutralizeSample<T>(value: T, identity: SeedIdentity): T {
  if (identity.isDefaultBrand) return value;
  const symbol = formatCents(0, identity.currency, identity.locale)
    .replace(/[\d.,\s]/g, '') || identity.currency;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      let out = v;
      for (const [re, to] of SAMPLE_RENAMES) out = out.replace(re, to);
      return symbol === '$' ? out : out.replace(/\$/g, symbol);
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([k, val]) => [k, walk(val)]),
      );
    }
    return v;
  };
  return walk(value) as T;
}

const prisma = new PrismaClient();

export const SEED_PASSWORD_ENV = [
  'SEED_OWNER_PASSWORD',
  'SEED_DEMO_CUSTOMER_PASSWORD',
  'SEED_MANAGER_PASSWORD',
  'SEED_HOST_PASSWORD',
  'SEED_KITCHEN_PASSWORD',
  'SEED_STAFF_PASSWORD',
] as const;

/** Pure guard, unit-tested. Throws with an actionable message. */
export function assertSeedAllowed(env: NodeJS.ProcessEnv): void {
  // A weak env-supplied password is a known credential on a privileged
  // seeded account in ANY environment (staging included); generated
  // passwords are strong by construction. Enforce the documented
  // 12-char minimum whenever a SEED_*_PASSWORD is set at all.
  const weak = SEED_PASSWORD_ENV.filter(
    (key) => env[key] && (env[key] as string).length < 12,
  );
  if (weak.length > 0) {
    throw new Error(
      `Refusing to seed: ${weak.join(', ')} set but shorter than 12 chars. ` +
      'Set a strong password (min 12 chars) or unset it to generate one.',
    );
  }
  const nodeEnv = (env.NODE_ENV ?? '').trim().toLowerCase();
  if (nodeEnv !== 'production' && nodeEnv !== 'prod') return;
  if (env.SEED_ALLOW_PRODUCTION !== 'true') {
    throw new Error(
      'Refusing to seed in production. Set SEED_ALLOW_PRODUCTION=true only for a deliberate first-boot seed.',
    );
  }
  const missing = SEED_PASSWORD_ENV.filter(
    (key) => !env[key] || (env[key] as string).length < 12,
  );
  if (missing.length > 0) {
    throw new Error(
      `Refusing production seed: set strong passwords (min 12 chars) for every seeded account: ${missing.join(', ')}.`,
    );
  }
}

function seedPassword(envKey: string): { password: string; generated: boolean } {
  const fromEnv = process.env[envKey];
  if (fromEnv) return { password: fromEnv, generated: false };
  // Non-production only (production is guarded above): random, printed once.
  return { password: randomBytes(18).toString('base64url'), generated: true };
}

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'P2002';
}

async function seedRolesAndPermissions(): Promise<Map<RoleName, string>> {
  // Batched (round 19D): one createMany + repair only mismatched rows,
  // instead of one upsert round-trip per permission on a slow DB.
  await prisma.permission.createMany({
    skipDuplicates: true,
    data: PERMISSIONS.map((key) => {
      const [resource, action] = key.split('.');
      return { key, resource: resource ?? key, action: action ?? '' };
    }),
  });
  // Prune catalogue rows removed from code (round 36C: dead
  // 'orders.refund'). RolePermission.permissionId cascades on
  // delete, so existing DBs lose the stale row AND its grants on
  // re-seed; the per-role diff sync below then has nothing to do
  // for it. The catalogue in code is the only permission source —
  // there is no API to create permissions — so pruning is safe.
  const stalePermissions = await prisma.permission.deleteMany({
    where: { key: { notIn: [...PERMISSIONS] } },
  });
  if (stalePermissions.count > 0) {
    console.log(
      `Removed ${stalePermissions.count} stale permission(s) no longer in the catalogue (grants cascaded).`,
    );
  }
  let permissionRows = await prisma.permission.findMany();
  for (const row of permissionRows) {
    const [resource, action] = row.key.split('.');
    if (row.resource !== (resource ?? row.key) || row.action !== (action ?? '')) {
      await prisma.permission.update({
        where: { id: row.id },
        data: { resource: resource ?? row.key, action: action ?? '' },
      });
    }
  }
  permissionRows = await prisma.permission.findMany();
  const permissionIdByKey = new Map(permissionRows.map((p) => [p.key, p.id]));

  const roleIdByName = new Map<RoleName, string>();
  for (const name of ROLE_NAMES) {
    const role = await prisma.role.upsert({
      where: { name },
      update: {}, // preserve admin-edited display name/description
      create: {
        name,
        displayName: name.charAt(0) + name.slice(1).toLowerCase(),
        description: ROLE_DESCRIPTIONS[name],
        isSystem: true,
      },
    });
    roleIdByName.set(name, role.id);
    // Diff sync: add missing, remove grants no longer in the catalogue
    // mapping (a removed permission must not linger after re-seed).
    const desiredIds = new Set(
      ROLE_PERMISSIONS[name]
        .map((key) => permissionIdByKey.get(key))
        .filter((id): id is string => Boolean(id)),
    );
    const existingGrants = await prisma.rolePermission.findMany({
      where: { roleId: role.id },
      select: { id: true, permissionId: true },
    });
    const stale = existingGrants.filter((g) => !desiredIds.has(g.permissionId));
    if (stale.length > 0) {
      await prisma.rolePermission.deleteMany({
        where: { id: { in: stale.map((g) => g.id) } },
      });
      console.log(`Role ${name}: removed ${stale.length} stale permission grant(s).`);
    }
    await prisma.rolePermission.createMany({
      skipDuplicates: true,
      data: [...desiredIds].map((permissionId) => ({
        roleId: role.id, permissionId,
      })),
    });
  }
  return roleIdByName;
}

async function upsertUser(params: {
  email: string;
  passwordEnvKey: string;
  firstName: string;
  lastName?: string;
  phone?: string;
  role: RoleName;
  roleIdByName: Map<RoleName, string>;
  staff?: { employeeCode: string; jobTitle: string; department: 'KITCHEN' | 'FRONT_OF_HOUSE' | 'BAR' | 'MANAGEMENT'; locationId?: string };
}): Promise<{ id: string; roleMatches: boolean }> {
  const email = params.email.toLowerCase();

  // Round 19D partial-failure repair: a seed that died after creating
  // the user but before the role grant / staff profile used to leave
  // the account permanently half-provisioned, because re-seed returned
  // early on the existing row. Ensuring the satellite rows on every
  // run makes re-seed converge. Trade-off (same as the RBAC catalogue
  // diff-sync above): deliberately DELETING a seed account's role
  // grant or staff profile is undone by re-seeding; deactivating the
  // staff profile or suspending the user is preserved (update:{}).
  const ensureSatellites = async (userId: string): Promise<void> => {
    await prisma.customerProfile.upsert({
      where: { userId },
      update: {}, // preserve admin/customer edits
      create: { userId, consentSms: false, consentEmail: false },
    });
    const roleId = params.roleIdByName.get(params.role);
    if (roleId) {
      await prisma.userRole.upsert({
        where: { userId_roleId: { userId, roleId } },
        update: {},
        create: { userId, roleId },
      });
    }
    if (params.staff) {
      // employeeCode is unique: if another account already holds the
      // seed code (e.g. a manually created staff member), warn and
      // skip instead of failing the whole seed on P2002.
      const codeHolder = await prisma.staffProfile.findUnique({
        where: { employeeCode: params.staff.employeeCode },
        select: { userId: true },
      });
      if (codeHolder && codeHolder.userId !== userId) {
        console.warn(
          `Seed: employeeCode ${params.staff.employeeCode} already belongs to another account; ` +
          `skipping staff profile for ${email}. Fix the code in Admin > Staff, then re-seed.`,
        );
        return;
      }
      try {
        await prisma.staffProfile.upsert({
          where: { userId },
          update: {}, // preserve admin edits / deactivation
          create: {
            userId,
            employeeCode: params.staff.employeeCode,
            jobTitle: params.staff.jobTitle,
            department: params.staff.department,
            locationId: params.staff.locationId ?? null,
            hiredAt: new Date('2026-01-05T00:00:00Z'),
          },
        });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        console.warn(
          `Seed: staff profile for ${email} hit a unique conflict; skipping. ` +
          'Fix the conflicting row in Admin > Staff, then re-seed.',
        );
      }
    }
  };

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    // Never reset password/role/status/suspension on re-seed, and never
    // elevate an existing account into a seeded privileged role: if the
    // email already belongs to a different role, leave it untouched.
    if (existing.role !== params.role) {
      console.warn(
        `Seed: ${email} already exists with role ${existing.role}; NOT elevating to ${params.role}.`,
      );
      return { id: existing.id, roleMatches: false };
    }
    await ensureSatellites(existing.id);
    return { id: existing.id, roleMatches: true };
  }
  const { password, generated } = seedPassword(params.passwordEnvKey);
  let user: { id: string };
  try {
    user = await prisma.user.create({
      data: {
        email,
        phone: params.phone ?? null,
        passwordHash: await hashPassword(password),
        firstName: params.firstName,
        lastName: params.lastName ?? null,
        role: params.role,
        emailVerifiedAt: new Date(),
        passwordChangedAt: new Date(),
        profile: { create: { consentSms: false, consentEmail: false } },
      },
    });
  } catch (err) {
    // Concurrent seed race: another process created the account first.
    // Its password (env or printed by that process) stands; ours was
    // never stored or printed. A phone collision has no row to adopt.
    if (!isUniqueViolation(err)) throw err;
    const winner = await prisma.user.findUnique({ where: { email } });
    if (!winner) throw err;
    if (winner.role !== params.role) {
      console.warn(
        `Seed: ${email} already exists with role ${winner.role}; NOT elevating to ${params.role}.`,
      );
      return { id: winner.id, roleMatches: false };
    }
    await ensureSatellites(winner.id);
    return { id: winner.id, roleMatches: true };
  }
  if (generated) {
    // Printed immediately after creation, before any other await that
    // could fail: if a later step crashes, the password is already in
    // the operator's log and re-seed will not reprint or reset it.
    console.log(
      `Seed: created ${email} (${params.role}) with generated password: ${password}  <-- save it now, shown once. Set ${params.passwordEnvKey} to control it.`,
    );
  }
  await ensureSatellites(user.id);
  return { id: user.id, roleMatches: true };
}

async function main(): Promise<void> {
  assertSeedAllowed(process.env);
  const identity = resolveSeedIdentity();
  console.log(`Seeding ${identity.name} (single restaurant, sample dataset)...`);
  const roleIdByName = await seedRolesAndPermissions();

  // ---------------------------------------------------------- profile/location
  // Singleton by convention (no unique constraint in schema): match the
  // app's read order (oldest first) and use a fixed id on fresh seeds
  // so a concurrent seed race collides instead of duplicating.
  const existingProfile = await prisma.restaurantProfile.findFirst({
    orderBy: { createdAt: 'asc' },
  });
  if (!existingProfile) {
    try {
      await prisma.restaurantProfile.create({
        data: {
          id: 'seed-restaurant-profile',
          name: identity.name,
          tagline: 'Wood-fired cooking in the heart of the city.',
          description:
            'Sample profile copy — replace with the owner-supplied story before launch.',
          cuisine: 'Modern American, wood-fired',
          priceRange: neutralizeSample('$$$', identity),
          logoUrl: '/images/logo.svg',
          heroImageUrl: '/images/hero-main.webp',
          email: identity.contactEmail,
          phone: identity.isDefaultBrand ? '+1 (212) 555-0123' : 'Sample phone — replace before launch',
          currency: identity.currency,
          locale: identity.locale,
          timezone: identity.timezone,
          socialLinks: { instagram: '', facebook: '' },
          seo: { title: `${identity.name} — Wood-Fired Restaurant`, description: '' },
        },
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err; // concurrent seed won
    }
  }

  const location = await prisma.location.upsert({
    where: { slug: identity.locationSlug },
    update: {}, // preserve admin edits on re-seed
    create: {
      slug: identity.locationSlug,
      name: `${identity.name} — ${identity.city}`,
      // Round 19D: the NYC street address/phone/transit are demo-brand
      // sample data; a rebranded seed gets clearly-labelled generic
      // placeholders instead of claiming a Grove Street address.
      addressLine1: identity.isDefaultBrand
        ? '128 Grove Street' : 'Sample address — replace before launch',
      city: identity.city,
      // NY sample fields only for the demo city in the US; a rebranded
      // seed must not claim a London restaurant is in NY 10014 (round 15).
      state: identity.city === 'New York' && identity.country === 'US' ? 'NY' : null,
      postalCode: identity.city === 'New York' && identity.country === 'US' ? '10014' : null,
      country: identity.country,
      phone: identity.isDefaultBrand
        ? '+1 (212) 555-0123' : 'Sample phone — replace before launch',
      email: identity.contactEmail,
      timezone: identity.timezone,
      isFlagship: true,
      walkInWaitMinutes: 25,
      parkingInfo: identity.isDefaultBrand
        ? 'Sample: street parking + garage on Grove St.'
        : 'Sample: replace with real parking information.',
      transitInfo: identity.isDefaultBrand
        ? 'Sample: A/C/E to 14th St.'
        : 'Sample: replace with real transit information.',
      accessibilityInfo: 'Sample: step-free entrance, accessible restroom.',
    },
  });

  await prisma.locationSettings.upsert({
    where: { locationId: location.id },
    update: {},
    create: {
      locationId: location.id,
      // Round 15: without this the schema default USD leaked into
      // public/restaurant ordering.currency on a GBP seed.
      currency: identity.currency,
      deliveryFeeCents: 495,
      deliveryMinimumCents: 2500,
      deliveryRadiusMiles: 4,
      deliveryEtaMinutes: 45,
      freeDeliveryThresholdCents: 7500,
      prepMinutesDefault: 25,
      tipOptionsPercent: [15, 18, 20],
      commissionRatePercent: 25,
      cardFeePercent: 2.9,
      cardFeeFixedCents: 30,
    },
  });

  // Hours: Monday closed (canonical). 0=Sun ... 6=Sat.
  const hours = [
    { dayOfWeek: 0, isClosed: false, venueOpen: '11:00', venueClose: '22:00', kitchenOpen: '11:00', kitchenClose: '21:30' },
    { dayOfWeek: 1, isClosed: true },
    { dayOfWeek: 2, isClosed: false, venueOpen: '17:00', venueClose: '23:00', kitchenOpen: '17:00', kitchenClose: '22:30' },
    { dayOfWeek: 3, isClosed: false, venueOpen: '17:00', venueClose: '23:00', kitchenOpen: '17:00', kitchenClose: '22:30' },
    { dayOfWeek: 4, isClosed: false, venueOpen: '17:00', venueClose: '23:00', kitchenOpen: '17:00', kitchenClose: '22:30' },
    { dayOfWeek: 5, isClosed: false, venueOpen: '17:00', venueClose: '00:00', kitchenOpen: '17:00', kitchenClose: '23:00' },
    { dayOfWeek: 6, isClosed: false, venueOpen: '11:00', venueClose: '00:00', kitchenOpen: '11:00', kitchenClose: '23:00' },
  ];
  // createMany+skipDuplicates == upsert update:{} on the unique key,
  // one round-trip instead of one per row (round 19D slow-DB pass).
  await prisma.openingHour.createMany({
    skipDuplicates: true,
    data: hours.map((h) => ({ locationId: location.id, ...h })),
  });

  // Service periods (Tue–Sun dinner; Sat/Sun lunch). Monday closed.
  await prisma.servicePeriod.createMany({
    skipDuplicates: true,
    data: [
      ...[2, 3, 4, 5, 6, 0].map((dayOfWeek) => ({
        id: `seed-service-dinner-${dayOfWeek}`, locationId: location.id,
        name: 'Dinner', dayOfWeek, startTime: '17:00', endTime: '23:00',
        lastSeatingTime: '22:30', slotIntervalMinutes: 15,
        defaultDurationMinutes: 105, sortOrder: 2,
      })),
      ...[6, 0].map((dayOfWeek) => ({
        id: `seed-service-lunch-${dayOfWeek}`, locationId: location.id,
        name: 'Lunch', dayOfWeek, startTime: '11:00', endTime: '15:00',
        lastSeatingTime: '14:30', slotIntervalMinutes: 15,
        defaultDurationMinutes: 90, sortOrder: 1,
      })),
    ],
  });

  // Policies / tax / fees (canonical values).
  await prisma.reservationPolicy.upsert({
    where: { id: 'seed-reservation-policy' },
    update: {},
    create: {
      id: 'seed-reservation-policy', locationId: location.id,
      bookingWindowDays: 30, maxOnlinePartySize: 8,
      depositPerGuestCents: 2500, depositPartyThreshold: 6,
      depositAreaSlugs: ['chefs-counter'], graceMinutes: 15,
      dressCode: 'Smart casual', childrenPolicy: 'Children welcome; high chairs available.',
    },
  });
  await prisma.cancellationPolicy.upsert({
    where: { id: 'seed-cancellation-policy' },
    update: {},
    create: {
      id: 'seed-cancellation-policy', locationId: location.id,
      freeCancelHours: 24, noShowForfeitsDeposit: true,
      policyText: 'Free cancellation up to 24 hours before your reservation. No-shows forfeit the deposit.',
    },
  });
  const taxId = identity.isDefaultBrand ? 'seed-tax-nyc' : 'seed-tax-sample';
  await prisma.taxConfiguration.upsert({
    where: { id: taxId },
    update: {}, // preserve admin edits on re-seed
    create: {
      id: taxId, locationId: location.id,
      name: identity.isDefaultBrand
        ? 'NYC sales tax (sample)' : 'Sales tax (sample)',
      rateMilliPercent: 8875,
      appliesTo: ['ORDER', 'EVENT_TICKET'],
    },
  });
  await prisma.feeConfiguration.upsert({
    where: { key: 'delivery' },
    update: {},
    create: {
      key: 'delivery', locationId: location.id, name: 'Delivery fee',
      type: 'FIXED', amountCents: 495, appliesTo: ['ORDER_DELIVERY'],
    },
  });

  // ------------------------------------------------------------------- users
  const owner = await upsertUser({
    email: identity.ownerEmail,
    passwordEnvKey: 'SEED_OWNER_PASSWORD',
    firstName: identity.ownerName.split(' ')[0] ?? 'Owner',
    lastName: 'Owner',
    role: 'OWNER',
    roleIdByName,
    staff: { employeeCode: `${identity.employeeCodePrefix}-001`, jobTitle: 'Owner', department: 'MANAGEMENT', locationId: location.id },
  });
  void owner;
  const demo = await upsertUser({
    email: identity.demoEmail,
    passwordEnvKey: 'SEED_DEMO_CUSTOMER_PASSWORD',
    firstName: 'Demo',
    lastName: 'Guest',
    phone: '+12125550199',
    role: 'CUSTOMER',
    roleIdByName,
  });
  await upsertUser({
    email: `manager@${identity.domain}`, passwordEnvKey: 'SEED_MANAGER_PASSWORD',
    firstName: 'Maya', lastName: 'Manager', role: 'MANAGER', roleIdByName,
    staff: { employeeCode: `${identity.employeeCodePrefix}-002`, jobTitle: 'General Manager', department: 'MANAGEMENT', locationId: location.id },
  });
  await upsertUser({
    email: `host@${identity.domain}`, passwordEnvKey: 'SEED_HOST_PASSWORD',
    firstName: 'Hana', lastName: 'Host', role: 'HOST', roleIdByName,
    staff: { employeeCode: `${identity.employeeCodePrefix}-003`, jobTitle: 'Host', department: 'FRONT_OF_HOUSE', locationId: location.id },
  });
  await upsertUser({
    email: `kitchen@${identity.domain}`, passwordEnvKey: 'SEED_KITCHEN_PASSWORD',
    firstName: 'Kai', lastName: 'Kitchen', role: 'KITCHEN', roleIdByName,
    staff: { employeeCode: `${identity.employeeCodePrefix}-004`, jobTitle: 'Sous Chef', department: 'KITCHEN', locationId: location.id },
  });
  await upsertUser({
    email: `staff@${identity.domain}`, passwordEnvKey: 'SEED_STAFF_PASSWORD',
    firstName: 'Sam', lastName: 'Staff', role: 'STAFF', roleIdByName,
    staff: { employeeCode: `${identity.employeeCodePrefix}-005`, jobTitle: 'Server', department: 'FRONT_OF_HOUSE', locationId: location.id },
  });

  // Demo loyalty: 717 points, ledger reconciles both ways
  // (round-6): net 100+350+500-500+167+100 = 717 = pointsBalance,
  // positive sum 100+350+500+167+100 = 1217 = lifetimePoints.
  // Round 19D guards: (a) if the demo email already belonged to a
  // non-customer account, do not attach sample loyalty to it;
  // (b) if a loyalty account already existed WITHOUT the seed ledger
  // (a real account that happens to use the demo email), do not inject
  // sample transactions that would break balance/ledger reconciliation.
  if (!demo.roleMatches) {
    console.warn('Seed: skipping demo loyalty (demo email is not a CUSTOMER account).');
  } else {
    const existingLoyalty = await prisma.loyaltyAccount.findUnique({
      where: { userId: demo.id },
      select: { id: true },
    });
    const seedLedgerPresent = existingLoyalty
      ? await prisma.loyaltyTransaction.findUnique({
          where: { id: 'seed-loyalty-welcome' },
          select: { id: true },
        })
      : null;
    if (existingLoyalty && !seedLedgerPresent) {
      console.warn(
        'Seed: demo loyalty account already exists without the seed ledger; ' +
        'leaving its balance and history untouched.',
      );
    } else {
      const loyalty = await prisma.loyaltyAccount.upsert({
        where: { userId: demo.id },
        update: {}, // preserve admin edits on re-seed
        create: { userId: demo.id, pointsBalance: 717, lifetimePoints: 1217, tier: 'REGULAR' },
      });
      await prisma.loyaltyTransaction.createMany({
        skipDuplicates: true,
        data: [
          { id: 'seed-loyalty-welcome', accountId: loyalty.id, type: 'WELCOME', points: 100, balanceAfter: 100, reason: 'Welcome points' },
          { id: 'seed-loyalty-order', accountId: loyalty.id, type: 'EARN_ORDER', points: 350, balanceAfter: 450, reason: 'Sample order points' },
          { id: 'seed-loyalty-order-2', accountId: loyalty.id, type: 'EARN_ORDER', points: 500, balanceAfter: 950, reason: 'Sample order points' },
          { id: 'seed-loyalty-redeem', accountId: loyalty.id, type: 'REDEEM', points: -500, balanceAfter: 450, reason: neutralizeSample('Sample reward redemption (500 pts = $25)', identity) },
          { id: 'seed-loyalty-reservation', accountId: loyalty.id, type: 'EARN_RESERVATION', points: 167, balanceAfter: 617, reason: 'Sample reservation points' },
          { id: 'seed-loyalty-birthday', accountId: loyalty.id, type: 'BIRTHDAY', points: 100, balanceAfter: 717, reason: 'Birthday reward (sample)' },
        ],
      });
    }
  }

  // ------------------------------------------------------------ areas/tables
  const areaDefs = [
    { slug: 'dining-room', name: 'Dining Room', capacity: 64, requiresDeposit: false, sortOrder: 1 },
    { slug: 'bar', name: 'Bar', capacity: 18, requiresDeposit: false, sortOrder: 2 },
    { slug: 'patio', name: 'Patio', capacity: 32, requiresDeposit: false, sortOrder: 3 },
    { slug: 'chefs-counter', name: "Chef's Counter", capacity: 8, requiresDeposit: true, sortOrder: 4 },
  ];
  const areaIdBySlug = new Map<string, string>();
  for (const a of areaDefs) {
    const area = await prisma.diningArea.upsert({
      where: { locationId_slug: { locationId: location.id, slug: a.slug } },
      update: {}, // preserve admin edits on re-seed
      create: { locationId: location.id, ...a },
    });
    areaIdBySlug.set(a.slug, area.id);
  }
  const tableDefs: Array<{ area: string; label: string; seats: number }> = [
    ...[2, 2, 4, 4, 4, 6, 6, 8].map((seats, i) => ({ area: 'dining-room', label: `T${i + 1}`, seats })),
    ...[2, 2, 2, 4].map((seats, i) => ({ area: 'bar', label: `B${i + 1}`, seats })),
    ...[2, 4, 4, 4, 6, 6].map((seats, i) => ({ area: 'patio', label: `P${i + 1}`, seats })),
    { area: 'chefs-counter', label: 'C1', seats: 8 },
  ];
  const tableIdByLabel = new Map<string, string>();
  for (const t of tableDefs) {
    const areaId = areaIdBySlug.get(t.area) as string;
    const table = await prisma.restaurantTable.upsert({
      where: { areaId_label: { areaId, label: t.label } },
      update: {}, // preserve admin edits on re-seed
      create: { areaId, label: t.label, seats: t.seats, minSeats: 1, maxSeats: t.seats },
    });
    tableIdByLabel.set(t.label, table.id);
  }
  const combination = await prisma.tableCombination.upsert({
    where: { id: 'seed-combo-t3-t4' },
    update: {},
    create: {
      id: 'seed-combo-t3-t4', locationId: location.id,
      areaId: areaIdBySlug.get('dining-room'), name: 'T3 + T4 (party of 8)',
      minParty: 7, maxParty: 8,
    },
  });
  for (const label of ['T3', 'T4']) {
    const tableId = tableIdByLabel.get(label) as string;
    await prisma.tableCombinationMember.upsert({
      where: { combinationId_tableId: { combinationId: combination.id, tableId } },
      update: {},
      create: { combinationId: combination.id, tableId },
    });
  }

  // -------------------------------------------------------------------- menu
  const dietaryDefs = [
    { code: 'VEGETARIAN' as const, name: 'Vegetarian' },
    { code: 'VEGAN' as const, name: 'Vegan' },
    { code: 'GLUTEN_FREE' as const, name: 'Gluten-Free' },
    { code: 'SPICY' as const, name: 'Spicy' },
  ];
  const dietaryIdByCode = new Map<string, string>();
  for (const [i, d] of dietaryDefs.entries()) {
    const row = await prisma.dietaryTag.upsert({
      where: { code: d.code },
      update: {}, // preserve admin edits on re-seed
      create: { ...d, sortOrder: i + 1 },
    });
    dietaryIdByCode.set(d.code, row.id);
  }
  const allergenDefs = [
    { code: 'NUTS' as const, name: 'Nuts' },
    { code: 'DAIRY' as const, name: 'Dairy' },
    { code: 'GLUTEN' as const, name: 'Gluten' },
    { code: 'SHELLFISH' as const, name: 'Shellfish' },
    { code: 'EGG' as const, name: 'Egg' },
    { code: 'SOY' as const, name: 'Soy' },
  ];
  const allergenIdByCode = new Map<string, string>();
  for (const [i, a] of allergenDefs.entries()) {
    const row = await prisma.allergen.upsert({
      where: { code: a.code },
      update: {}, // preserve admin edits on re-seed
      create: { ...a, sortOrder: i + 1 },
    });
    allergenIdByCode.set(a.code, row.id);
  }

  const menu = await prisma.menu.upsert({
    where: { slug: 'dinner' },
    update: {},
    create: {
      slug: 'dinner', name: 'Dinner Menu', kind: 'DINE_IN',
      locationId: location.id, description: 'Sample dinner menu.',
    },
  });
  const sectionIdBySlug = new Map<string, string>();
  for (const s of neutralizeSample(SEED_MENU_SECTIONS, identity)) {
    const section = await prisma.menuSection.upsert({
      where: { menuId_slug: { menuId: menu.id, slug: s.slug } },
      update: {}, // preserve admin edits on re-seed
      create: { menuId: menu.id, ...s },
    });
    sectionIdBySlug.set(s.slug, section.id);
  }
  // Dinner availability Tue–Sun 17:00–23:00 (Monday closed), batched.
  await prisma.menuAvailabilitySchedule.createMany({
    skipDuplicates: true,
    data: neutralizeSample(SEED_MENU_SECTIONS, identity).flatMap((s) =>
      [0, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
        id: `seed-schedule-${s.slug}-${dayOfWeek}`,
        menuSectionId: sectionIdBySlug.get(s.slug) as string,
        dayOfWeek, startTime: '17:00', endTime: '23:00',
      })),
    ),
  });
  const categoryDefs = [
    { slug: 'dinner', name: 'Dinner', section: 'mains', sortOrder: 1 },
    { slug: 'lunch', name: 'Lunch', section: 'mains', sortOrder: 2 },
    { slug: 'drinks', name: 'Drinks', section: 'drinks', sortOrder: 3 },
    { slug: 'desserts', name: 'Desserts', section: 'desserts', sortOrder: 4 },
    { slug: 'tasting', name: 'Tasting', section: 'mains', sortOrder: 5 },
    { slug: 'sides', name: 'Sides', section: 'sides', sortOrder: 6 },
  ];
  const categoryIdBySlug = new Map<string, string>();
  for (const c of categoryDefs) {
    const category = await prisma.menuCategory.upsert({
      where: { slug: c.slug },
      update: {}, // preserve admin edits on re-seed
      create: {
        slug: c.slug, name: c.name, sortOrder: c.sortOrder,
        menuSectionId: sectionIdBySlug.get(c.section),
      },
    });
    categoryIdBySlug.set(c.slug, category.id);
  }

  // Round-14: 32-dish catalogue (seed-demo-content.ts) with
  // modifiers/variants; upsert update:{} keeps admin edits and a
  // re-seed of an older DB only adds the dishes it lacks.
  for (const [i, d] of neutralizeSample(SEED_DISHES, identity).entries()) {
    const item = await prisma.menuItem.upsert({
      where: { slug: d.slug },
      update: {}, // preserve admin edits on re-seed
      create: {
        slug: d.slug, name: d.name, description: d.description,
        ingredients: d.ingredients,
        categoryId: categoryIdBySlug.get(d.category) as string,
        menuSectionId: sectionIdBySlug.get(d.section),
        priceCents: d.priceCents,
        // Sample food-cost estimate (~30%) so margin reports demo well.
        costPriceCents: Math.round(d.priceCents * 0.3),
        imageUrl: d.image,
        imageAlt: d.name, status: d.status ?? 'LIVE',
        dietaryTags: d.dietary, allergens: d.allergens,
        badges: d.badges ?? [], isSignature: d.signature ?? false,
        dineInOnly: d.dineInOnly ?? false,
        orderableFor: d.dineInOnly ? [] : ['PICKUP', 'DELIVERY'],
        prepMinutes: d.prepMinutes,
        spiceLevels: d.spice ? ['Mild', 'Medium', 'Hot'] : [],
        sortOrder: i + 1,
      },
    });
    if (d.dietary.length > 0) {
      await prisma.menuItemDietaryTag.createMany({
        skipDuplicates: true,
        data: d.dietary.map((code) => ({
          menuItemId: item.id,
          dietaryTagId: dietaryIdByCode.get(code) as string,
        })),
      });
    }
    if (d.allergens.length > 0) {
      await prisma.menuItemAllergen.createMany({
        skipDuplicates: true,
        data: d.allergens.map((code) => ({
          menuItemId: item.id,
          allergenId: allergenIdByCode.get(code) as string,
          severity: 'CONTAINS',
        })),
      });
    }
    for (const [g, groupDef] of (d.modifiers ?? []).entries()) {
      const groupId = groupDef.id ?? `seed-mod-${d.slug}-${groupDef.key}`;
      // Create-with-options only when absent: an existing group (e.g.
      // the legacy steak spice group, whose options have cuid ids)
      // must never gain a duplicate option set on re-seed.
      const existingGroup = await prisma.modifierGroup.findUnique({
        where: { id: groupId },
        select: { id: true },
      });
      if (!existingGroup) {
        try {
          await prisma.modifierGroup.create({
            data: {
              id: groupId, menuItemId: item.id,
              name: groupDef.name,
              isRequired: groupDef.isRequired ?? false,
              minSelect: groupDef.minSelect ?? 0,
              maxSelect: groupDef.maxSelect ?? 1,
              sortOrder: g + 1,
              options: {
                create: groupDef.options.map((o, oi) => ({
                  id: `seed-modopt-${d.slug}-${groupDef.key}-${oi + 1}`,
                  name: o.name,
                  priceDeltaCents: o.priceDeltaCents ?? 0,
                  sortOrder: oi + 1,
                })),
              },
            },
          });
        } catch (err) {
          if (!isUniqueViolation(err)) throw err; // concurrent seed won
        }
      }
      await prisma.menuItemModifierGroup.upsert({
        where: { menuItemId_modifierGroupId: { menuItemId: item.id, modifierGroupId: groupId } },
        update: {},
        create: { menuItemId: item.id, modifierGroupId: groupId, sortOrder: g + 1 },
      });
    }
    if (d.variants && d.variants.length > 0) {
      await prisma.menuItemVariant.createMany({
        skipDuplicates: true,
        data: d.variants.map((v, vi) => ({
          id: v.id ?? `seed-variant-${d.slug}-${v.key}`,
          menuItemId: item.id, name: v.name,
          priceDeltaCents: v.priceDeltaCents,
          isDefault: v.isDefault ?? false, sortOrder: vi + 1,
        })),
      });
    }
  }

  const promoCode = identity.isDefaultBrand
    ? 'EMBER10' : `${identity.employeeCodePrefix}10`;
  await prisma.promoCode.upsert({
    where: { code: promoCode },
    update: {}, // preserve admin edits on re-seed
    create: {
      code: promoCode, type: 'PERCENT', percentOff: 10,
      minSubtotalCents: 0, isActive: true,
    },
  });
  // One demo code per promo type so admin/checkout demos cover all paths.
  await prisma.promoCode.upsert({
    where: { code: 'WELCOME5' },
    update: {},
    create: {
      code: 'WELCOME5', type: 'FIXED_AMOUNT', amountOffCents: 500,
      minSubtotalCents: 3000, isActive: true,
    },
  });
  await prisma.promoCode.upsert({
    where: { code: 'FREEDEL' },
    update: {},
    create: {
      code: 'FREEDEL', type: 'FREE_DELIVERY',
      minSubtotalCents: 4000, isActive: true,
    },
  });

  // ------------------------------------------- private dining / catering
  const suites = neutralizeSample([
    { slug: 'hearth-suite', name: 'Hearth Suite', imageUrl: '/images/private-hearth-suite.webp', seatedCapacity: 14, standingCapacity: 20, minimumSpendCents: 150000, roomFeeCents: 25000, sortOrder: 1 },
    { slug: 'oak-room', name: 'Oak Room', imageUrl: '/images/private-oak-room.webp', seatedCapacity: 30, standingCapacity: 45, minimumSpendCents: 300000, roomFeeCents: 50000, sortOrder: 2 },
    { slug: 'full-buyout', name: 'Full Buyout', imageUrl: '/images/private-buyout.webp', seatedCapacity: 90, standingCapacity: 130, minimumSpendCents: 1000000, roomFeeCents: 150000, sortOrder: 3 },
  ], identity);
  for (const s of suites) {
    await prisma.suite.upsert({
      where: { slug: s.slug },
      update: {},
      create: {
        ...s, locationId: location.id, hoursLabel: 'Tue–Sun, 5pm–11pm',
        description: 'Sample suite — replace with owner copy.',
        features: ['Dedicated server', 'Custom menu printing'],
      },
    });
  }
  const setMenus = neutralizeSample([
    { id: 'seed-setmenu-ember', name: 'Ember Set Menu', pricePerPersonCents: 6500, winePairingCents: 3500, sortOrder: 1 },
    { id: 'seed-setmenu-oak', name: 'Oak Set Menu', pricePerPersonCents: 8500, winePairingCents: 4500, sortOrder: 2 },
    { id: 'seed-setmenu-chef', name: "Chef's Tasting", pricePerPersonCents: 12000, winePairingCents: 6500, sortOrder: 3 },
  ], identity);
  for (const m of setMenus) {
    await prisma.setMenu.upsert({
      where: { id: m.id },
      update: {},
      create: { ...m, description: 'Sample set menu.', coursesSummary: 'Starter · Main · Dessert' },
    });
  }
  const catering = neutralizeSample([
    { id: 'seed-catering-dropoff', name: 'Drop-Off Platters', serviceStyle: 'DROP_OFF', pricePerPersonCents: 2800, minimumGuests: 10, sortOrder: 1 },
    { id: 'seed-catering-full', name: 'Full-Service Catering', serviceStyle: 'FULL_SERVICE', pricePerPersonCents: 5500, minimumGuests: 20, isPopular: true, sortOrder: 2 },
    { id: 'seed-catering-stations', name: 'Live Fire Stations', serviceStyle: 'FULL_SERVICE', pricePerPersonCents: 7500, minimumGuests: 30, sortOrder: 3 },
  ], identity);
  for (const c of catering) {
    await prisma.cateringPackage.upsert({
      where: { id: c.id },
      update: {},
      create: { ...c, description: 'Sample catering package.', includes: ['Sample inclusion'] },
    });
  }
  const addOns = neutralizeSample([
    { slug: 'bar-package', name: 'Bar package', priceCents: 3200, isPerPerson: true },
    { slug: 'celebration-cake', name: 'Celebration cake', priceCents: 8500, isPerPerson: false },
    { slug: 'flowers', name: 'Table flowers', priceCents: 12000, isPerPerson: false },
    { slug: 'dessert-station', name: 'Dessert station', priceCents: 1400, isPerPerson: true },
  ], identity);
  for (const [i, a] of addOns.entries()) {
    await prisma.enquiryAddOn.upsert({
      where: { slug: a.slug },
      update: {},
      create: { ...a, appliesTo: ['PRIVATE_DINING', 'CATERING'], sortOrder: i + 1 },
    });
  }

  // ------------------------------------------------------------------ events
  const inDays = (days: number, hourUtc: number): Date => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + days);
    d.setUTCHours(hourUtc, 0, 0, 0);
    return d;
  };
  for (const e of neutralizeSample(SEED_EVENTS, identity)) {
    const event = await prisma.event.upsert({
      where: { slug: e.slug },
      update: {}, // preserve admin edits on re-seed
      create: {
        slug: e.slug, title: e.title, category: e.category, status: 'PUBLISHED',
        locationId: location.id, roomLabel: e.roomLabel,
        startsAt: inDays(e.daysFromNow, 23),
        endsAt: inDays(e.daysFromNow, 23 + 3), capacity: e.capacity, isFree: e.isFree,
        description: e.description,
        imageUrl: '/images/gallery-room.webp', imageAlt: e.title,
        includes: e.includes,
        dietaryNote: 'Tell us about dietary needs when booking and we will cook around them.',
        cancellationPolicy: 'Free cancellation up to 48 hours before.',
      },
    });
    await prisma.eventTier.createMany({
      skipDuplicates: true,
      data: e.tiers.map((t, ti) => ({
        id: t.id ?? `seed-tier-${e.slug}-${t.key}`,
        eventId: event.id, name: t.name, priceCents: t.priceCents,
        sortOrder: ti + 1,
      })),
    });
  }

  // -------------------------------------------------------------- gift cards
  const designs = neutralizeSample([
    { slug: 'ember-classic', name: 'Ember Classic', imageUrl: '/images/gift-card-design.webp', sortOrder: 1 },
    { slug: 'oak-minimal', name: 'Oak Minimal', imageUrl: '/images/gift-card-design.webp', sortOrder: 2 },
    { slug: 'celebration', name: 'Celebration', imageUrl: '/images/gift-card-design.webp', sortOrder: 3 },
  ], identity);
  for (const d of designs) {
    await prisma.giftCardDesign.upsert({
      where: { slug: d.slug },
      update: {},
      create: d,
    });
  }

  // ----------------------------------------------------------------- reviews
  // Representative set reconciling to the design canon: 128 published,
  // average 4.7 (102x5 + 18x4 + 5x3 + 2x2 + 1x1 = 602/128 = 4.703).
  // Bodies are clearly sample text — replace with real reviews at launch.
  const ratingPlan: number[] = [
    ...Array(102).fill(5), ...Array(18).fill(4), ...Array(5).fill(3),
    ...Array(2).fill(2), 1,
  ];
  const firstNames = ['Alex', 'Jordan', 'Taylor', 'Sam', 'Priya', 'Marco', 'Elena', 'Chris', 'Nina', 'Omar'];
  await prisma.review.createMany({
    skipDuplicates: true,
    data: ratingPlan.map((rating, i) => ({
      id: `seed-review-${String(i + 1).padStart(3, '0')}`,
      authorName: `${firstNames[i % firstNames.length]} ${String.fromCharCode(65 + (i % 26))}.`,
      rating,
      title: rating >= 4 ? 'Sample review — wonderful evening' : 'Sample review',
      body: rating >= 4
        ? 'Sample review text for demo data: the hearth cooking and service made the evening. Replace with verified guest reviews before launch.'
        : 'Sample review text for demo data: a mixed visit we would want to make right. Replace with verified guest reviews before launch.',
      source: 'DIRECT_BOOKING' as const,
      status: 'PUBLISHED' as const,
      isVerified: false, // sample reviews have no reservation code
      isPinned: i < 3,
      helpfulCount: i % 7,
      dishTags: [neutralizeSample(SEED_REVIEW_DISH_TAGS, identity)[i % SEED_REVIEW_DISH_TAGS.length] as string],
      occasion: SEED_REVIEW_OCCASIONS[i % SEED_REVIEW_OCCASIONS.length],
      // Spread visits over the past ~6 months so lists look lived-in.
      visitedAt: new Date(Date.now() - ((i * 37) % 180 + 3) * 24 * 60 * 60 * 1000),
      ...(rating <= 3
        ? {
            ownerReply: 'Sample owner reply — thank you for telling us; we would love to welcome you back and do better.',
            ownerRepliedAt: new Date(),
          }
        : {}),
    })),
  });

  // ------------------------------------------------------ gallery/careers/faq
  await prisma.galleryItem.createMany({
    skipDuplicates: true,
    data: neutralizeSample(SEED_GALLERY, identity).map((g, i) => ({
      ...g, sortOrder: i + 1,
    })),
  });
  for (const c of neutralizeSample(SEED_CAREERS, identity)) {
    await prisma.careerRole.upsert({
      where: { slug: c.slug },
      update: {},
      create: { ...c, locationLabel: identity.city === 'New York' && identity.country === 'US' ? `${identity.city}, NY` : identity.city },
    });
  }
  await prisma.faq.createMany({
    skipDuplicates: true, // preserve admin edits on re-seed
    data: neutralizeSample(SEED_FAQS, identity).map((f, i) => ({
      ...f,
      answer: f.answer.replace('{restaurantName}', identity.name),
      sortOrder: i + 1,
    })),
  });

  // ------------------------------------------------------------ story / press
  await prisma.teamMember.createMany({
    skipDuplicates: true,
    data: neutralizeSample(SEED_TEAM, identity).map((t, i) => ({
      ...t, sortOrder: i + 1,
    })),
  });
  await prisma.timelineItem.createMany({
    skipDuplicates: true,
    data: neutralizeSample(SEED_TIMELINE, identity).map((t, i) => ({
      ...t, sortOrder: i + 1,
    })),
  });
  await prisma.supplier.createMany({
    skipDuplicates: true,
    data: neutralizeSample(SEED_SUPPLIERS, identity).map((sup, i) => ({
      ...sup, sortOrder: i + 1,
    })),
  });
  // Press: placeholders only — never invented quotes/awards.
  await prisma.pressItem.createMany({
    skipDuplicates: true,
    data: [1, 2, 3].map((i) => ({
      id: `seed-press-${i}`, isPlaceholder: true, isPublished: false,
      sortOrder: i,
    })),
  });

  // ----------------------------------------------------- settings & content
  const settings: Array<{ key: string; group: string; label: string; value: object; isPublic: boolean }> = [
    {
      key: 'reservations.policy', group: 'reservations', label: 'Reservation policy', isPublic: true,
      value: { bookingWindowDays: 30, maxOnlinePartySize: 8, depositPerGuestCents: 2500, depositPartyThreshold: 6, depositAreas: ['chefs-counter'], freeCancelHours: 24, graceMinutes: 15, waitlistHoldMinutes: 10, waitlistExtensionMinutes: 5 },
    },
    {
      key: 'ordering.config', group: 'ordering', label: 'Ordering configuration', isPublic: true,
      value: { orderingEnabled: true, pickupEnabled: true, deliveryEnabled: true, deliveryFeeCents: 495, deliveryMinimumCents: 2500, deliveryRadiusMiles: 4, deliveryEtaMinutes: 45, freeDeliveryThresholdCents: 7500, prepMinutesDefault: 25, taxRateMilliPercent: 8875, tipOptionsPercent: [15, 18, 20], commissionRatePercent: 25, cardFeePercent: 2.9 },
    },
    {
      key: 'loyalty.config', group: 'loyalty', label: 'Loyalty rules', isPublic: true,
      value: { earnPointsPerDollar: 1, redeemPoints: 500, redeemValueCents: 2500, welcomePoints: 100, tiers: [{ name: 'MEMBER', minLifetimePoints: 0 }, { name: 'REGULAR', minLifetimePoints: 1000 }, { name: 'VIP', minLifetimePoints: 5000 }] },
    },
    {
      key: 'giftcards.config', group: 'gift-cards', label: 'Gift card options', isPublic: true,
      value: { amountOptionsCents: [2500, 5000, 7500, 10000, 15000, 25000], customMinCents: 1000, customMaxCents: 100000, neverExpires: true },
    },
    {
      key: 'dashboard.controls', group: 'dashboard', label: 'Owner controls', isPublic: false,
      value: { reservationsOpen: true, orderingPaused: false, deliveryOn: true },
    },
    {
      key: 'notifications.config', group: 'notifications', label: 'Notification settings', isPublic: false,
      value: { quietHours: { startHour: 22, endHour: 8, timezone: identity.timezone }, staffEmail: identity.contactEmail },
    },
    {
      key: 'enquiries.config', group: 'enquiries', label: 'Enquiry estimator + SLA', isPublic: false,
      value: { depositPercent: 25, cateringServiceFeePercent: 18, slaHours: 4 },
    },
    {
      key: 'site.identity', group: 'site', label: 'Site identity', isPublic: true,
      value: { restaurantName: identity.name, tagline: 'Wood-fired cooking in the heart of the city.' },
    },
    {
      // Round-8 theme: Ember Classic default; admin edits survive
      // re-seed via update:{} below (Admin > Settings > Theme).
      key: 'site.theme', group: 'site', label: 'Site theme', isPublic: true,
      value: { ...DEFAULT_THEME, presetKey: DEFAULT_PRESET_KEY },
    },
  ];
  await prisma.siteSetting.createMany({
    skipDuplicates: true, // preserve admin edits on re-seed
    data: settings,
  });
  const contentBlocks = [
    { pageKey: 'ANNOUNCEMENT' as const, blockKey: 'strip', title: 'Announcement', body: 'Tonight: walk-ins ~25 min (sample)', isPlaceholder: false },
    { pageKey: 'HOME' as const, blockKey: 'hero', title: 'Hero', body: 'Sample hero copy — replace before launch.', isPlaceholder: false },
    { pageKey: 'STORY' as const, blockKey: 'intro', title: 'Our story', body: 'Sample story copy — replace before launch.', isPlaceholder: false },
    { pageKey: 'PRESS' as const, blockKey: 'quotes', title: 'Press', body: null, isPlaceholder: true },
    { pageKey: 'PRIVACY' as const, blockKey: 'policy', title: 'Privacy Policy', body: null, isPlaceholder: true },
    { pageKey: 'TERMS' as const, blockKey: 'terms', title: 'Terms', body: null, isPlaceholder: true },
    { pageKey: 'HOME' as const, blockKey: 'private-dining', title: 'Private dining', body: 'Sample copy: suites for 14 to 90 guests, set menus and a dedicated events lead — replace before launch.', isPlaceholder: false },
    { pageKey: 'STORY' as const, blockKey: 'sourcing', title: 'Sourcing', body: 'Sample copy: seasonal produce, dry-aged meats and day-boat fish from regional partners — replace with real suppliers before launch.', isPlaceholder: false },
    { pageKey: 'VISIT' as const, blockKey: 'intro', title: 'Visit us', body: 'Sample copy: find us in the heart of the city, closed Mondays, walk-ins at the bar — replace before launch.', isPlaceholder: false },
    { pageKey: 'LOYALTY' as const, blockKey: 'intro', title: 'Loyalty', body: 'Sample copy: earn 1 point per $1; 500 points become $25 off — replace before launch.', isPlaceholder: false },
    { pageKey: 'FOOTER' as const, blockKey: 'note', title: 'Footer note', body: 'Sample footer note — replace with opening hours and contact details before launch.', isPlaceholder: false },
  ];
  await prisma.contentBlock.createMany({
    skipDuplicates: true,
    data: neutralizeSample(contentBlocks, identity).map((b) => ({
      ...b, isPublished: !b.isPlaceholder,
    })),
  });

  // ---------------------------------------------- templates, flags, checklist
  const templates = [
    { key: 'booking.confirm', channel: 'EMAIL' as const, subject: 'Your {restaurantName} reservation {code}', body: 'Hi {name}, your table for {guests} on {date} at {time} is confirmed. Code {code}.' },
    { key: 'booking.reminder', channel: 'SMS' as const, subject: null, body: '{restaurantName}: reminder, table for {guests} today at {time}. Code {code}.' },
    { key: 'waitlist.ready', channel: 'SMS' as const, subject: null, body: '{restaurantName}: your table is ready. We will hold it for 10 minutes.' },
    { key: 'order.ready', channel: 'SMS' as const, subject: null, body: '{restaurantName}: order {code} is ready for pickup.' },
    { key: 'giftcard.deliver', channel: 'EMAIL' as const, subject: 'You received a gift card from {restaurantName}', body: 'Hi {name}, you received a gift card. Code {code}. It never expires.' },
    { key: 'waitlist.expired', channel: 'SMS' as const, subject: null, body: '{restaurantName}: your waitlist hold has expired and the table was released.' },
    { key: 'contact.received', channel: 'EMAIL' as const, subject: 'New {restaurantName} contact message {code} ({topic})', body: 'A guest sent a contact message. Reference {code}, topic {topic}, from {name}. Open Admin > Content > Contact inbox to reply.' },
    { key: 'contact.acknowledged', channel: 'EMAIL' as const, subject: 'We received your message {code}', body: 'Hi {name}, thanks for writing to {restaurantName}. Reference {code}. We reply by email within 1 business day.' },
    { key: 'newsletter.confirm', channel: 'EMAIL' as const, subject: 'Confirm your {restaurantName} newsletter subscription', body: 'Hi {name}, please confirm your subscription: {confirmUrl}' },
    { key: 'newsletter.welcome', channel: 'EMAIL' as const, subject: 'Welcome to the {restaurantName} list', body: 'Hi {name}, you are subscribed to {restaurantName} news and events. Unsubscribe any time: {unsubscribeUrl}' },
    { key: 'payment.refunded', channel: 'EMAIL' as const, subject: 'Your {restaurantName} refund', body: 'Hi {name}, a refund of {amount} has been issued to your original payment method. Reference {code}.' },
    { key: 'careers.application.status', channel: 'EMAIL' as const, subject: 'Update on your {restaurantName} application {code}', body: 'Hi {name}, your application {code} status is now {status}.' },
    { key: 'event.booking.confirmed', channel: 'EMAIL' as const, subject: 'You are booked: {restaurantName} event {code}', body: 'Hi {name}, your event booking {code} is confirmed.' },
    { key: 'event.booking.payment_pending', channel: 'EMAIL' as const, subject: 'Complete payment for your {restaurantName} event {code}', body: 'Hi {name}, your seats for booking {code} are held until {holdExpiresAt}. Complete payment to confirm.' },
    { key: 'event.booking.promoted', channel: 'EMAIL' as const, subject: 'Seats opened up: {restaurantName} event {code}', body: 'Hi {name}, seats opened up for booking {code}. They are held until {holdExpiresAt} — complete payment to confirm.' },
    { key: 'event.booking.cancelled', channel: 'EMAIL' as const, subject: 'Your {restaurantName} event booking {code} was cancelled', body: 'Hi {name}, event booking {code} has been cancelled. Any payment will be refunded.' },
    { key: 'enquiry.booked', channel: 'EMAIL' as const, subject: 'Your {restaurantName} event is booked {code}', body: 'Hi {name}, your deposit was received and enquiry {code} is booked.' },
    { key: 'booking.hold_created', channel: 'EMAIL' as const, subject: 'Complete your {restaurantName} reservation {code}', body: 'Hi {name}, your table for {guests} on {date} at {time} is held. Pay the {deposit} deposit to confirm reservation {code}.' },
    { key: 'event.booking.waitlisted', channel: 'EMAIL' as const, subject: 'You are on the waitlist: {restaurantName} event {code}', body: 'Hi {name}, booking {code} is waitlisted at position {waitlistPosition}. We will email you if seats open up; no payment is due yet.' },
  ];
  await prisma.notificationTemplate.createMany({
    skipDuplicates: true, // preserve admin edits on re-seed
    data: templates,
  });
  const flags = [
    { key: 'online-ordering', name: 'Online ordering', enabled: true },
    { key: 'waitlist-sms', name: 'Waitlist SMS', enabled: true },
    { key: 'gift-card-corporate', name: 'Corporate gift cards', enabled: true },
  ];
  await prisma.featureFlag.createMany({ skipDuplicates: true, data: flags });
  const checklist = [
    { id: 'seed-check-open-1', phase: 'OPENING', label: 'Check tonight\u2019s reservations and deposits' },
    { id: 'seed-check-open-2', phase: 'OPENING', label: '86 board: mark sold-out dishes' },
    { id: 'seed-check-open-3', phase: 'OPENING', label: 'Set walk-in wait time' },
    { id: 'seed-check-close-1', phase: 'CLOSING', label: 'Reconcile gift-card sales and redemptions' },
    { id: 'seed-check-close-2', phase: 'CLOSING', label: 'Review no-shows and follow up' },
  ];
  await prisma.checklistItem.createMany({
    skipDuplicates: true,
    data: checklist.map((c, i) => ({ ...c, sortOrder: i + 1 })),
  });

  // ------------------------------------------- sample waitlist (4 parties)
  const waitlist = [
    { id: 'seed-waitlist-1', guestName: 'Sample Guest One', guestPhone: '+12125550101', partySize: 2 },
    { id: 'seed-waitlist-2', guestName: 'Sample Guest Two', guestPhone: '+12125550102', partySize: 4 },
    { id: 'seed-waitlist-3', guestName: 'Sample Guest Three', guestPhone: '+12125550103', partySize: 2 },
    { id: 'seed-waitlist-4', guestName: 'Sample Guest Four', guestPhone: '+12125550104', partySize: 6 },
  ];
  await prisma.waitlistEntry.createMany({
    skipDuplicates: true,
    data: waitlist.map((w, i) => ({
      ...w, locationId: location.id, areaId: areaIdBySlug.get('dining-room'),
      status: 'WAITING' as const, smsConsent: false, // sample guests never consented
      quotedWaitMinMinutes: 20 + i * 5, quotedWaitMaxMinutes: 30 + i * 5,
    })),
  });

  console.log('Seed complete: roles/permissions, owner + demo + staff users,');
  console.log('location/hours/policies, areas/tables, suites/packages, gift designs,');
  console.log(`menu ${SEED_DISHES.length} dishes / ${SEED_MENU_SECTIONS.length} sections, gallery ${SEED_GALLERY.length}, team ${SEED_TEAM.length}, faqs ${SEED_FAQS.length}, events ${SEED_EVENTS.length},`);
  console.log(`${ratingPlan.length} sample reviews (4.7 avg), loyalty 717 pts (demo customer).`);
  console.log('Logins: passwords come from SEED_*_PASSWORD env vars (or were generated and printed once above).');
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
