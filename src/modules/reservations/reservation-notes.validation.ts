import { z } from 'zod';

export const RESERVATION_NOTE_BODY_MAX = 2000;

export const createReservationNoteSchema = z
  .object({
    body: z
      .string({
        required_error: 'body is required',
        invalid_type_error: 'body must be a string',
      })
      .trim()
      .min(1, { message: 'body must not be empty' })
      .max(RESERVATION_NOTE_BODY_MAX, {
        message: `body must be at most ${RESERVATION_NOTE_BODY_MAX.toLocaleString('en-US')} characters`,
      }),
  })
  .strict();

export const reservationNoteIdParamSchema = z
  .string({
    required_error: 'noteId is required',
    invalid_type_error: 'noteId must be a string',
  })
  .min(1, { message: 'noteId is required' })
  .max(128, { message: 'noteId must be at most 128 characters' });

export type CreateReservationNoteInput = z.infer<
  typeof createReservationNoteSchema
>;
