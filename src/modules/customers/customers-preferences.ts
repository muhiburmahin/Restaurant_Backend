/** Account self-service preferences (round-11 split from
 * CustomersService). */
import type { ConsentType } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { phoneVariants, validationError } from '../audit-logs/shared.util';
import { type PreferencesDto } from './customers.dto';
import { recordConsent } from './customers-consent';

export class CustomersPreferences {
  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------- account
  async myPreferences(userId: string) {
    const [user, profile] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { id: true, email: true, phone: true, firstName: true, lastName: true },
      }),
      this.prisma.customerProfile.upsert({
        where: { userId },
        update: {},
        create: { userId },
      }),
    ]);
    return { user, preferences: profile };
  }

  async updateMyPreferences(userId: string, dto: PreferencesDto) {
    const current = await this.prisma.customerProfile.upsert({
      where: { userId }, update: {}, create: { userId },
    });
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId }, select: { email: true, phone: true },
    });
    const parseDate = (value: string | undefined, field: string) => {
      if (value === undefined) return undefined;
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) {
        throw validationError(`${field} must be a valid date.`, field);
      }
      return date;
    };
    const profile = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.customerProfile.update({
        where: { userId },
        data: {
          ...(dto.dietaryTags !== undefined ? { dietaryTags: dto.dietaryTags } : {}),
          ...(dto.allergenNotes !== undefined ? { allergenNotes: dto.allergenNotes } : {}),
          ...(dto.seatingPreference !== undefined ? { seatingPreference: dto.seatingPreference } : {}),
          ...(dto.birthday !== undefined ? { birthday: parseDate(dto.birthday, 'birthday') } : {}),
          ...(dto.anniversary !== undefined ? { anniversary: parseDate(dto.anniversary, 'anniversary') } : {}),
          ...(dto.consentSms !== undefined ? { consentSms: dto.consentSms } : {}),
          ...(dto.consentEmail !== undefined ? { consentEmail: dto.consentEmail } : {}),
        },
      });
      const changes: Array<{ type: ConsentType; granted: boolean }> = [];
      if (dto.consentSms !== undefined && dto.consentSms !== current.consentSms) {
        changes.push({ type: 'SMS_MARKETING', granted: dto.consentSms });
      }
      if (dto.consentEmail !== undefined && dto.consentEmail !== current.consentEmail) {
        changes.push({ type: 'EMAIL_MARKETING', granted: dto.consentEmail });
      }
      if (dto.consentSmsTransactional !== undefined) {
        changes.push({ type: 'SMS_TRANSACTIONAL', granted: dto.consentSmsTransactional });
      }
      if (dto.consentEmailTransactional !== undefined) {
        changes.push({ type: 'EMAIL_TRANSACTIONAL', granted: dto.consentEmailTransactional });
      }
      await recordConsent(tx, userId, user.email, user.phone, changes, 'account-settings');
      // Withdrawal must reach every marketing list (round 13): turning
      // email marketing off here previously left the newsletter
      // subscription (and its export) active, and SMS off left waitlist
      // SMS consent in place.
      if (dto.consentEmail === false && current.consentEmail !== false) {
        await tx.newsletterSubscriber.updateMany({
          where: { email: user.email.toLowerCase(), unsubscribedAt: null },
          data: { unsubscribedAt: new Date(), source: 'unsubscribed' },
        });
      }
      if (dto.consentSms === false && current.consentSms !== false) {
        const phones = phoneVariants(user.phone);
        if (phones.length > 0) {
          await tx.waitlistEntry.updateMany({
            where: { guestPhone: { in: phones }, smsConsent: true },
            data: { smsConsent: false },
          });
        }
      }
      return updated;
    });
    return { preferences: profile };
  }
}
