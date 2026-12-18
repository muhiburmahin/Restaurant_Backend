/** Consent-record writes shared by admin update and account
 * preferences (round-11 split). */
import { Prisma, type ConsentType } from '@prisma/client';

export async function recordConsent(
  tx: Prisma.TransactionClient,
  userId: string,
  email: string | null,
  phone: string | null,
  changes: Array<{ type: ConsentType; granted: boolean }>,
  source: string,
): Promise<void> {
  for (const change of changes) {
    await tx.consentRecord.create({
      data: {
        userId, email, phone, type: change.type, granted: change.granted,
        source, withdrawnAt: change.granted ? null : new Date(),
      },
    });
  }
}
