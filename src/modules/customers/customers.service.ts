import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { StorageService } from '../../integrations/storage/storage.service';
import { CustomersAdmin } from './customers-admin';
import { CustomersPreferences } from './customers-preferences';
import { CustomersPrivacy } from './customers-privacy';
import {
  CreateCustomerDto,
  CustomerQueryDto,
  PreferencesDto,
  UpdateCustomerDto,
} from './customers.dto';

export {
  CUSTOMER_SEGMENTS,
  segmentFor,
  AnonymizeDto,
  CreateCustomerDto,
  CustomerQueryDto,
  PreferencesDto,
  UpdateCustomerDto,
  type CustomerSegment,
} from './customers.dto';
export { AUDIT_SCRUB_BATCH_SIZE } from './customers-privacy';

@Injectable()
export class CustomersService {
  private readonly admin: CustomersAdmin;
  private readonly privacy: CustomersPrivacy;
  private readonly preferences: CustomersPreferences;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() storage?: StorageService,
  ) {
    this.admin = new CustomersAdmin(prisma);
    this.privacy = new CustomersPrivacy(prisma, { storage });
    this.preferences = new CustomersPreferences(prisma);
  }

  // Delegates: public API unchanged; implementation lives in the
  // admin / privacy / preferences collaborators wired above.

  async adminList(q: CustomerQueryDto) {
    return this.admin.adminList(q);
  }

  async adminSegments() {
    return this.admin.adminSegments();
  }

  async adminDetail(id: string) {
    return this.admin.adminDetail(id);
  }

  async adminCreate(dto: CreateCustomerDto, actorId: string) {
    return this.admin.adminCreate(dto, actorId);
  }

  async adminUpdate(id: string, dto: UpdateCustomerDto, actorId: string) {
    return this.admin.adminUpdate(id, dto, actorId);
  }

  async adminDataExport(id: string, actorId: string) {
    return this.privacy.adminDataExport(id, actorId);
  }

  async adminAnonymize(id: string, reason: string, actorId: string) {
    return this.privacy.adminAnonymize(id, reason, actorId);
  }

  async myPreferences(userId: string) {
    return this.preferences.myPreferences(userId);
  }

  async updateMyPreferences(userId: string, dto: PreferencesDto) {
    return this.preferences.updateMyPreferences(userId, dto);
  }
}
