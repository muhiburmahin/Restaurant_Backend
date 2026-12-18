import { HttpStatus } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { PrismaService } from '../../database/prisma.service';
import {
  getRequestId,
  OUTBOX_REQUEST_ID_KEY,
} from '../../common/utils/request-context.util';

/** Shared helpers for Worker-F domain modules (audit, reference codes, settings). */

export type Db = PrismaService | Prisma.TransactionClient;

export function validationError(message: string, field?: string): AppError {
  return new AppError(
    ErrorCodes.VALIDATION_ERROR,
    message,
    HttpStatus.BAD_REQUEST,
    field ? { field } : undefined,
  );
}

const SENSITIVE_KEY =
  /(password|passwd|secret|token|api[-_]?key|private[-_]?key|signature|credential|otp[-_]?code|pin[-_]?code|cvv|cvc|card[-_]?number|authorization|cookie|hash|mfa|idempotency|providerMeta|rawResponse|redemption|confirmUrl|unsubscribeUrl|voterKey|claim)/i;
/**
 * Personal-data keys (round 13): the audit trail must not become a second
 * copy of guest PII, so person names, contact channels, addresses, dates
 * of birth, device/IP identifiers and free-text fields a guest can write
 * into are redacted wholesale. Bare `name`/`title` stay (menu/content
 * names are operational); person-name variants do not.
 */
const PII_KEY = /(e[-_]?mail|phone|mobile|to[-_]?address|recipient|first[-_]?name|last[-_]?name|full[-_]?name|guest[-_]?name|sender[-_]?name|driver[-_]?name|customer[-_]?name|author[-_]?name|contact[-_]?name|applicant[-_]?name|company[-_]?name|address|line1|line2|postal[-_]?code|zip[-_]?code|birthday|anniversary|date[-_]?of[-_]?birth|dob|ip[-_]?address|user[-_]?agent|device[-_]?label|file[-_]?name|resume[-_]?url|avatar[-_]?url|allergy|allergen|dietary|occasion|seating[-_]?preference)/i;
const FREE_TEXT_KEY = /^(note|notes|message|body|subject|guestNote|customerNote|dietaryNote|allergyNote|adminNotes|allergenNotes|coverNote|recoveryNote|experienceText|cancelReason|lostReason|ownerReply)$/i;
const EMAIL_IN_TEXT = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE_IN_TEXT = /(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b|\+\d{7,15}\b/g;

/**
 * Redact an audit before/after snapshot (audit finding 15, round 13):
 * credentials and personal data are removed outright (no partial masks —
 * an email domain or phone suffix still identifies), and email/phone
 * patterns embedded in prose values are masked. Dates/Decimals become
 * JSON-safe.
 */
export function redactAuditValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    return value
      .replace(EMAIL_IN_TEXT, '[redacted]')
      .replace(PHONE_IN_TEXT, '[redacted]')
      // Round 19A: credential-shaped prose (webhook/alert `reason`
      // strings, error text) and sensitive URL params beyond the
      // original exact `token=`/`code=` — access_token, signature,
      // api_key, Bearer headers, Stripe secrets, JWTs, card numbers.
      .replace(/([?&](?:[A-Za-z0-9_-]*?(?:token|secret|password|signature)|api[-_]?key|code)=)[^\s&"']+/gi, '$1[redacted]')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
      .replace(/\b(?:(?:sk|rk)_(?:live|test)_|whsec_)[A-Za-z0-9_]+/g, '[redacted]')
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
      .replace(/\b(?:\d[ -]?){12,18}\d\b/g, '[redacted]');
  }
  if (typeof value !== 'object') return value;
  if (depth > 6) return '[truncated]';
  if (Array.isArray(value)) return value.map((v) => redactAuditValue(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(key) || PII_KEY.test(key) || FREE_TEXT_KEY.test(key)) {
      out[key] = v === null || v === undefined ? v : '[redacted]';
      continue;
    }
    out[key] = redactAuditValue(v, depth + 1);
  }
  return out;
}

export async function writeAudit(
  db: Db,
  params: {
    actorId?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    before?: unknown;
    after?: unknown;
    ipAddress?: string | null;
  },
): Promise<void> {
  // Correlation (round-6): stamp the originating request id into the
  // after-snapshot (there is no requestId column). Plain-object
  // snapshots get a `requestId` key; an absent snapshot becomes
  // `{ requestId }`; non-object snapshots are left untouched. An
  // explicit requestId already in the snapshot wins.
  const requestId = getRequestId();
  let after = params.after;
  if (requestId) {
    if (after === undefined) after = { requestId };
    else if (after && typeof after === 'object' && !Array.isArray(after)) {
      const record = after as Record<string, unknown>;
      if (record.requestId === undefined) after = { ...record, requestId };
    }
  }
  await db.auditLog.create({
    data: {
      actorId: params.actorId ?? null,
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId ?? null,
      before: (params.before === undefined
        ? undefined
        : redactAuditValue(params.before)) as Prisma.InputJsonValue | undefined,
      after: (after === undefined
        ? undefined
        : redactAuditValue(after)) as Prisma.InputJsonValue | undefined,
      ipAddress: params.ipAddress ?? null,
    },
  });
}

export function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'P2002';
}

