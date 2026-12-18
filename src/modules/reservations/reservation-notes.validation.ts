/**
 * Reservation-notes validation — checks the staff notes attached to a
 * reservation (note text and note id).
 */
import { z } from 'zod';

/**
 * Round-8 Zod validation for admin reservation notes
 * (ReservationNote). Notes are internal-only staff annotations:
 * `isInternal` is forced server-side and is deliberately NOT an
 * accepted field — the strict schema rejects it (and any other
 * unknown key) so a client can never create a public note.
 */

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
