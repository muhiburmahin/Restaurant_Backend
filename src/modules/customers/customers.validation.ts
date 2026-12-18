/**
 * Customers validation — checks customer create/update, anonymize and
 * preference requests before they reach the service.
 */
import { z } from 'zod';
import {
  enumSchema,
  listQuerySchema,
  optionalEmailSchema,
  optionalPlainString,
  plainString,
  strictObject,
} from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring the DTOs in customers.service.ts
 * exactly (strict unknown-key rejection). These DTOs are looser
 * than auth/staff — no trimming, no minimum lengths, phone is only
 * max-30 (the service normalizes/validates it), email has no
 * max-length — and the schemas keep that looseness rather than
 * tightening silently. Optional fields accept null/undefined like
 * @IsOptional(); consent flags must be real JSON booleans.
 */

const booleanField = (field: string) =>
  z
    .boolean({ invalid_type_error: `${field} must be true or false` })
    .nullable()
    .optional();

export const customerQuerySchema = listQuerySchema({
  // DTO: plain string max 64; the service validates the segment name.
  segment: plainString('segment', { max: 64 }).optional(),
});

export const createCustomerSchema = strictObject({
  firstName: plainString('firstName', { max: 80 }),
  lastName: optionalPlainString('lastName', { max: 80 }),
  phone: plainString('phone', { max: 30 }),
  email: optionalEmailSchema('email', { maxLength: undefined, normalize: false }),
  allergenNotes: optionalPlainString('allergenNotes', { max: 1000 }),
  seatingPreference: optionalPlainString('seatingPreference', { max: 200 }),
});

export const updateCustomerSchema = strictObject({
  firstName: optionalPlainString('firstName', { max: 80 }),
  lastName: optionalPlainString('lastName', { max: 80 }),
  phone: optionalPlainString('phone', { max: 30 }),
  tags: z
    .array(plainString('tags', { max: 80 }), {
      invalid_type_error: 'tags must be an array of strings',
    })
    .max(50, { message: 'tags must contain at most 50 items' })
    .nullable()
    .optional(),
  adminNotes: optionalPlainString('adminNotes', { max: 4000 }),
  allergenNotes: optionalPlainString('allergenNotes', { max: 1000 }),
  seatingPreference: optionalPlainString('seatingPreference', { max: 200 }),
  consentSms: booleanField('consentSms'),
  consentEmail: booleanField('consentEmail'),
  transactionalSmsOptOut: booleanField('transactionalSmsOptOut'),
  transactionalEmailOptOut: booleanField('transactionalEmailOptOut'),
});

export const anonymizeCustomerSchema = strictObject({
  reason: plainString('reason', { max: 500 }),
});

export const preferencesSchema = strictObject({
  dietaryTags: z
    .array(
      enumSchema(
        ['VEGETARIAN', 'VEGAN', 'GLUTEN_FREE', 'SPICY'] as const,
        'each dietary tag must be one of VEGETARIAN, VEGAN, GLUTEN_FREE, SPICY',
      ),
      { invalid_type_error: 'dietaryTags must be an array of dietary tags' },
    )
    .max(10, { message: 'dietaryTags must contain at most 10 items' })
    .nullable()
    .optional(),
  allergenNotes: optionalPlainString('allergenNotes', { max: 1000 }),
  seatingPreference: optionalPlainString('seatingPreference', { max: 200 }),
  birthday: optionalPlainString('birthday', { max: 64 }),
  anniversary: optionalPlainString('anniversary', { max: 64 }),
  consentSms: booleanField('consentSms'),
  consentEmail: booleanField('consentEmail'),
  consentSmsTransactional: booleanField('consentSmsTransactional'),
  consentEmailTransactional: booleanField('consentEmailTransactional'),
});
