import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  ApiErrorEnvelopeResponses,
  ApiOkTypedEnvelopeResponse,
} from '../../common/decorators/api-envelope.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { RangeQueryDto } from '../dashboard/dashboard.service';
import { rangeQuerySchema } from '../dashboard/dashboard.validation';
import {
  CustomersReportResponseDto,
  GiftCardsReportResponseDto,
  PaymentsReportResponseDto,
  ReservationsReportResponseDto,
  RevenueReportResponseDto,
} from './reports.dto';
import { ReportsService } from './reports.service';

@ApiTags('admin-reports')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/reports')
export class ReportsController {
  constructor(private readonly service: ReportsService) {}

  @ApiOkTypedEnvelopeResponse(RevenueReportResponseDto)
  @Get('revenue')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions('reports.read')
  @ApiOperation({ summary: 'Revenue report (daily series, channel, commission-saved estimate)' })
  @ApiQuery({ name: 'range', required: false, example: 'custom' })
  @ApiQuery({ name: 'from', required: false, example: '2026-12-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-18' })
  revenue(@Query(new ZodValidationPipe(rangeQuerySchema)) q: RangeQueryDto) {
    return this.service.revenue(q);
  }

  @ApiOkTypedEnvelopeResponse(ReservationsReportResponseDto)
  @Get('reservations')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Reservations report (covers, no-show rate, sources)' })
  @RequirePermissions('reports.read')
  @ApiQuery({ name: 'range', required: false, example: 'custom' })
  @ApiQuery({ name: 'from', required: false, example: '2026-12-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-18' })
  reservations(@Query(new ZodValidationPipe(rangeQuerySchema)) q: RangeQueryDto) {
    return this.service.reservations(q);
  }

  @ApiOkTypedEnvelopeResponse(GiftCardsReportResponseDto)
  @Get('gift-cards')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Gift-card report (sold, redeemed, outstanding liability)' })
  @RequirePermissions('reports.read')
  @ApiQuery({ name: 'range', required: false, example: 'custom' })
  @ApiQuery({ name: 'from', required: false, example: '2026-12-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-18' })
  giftCards(@Query(new ZodValidationPipe(rangeQuerySchema)) q: RangeQueryDto) {
    return this.service.giftCards(q);
  }

  @ApiOkTypedEnvelopeResponse(PaymentsReportResponseDto)
  @Get('payments')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Payments report (by purpose/status, refunds)' })
  @RequirePermissions('reports.read')
  @ApiQuery({ name: 'range', required: false, example: 'custom' })
  @ApiQuery({ name: 'from', required: false, example: '2026-12-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-18' })
  payments(@Query(new ZodValidationPipe(rangeQuerySchema)) q: RangeQueryDto) {
    return this.service.payments(q);
  }

  @ApiOkTypedEnvelopeResponse(CustomersReportResponseDto)
  @Get('customers')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Customers report (segments, repeat rate)' })
  @RequirePermissions('reports.read')
  @ApiQuery({ name: 'range', required: false, example: 'custom' })
  @ApiQuery({ name: 'from', required: false, example: '2026-12-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-18' })
  customers(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(rangeQuerySchema)) q: RangeQueryDto,
  ) {
    return this.service.customers(q, user);
  }
}
