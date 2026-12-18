import { Module } from '@nestjs/common';
import {
  AdminCateringCatalogueController, AdminEnquiriesController,
  AdminEnquiryAddOnsController, AdminPrivateDiningCatalogueController,
  PublicEnquiriesController,
} from './enquiries.controller';
import { EnquiriesService } from './enquiries.service';

@Module({
  controllers: [
    AdminEnquiryAddOnsController,
    AdminPrivateDiningCatalogueController,
    AdminCateringCatalogueController,
    PublicEnquiriesController,
    AdminEnquiriesController,
  ],
  providers: [EnquiriesService],
  exports: [EnquiriesService],
})
export class EnquiriesModule {}