/** Numeric suffix of an EO-XXX-#### code (0 when unparseable). Pure. */
export function parseReferenceSuffix(code: string | null | undefined, prefix: string): number {
  if (!code || !code.startsWith(`${prefix}-`)) return 0;
  const n = Number(code.slice(prefix.length + 1));
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * Allocate the next EO-XXX-#### reference and retry on the unique
 * constraint (audit finding 14). IMPORTANT: `create` must run the WHOLE
 * unit of work in its own fresh transaction (or a single insert). A P2002
 * inside a Postgres transaction aborts that transaction, so retrying an
 * insert inside the same tx can never succeed — callers that already hold
 * a transaction (e.g. event booking under a row lock) must instead retry
 * the entire transaction, as EventsService.book does.
 * `countExisting` should return the highest suffix in use (not a row count,
 * which collides after deletions); parseReferenceSuffix helps.
 */
export async function createWithReferenceCode<T>(
  prefix: string,
  countExisting: () => Promise<number>,
  create: (code: string) => Promise<T>,
): Promise<T> {
  let next = (await countExisting()) + 1;
  for (let attempt = 0; attempt < 25; attempt++) {
    const code = `${prefix}-${String(next).padStart(4, '0')}`;
    try {
      return await create(code);
    } catch (err) {
      if (isUniqueViolation(err)) {
        next++;
        continue;
      }
      throw err;
    }
  }
  throw AppError.conflict(`Could not allocate a ${prefix} reference code. Please retry.`);
}

/** Read a SiteSetting JSON value merged over documented defaults. */
export async function getSetting<T extends Record<string, unknown>>(
  prisma: PrismaService,
  key: string,
  defaults: T,
): Promise<T> {
  const row = await prisma.siteSetting.findUnique({ where: { key } });
  if (!row || typeof row.value !== 'object' || row.value === null) return { ...defaults };
  return { ...defaults, ...(row.value as Record<string, unknown>) } as T;
}

export async function putSetting(
  prisma: PrismaService,
  key: string,
  group: string,
  label: string,
  value: Record<string, unknown>,
  actorId: string,
  isPublic = false,
): Promise<Record<string, unknown>> {
  const row = await prisma.siteSetting.upsert({
    where: { key },
    update: { value: value as Prisma.InputJsonValue, updatedById: actorId, version: { increment: 1 } },
    create: {
      key, group, label, isPublic, updatedById: actorId,
      value: value as Prisma.InputJsonValue,
    },
  });
  return row.value as Record<string, unknown>;
}

/** Enqueue a transactional-outbox event inside the caller's transaction. */
export async function enqueueOutbox(
  tx: Prisma.TransactionClient,
  aggregateType: string,
  aggregateId: string,
  eventType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const requestId = getRequestId();
  await tx.outboxEvent.create({
    data: {
      aggregateType,
      aggregateId,
      eventType,
      // Same reserved correlation key as OutboxService.enqueue.
      payload: {
        ...payload,
        ...(requestId ? { [OUTBOX_REQUEST_ID_KEY]: requestId } : {}),
      } as Prisma.InputJsonValue,
    },
  });
}

export const PHONE_PATTERN = /^\+?[0-9\s\-()]{7,20}$/;
export function assertPhone(phone: string, field = 'phone'): void {
  const digits = phone.replace(/\D/g, '');
  if (!PHONE_PATTERN.test(phone) || digits.length < 7 || digits.length > 15) {
    throw validationError(
      `${field} must be a valid phone number with 7-15 digits.`,
      field,
    );
  }
}

/**
 * Normalise a phone number to E.164 (audit finding 11). Bare 10-digit
 * numbers are treated as US (+1, the restaurant's market); an explicit
 * leading + is preserved. Returns null when it cannot be E.164.
 */
export function normalizePhoneE164(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('+')) {
    return digits.length >= 7 && digits.length <= 15 ? `+${digits}` : null;
  }
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return digits.length >= 7 && digits.length <= 15 ? `+${digits}` : null;
}

/** All stored spellings of the same number, for duplicate/consent lookups. */
export function phoneVariants(phone: string | null | undefined): string[] {
  if (!phone) return [];
  const e164 = normalizePhoneE164(phone);
  const digits = phone.replace(/\D/g, '');
  const variants: Array<string | null> = [
    phone, e164, digits, digits ? `+${digits}` : null,
  ];
  // Guest flows store the phone as typed (trimmed only), so anonymize /
  // consent lookups must also match the common formatted spellings of a
  // US number, not just E.164/digits (round 13).
  const national = digits.length === 11 && digits.startsWith('1')
    ? digits.slice(1)
    : digits.length === 10 ? digits : null;
  if (national) {
    const [area, prefix, line] = [
      national.slice(0, 3), national.slice(3, 6), national.slice(6),
    ];
    variants.push(
      `(${area}) ${prefix}-${line}`,
      `${area}-${prefix}-${line}`,
      `${area}.${prefix}.${line}`,
      `${area} ${prefix} ${line}`,
      `+1 ${area}-${prefix}-${line}`,
      `+1 (${area}) ${prefix}-${line}`,
      `1-${area}-${prefix}-${line}`,
      `1 ${area} ${prefix} ${line}`,
    );
  }
  return [...new Set(variants.filter((v): v is string => Boolean(v)))];
}

/** Invalid enum filter values are a client error (400), never a Prisma 500. */
export function assertEnumFilter<const T extends string>(
  value: string,
  allowed: readonly T[],
  field: string,
): T;
export function assertEnumFilter<const T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  field: string,
): T | undefined;
export function assertEnumFilter<const T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  field: string,
): T | undefined {
  if (value === undefined || value === '') return undefined;
  if (!(allowed as readonly string[]).includes(value)) {
    throw validationError(
      `${field} must be one of: ${allowed.join(', ')}.`,
      field,
    );
  }
  return value as T;
}
