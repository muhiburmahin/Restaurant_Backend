import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../database/prisma.service';
import { EmailService } from '../../integrations/email/email.service';
import { SmsService } from '../../integrations/sms/sms.service';
import { StorageService } from '../../integrations/storage/storage.service';
import { StripeService } from '../../integrations/stripe/stripe.service';
import { GiftCardsModule } from '../gift-cards/gift-cards.controller';
import { LoyaltyModule } from '../loyalty/loyalty.service';
import { EnquiriesModule } from '../enquiries/enquiries.module';
import { EventsModule } from '../events/events.service';
import { ReviewsModule } from '../reviews/reviews.service';
import { CareersModule } from '../careers/careers.service';
import { NotificationsModule } from '../notifications/notifications.service';
import { DashboardModule } from '../dashboard/dashboard.service';
import { ReportsModule } from './reports.service';
import { ExportsModule } from '../exports/exports.service';
import { CustomersModule } from '../customers/customers.service';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';

@Global()
@Module({
  providers: [
    { provide: PrismaService, useValue: {} },
    { provide: ConfigService, useValue: { get: () => 'test-secret' } },
    { provide: EmailService, useValue: {} },
    { provide: SmsService, useValue: {} },
    { provide: StorageService, useValue: {} },
    { provide: StripeService, useValue: { isConfigured: false, currency: 'usd' } },
  ],
  exports: [PrismaService, ConfigService, EmailService, SmsService, StorageService, StripeService],
})
class MockInfraModule {}

describe('worker F modules DI', () => {
  it('all 12 modules instantiate with mocked infra', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MockInfraModule,
        GiftCardsModule, LoyaltyModule, EnquiriesModule, EventsModule,
        ReviewsModule, CareersModule, NotificationsModule, DashboardModule,
        ReportsModule, ExportsModule, CustomersModule, AuditLogsModule,
      ],
    })
      .compile();
    expect(moduleRef).toBeDefined();
    await moduleRef.close();
  });
});
