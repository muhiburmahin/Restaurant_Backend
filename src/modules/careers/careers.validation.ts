/**
 * Careers validation — checks job-role details, applications and admin
 * filters before they reach the service.
 */
import { z } from 'zod';
import { enumSchema, listQuerySchema, strictObject } from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring the careers DTOs (strict unknown-key
 * rejection; same bounds/messages as class-validator). Optional body
 * fields accept null/undefined like @IsOptional(); list queries re-add
 * the skip/take values services read from PaginationDto.
 */

export const upsertRoleSchema = strictObject({
  slug: z.string({ required_error: "slug is required", invalid_type_error: "slug must be a string" }).max(120, { message: "slug must be at most 120 characters" }).nullable().optional(),
  title: z.string({ required_error: "title is required", invalid_type_error: "title must be a string" }).max(160, { message: "title must be at most 160 characters" }),
  department: enumSchema(["KITCHEN", "FRONT_OF_HOUSE", "BAR", "MANAGEMENT"] as const, "department must be one of KITCHEN, FRONT_OF_HOUSE, BAR, MANAGEMENT"),
  type: enumSchema(["FULL_TIME", "PART_TIME", "SEASONAL"] as const, "type must be one of FULL_TIME, PART_TIME, SEASONAL"),
  payRangeLabel: z.string({ required_error: "payRangeLabel is required", invalid_type_error: "payRangeLabel must be a string" }).max(80, { message: "payRangeLabel must be at most 80 characters" }).nullable().optional(),
  locationLabel: z.string({ required_error: "locationLabel is required", invalid_type_error: "locationLabel must be a string" }).max(160, { message: "locationLabel must be at most 160 characters" }).nullable().optional(),
  description: z.string({ required_error: "description is required", invalid_type_error: "description must be a string" }).max(8000, { message: "description must be at most 8,000 characters" }).nullable().optional(),
  isOpen: z.boolean({ required_error: "isOpen is required", invalid_type_error: "isOpen must be true or false" }).nullable().optional(),
});

export const updateRoleSchema = strictObject({
  slug: z.string({ required_error: "slug is required", invalid_type_error: "slug must be a string" }).max(120, { message: "slug must be at most 120 characters" }).nullable().optional(),
  title: z.string({ required_error: "title is required", invalid_type_error: "title must be a string" }).max(160, { message: "title must be at most 160 characters" }).nullable().optional(),
  department: enumSchema(["KITCHEN", "FRONT_OF_HOUSE", "BAR", "MANAGEMENT"] as const, "department must be one of KITCHEN, FRONT_OF_HOUSE, BAR, MANAGEMENT").nullable().optional(),
  type: enumSchema(["FULL_TIME", "PART_TIME", "SEASONAL"] as const, "type must be one of FULL_TIME, PART_TIME, SEASONAL").nullable().optional(),
  payRangeLabel: z.string({ required_error: "payRangeLabel is required", invalid_type_error: "payRangeLabel must be a string" }).max(80, { message: "payRangeLabel must be at most 80 characters" }).nullable().optional(),
  locationLabel: z.string({ required_error: "locationLabel is required", invalid_type_error: "locationLabel must be a string" }).max(160, { message: "locationLabel must be at most 160 characters" }).nullable().optional(),
  description: z.string({ required_error: "description is required", invalid_type_error: "description must be a string" }).max(8000, { message: "description must be at most 8,000 characters" }).nullable().optional(),
  isOpen: z.boolean({ required_error: "isOpen is required", invalid_type_error: "isOpen must be true or false" }).nullable().optional(),
});

export const applySchema = strictObject({
  roleId: z.string({ required_error: "roleId is required", invalid_type_error: "roleId must be a string" }).max(128, { message: "roleId must be at most 128 characters" }).nullable().optional(),
  fullName: z.string({ required_error: "fullName is required", invalid_type_error: "fullName must be a string" }).max(120, { message: "fullName must be at most 120 characters" }),
  email: z.string({ required_error: "email is required", invalid_type_error: "email must be a string" }).email({ message: "email must be a valid email address" }),
  phone: z.string({ required_error: "phone is required", invalid_type_error: "phone must be a string" }).max(30, { message: "phone must be at most 30 characters" }),
  yearsExperience: z.number({ required_error: "yearsExperience is required", invalid_type_error: "yearsExperience must be a whole number" }).finite({ message: "yearsExperience must be a whole number" }).int({ message: "yearsExperience must be a whole number" }).min(0, { message: "yearsExperience must be at least 0" }).max(70, { message: "yearsExperience must be at most 70" }).nullable().optional(),
  availability: z.array(z.string({ required_error: "availability is required", invalid_type_error: "availability must be a string" }).max(60, { message: "availability must be at most 60 characters" }), { required_error: "availability is required", invalid_type_error: "availability must be an array" }).max(14, { message: "availability must contain at most 14 entries" }).nullable().optional(),
  resumeUploadAssetId: z.string({ required_error: "resumeUploadAssetId is required", invalid_type_error: "resumeUploadAssetId must be a string" }).max(128, { message: "resumeUploadAssetId must be at most 128 characters" }).nullable().optional(),
  resumeUrl: z.string({ required_error: "resumeUrl is required", invalid_type_error: "resumeUrl must be a string" }).max(1000, { message: "resumeUrl must be at most 1,000 characters" }).nullable().optional(),
  experienceText: z.string({ required_error: "experienceText is required", invalid_type_error: "experienceText must be a string" }).max(8000, { message: "experienceText must be at most 8,000 characters" }).nullable().optional(),
  coverNote: z.string({ required_error: "coverNote is required", invalid_type_error: "coverNote must be a string" }).max(4000, { message: "coverNote must be at most 4,000 characters" }).nullable().optional(),
  workAuthorised: z.boolean({ required_error: "workAuthorised is required", invalid_type_error: "workAuthorised must be true or false" }).nullable().optional(),
  consent: z.boolean({ required_error: "consent is required", invalid_type_error: "consent must be true or false" }),
});

export const roleQuerySchema = listQuerySchema({
  department: z.string({ required_error: "department is required", invalid_type_error: "department must be a string" }).max(64, { message: "department must be at most 64 characters" }).optional(),
});

export const applicationQuerySchema = listQuerySchema({
  status: z.string({ required_error: "status is required", invalid_type_error: "status must be a string" }).max(64, { message: "status must be at most 64 characters" }).optional(),
  roleId: z.string({ required_error: "roleId is required", invalid_type_error: "roleId must be a string" }).max(128, { message: "roleId must be at most 128 characters" }).optional(),
});

export const updateApplicationSchema = strictObject({
  status: z.string({ required_error: "status is required", invalid_type_error: "status must be a string" }).max(64, { message: "status must be at most 64 characters" }),
});

export const adminRoleQuerySchema = listQuerySchema({
  department: z.string({ required_error: "department is required", invalid_type_error: "department must be a string" }).max(64, { message: "department must be at most 64 characters" }).optional(),
  isOpen: z.string({ required_error: "isOpen is required", invalid_type_error: "isOpen must be a string" }).max(64, { message: "isOpen must be at most 64 characters" }).optional(),
});
