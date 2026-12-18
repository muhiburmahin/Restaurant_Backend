/**
 * Audit-log validation — checks the admin's filters when searching the audit
 * log (who did what, and when).
 */
import { z } from 'zod';
import { listQuerySchema } from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring the audit-logs DTOs (strict unknown-key
 * rejection; same bounds/messages as class-validator). Optional body
 * fields accept null/undefined like @IsOptional(); list queries re-add
 * the skip/take values services read from PaginationDto.
 */

export const auditLogQuerySchema = listQuerySchema({
  entityType: z.string({ required_error: "entityType is required", invalid_type_error: "entityType must be a string" }).max(100, { message: "entityType must be at most 100 characters" }).optional(),
  entityId: z.string({ required_error: "entityId is required", invalid_type_error: "entityId must be a string" }).max(100, { message: "entityId must be at most 100 characters" }).optional(),
  action: z.string({ required_error: "action is required", invalid_type_error: "action must be a string" }).max(100, { message: "action must be at most 100 characters" }).optional(),
  actorId: z.string({ required_error: "actorId is required", invalid_type_error: "actorId must be a string" }).max(100, { message: "actorId must be at most 100 characters" }).optional(),
  from: z.string({ required_error: "from is required", invalid_type_error: "from must be a string" }).max(64, { message: "from must be at most 64 characters" }).optional(),
  to: z.string({ required_error: "to is required", invalid_type_error: "to must be a string" }).max(64, { message: "to must be at most 64 characters" }).optional(),
});
