import { Module } from '@nestjs/common';
import { AuditLogsController } from './audit-logs.controller';
import { AuditLogsService } from './audit-logs.service';

export { AuditLogsController } from './audit-logs.controller';
export { AuditLogQueryDto } from './audit-logs.dto';
export { AuditLogsService, parseAuditRange } from './audit-logs.service';

@Module({
  controllers: [AuditLogsController],
  providers: [AuditLogsService],
  exports: [AuditLogsService],
})
export class AuditLogsModule {}
