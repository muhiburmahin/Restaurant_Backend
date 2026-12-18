import { Global, Module } from '@nestjs/common';
import { StripeService } from './stripe/stripe.service';
import { EmailService } from './email/email.service';
import { SmsService } from './sms/sms.service';
import { StorageService } from './storage/storage.service';

@Global()
@Module({
  providers: [StripeService, EmailService, SmsService, StorageService],
  exports: [StripeService, EmailService, SmsService, StorageService],
})
export class IntegrationsModule {}
