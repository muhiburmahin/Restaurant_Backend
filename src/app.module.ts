import {
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { validateEnv, type Env } from './config/env.schema';
import { PrismaModule } from './database/prisma.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { HealthModule } from './modules/health/health.module';
import { CommonModule } from './common/common.module';
import { RestaurantConfigModule } from './modules/restaurant-config/restaurant-config.module';
import { MenuModule } from './modules/menu/menu.module';
import { PromotionsModule } from './modules/promotions/promotions.module';
import { PublicContentModule } from './modules/public-content/public-content.module';
import { MediaModule } from './modules/media/media.module';
import { ReservationsModule } from './modules/reservations/reservations.module';
import { WaitlistModule } from './modules/waitlist/waitlist.module';
import { OrdersModule } from './modules/orders/orders.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { GiftCardsModule } from './modules/gift-cards/gift-cards.controller';
import { LoyaltyModule } from './modules/loyalty/loyalty.service';
import { EnquiriesModule } from './modules/enquiries/enquiries.module';
import { EventsModule } from './modules/events/events.service';
import { ReviewsModule } from './modules/reviews/reviews.service';
import { CareersModule } from './modules/careers/careers.service';
import { NotificationsModule } from './modules/notifications/notifications.service';
import { CustomersModule } from './modules/customers/customers.service';
import { DashboardModule } from './modules/dashboard/dashboard.service';
import { ReportsModule } from './modules/reports/reports.service';
import { ExportsModule } from './modules/exports/exports.service';
import { AuditLogsModule } from './modules/audit-logs/audit-logs.module';
import { StaffModule } from './modules/staff/staff.module';
import { AccountModule } from './modules/account/account.module';
import { ThemeModule } from './modules/theme/theme.module';

import { AuthModule } from './modules/auth/auth.module';
import { AuthGuard } from './common/guards/auth.guard';
import { PermissionsGuard } from './common/guards/permissions.guard';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { ResponseInterceptor } from './common/interceptors/response.interceptor';
import { RequestLoggingInterceptor } from './common/interceptors/request-logging.interceptor';
import { RequestIdMiddleware } from './common/middleware/request-id.middleware';
import { ContentTypeMiddleware } from './common/middleware/content-type.middleware';
import { RequestTimeoutMiddleware } from './common/middleware/request-timeout.middleware';
import { IdempotencyInterceptor } from './common/idempotency/idempotency';
import { PublicCacheInterceptor } from './common/cache/public-cache.interceptor';
import { AUTH_THROTTLE_KEY } from './common/decorators/auth-throttle.decorator';

/** Health probes are never rate-limited (load balancers poll them). */
function isHealthRoute(context: { switchToHttp: () => { getRequest: () => { url?: string } } }): boolean {
  const url = context.switchToHttp().getRequest().url ?? '';
  return url.startsWith('/health/');
}
function isAuthThrottled(context: {
  getHandler: () => object;
  getClass: () => object;
}): boolean {
  return (
    Reflect.getMetadata(AUTH_THROTTLE_KEY, context.getHandler()) === true ||
    Reflect.getMetadata(AUTH_THROTTLE_KEY, context.getClass()) === true
  );
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
      envFilePath: ['.env'],
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => [
        {
          name: 'default',
          ttl: config.get('THROTTLE_TTL_SECONDS', { infer: true }) * 1000,
          limit: config.get('THROTTLE_LIMIT', { infer: true }),
          skipIf: isHealthRoute,
        },
        {
          // Strict credential limit (AUTH_THROTTLE_LIMIT), applied only to
          // routes marked @AuthThrottle() so ordinary traffic is unaffected.
          name: 'auth',
          ttl: config.get('THROTTLE_TTL_SECONDS', { infer: true }) * 1000,
          limit: config.get('AUTH_THROTTLE_LIMIT', { infer: true }),
          skipIf: (context) => isHealthRoute(context) || !isAuthThrottled(context),
        },
      ],
    }),
    PrismaModule,
    IntegrationsModule,
    CommonModule,
    HealthModule,
    AuthModule,
    RestaurantConfigModule,
    MenuModule,
    PromotionsModule,
    PublicContentModule,
    MediaModule,
    ReservationsModule,
    WaitlistModule,
    OrdersModule,
    PaymentsModule,
    GiftCardsModule,
    LoyaltyModule,
    EnquiriesModule,
    EventsModule,
    ReviewsModule,
    CareersModule,
    NotificationsModule,
    CustomersModule,
    DashboardModule,
    ReportsModule,
    ExportsModule,
    AuditLogsModule,
    StaffModule,
    AccountModule,
    ThemeModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_INTERCEPTOR, useClass: RequestLoggingInterceptor },
    // Inside the envelope interceptor: cached data still gets the
    // {success,data,requestId} wrap; a 304 emits nothing to wrap.
    { provide: APP_INTERCEPTOR, useClass: PublicCacheInterceptor },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    // Order matters: rate limit -> authenticate -> authorise.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Order: request id first (every later rejection carries it),
    // content-type rejects unparsable bodies with 415 before routing,
    // and the per-request timeout clock starts once the body is
    // parsed (round 8; see docs/api/http-status.md). Compression is
    // applied in main.ts instead, ahead of the body parsers and the
    // Swagger route, so it wraps every response.
    consumer
      .apply(
        RequestIdMiddleware,
        ContentTypeMiddleware,
        RequestTimeoutMiddleware,
      )
      .forRoutes({ path: '*', method: RequestMethod.ALL });
  }
}
