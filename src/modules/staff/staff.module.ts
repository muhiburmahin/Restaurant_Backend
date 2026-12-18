import { Module } from '@nestjs/common';
import {
  AdminRolesController,
  AdminStaffController,
  PublicStaffInvitesController,
} from './staff.controller';
import { StaffService } from './staff.service';

/**
 * Staff administration (Settings screen 29): list/invite/role-edit/
 * deactivate + roles/permissions catalogue. Prisma, Email, Config and
 * Outbox are global modules, so no imports are needed here.
 */
@Module({
  controllers: [
    AdminStaffController,
    AdminRolesController,
    PublicStaffInvitesController,
  ],
  providers: [StaffService],
  exports: [StaffService],
})
export class StaffModule {}
