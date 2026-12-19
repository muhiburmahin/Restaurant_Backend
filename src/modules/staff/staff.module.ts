import { Module } from '@nestjs/common';
import {
  AdminRolesController,
  AdminStaffController,
  PublicStaffInvitesController,
} from './staff.controller';
import { StaffService } from './staff.service';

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
