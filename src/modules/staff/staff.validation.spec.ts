import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  acceptStaffInviteSchema,
  inviteStaffSchema,
  staffListQuerySchema,
  updateStaffRolesSchema,
  updateStaffSchema,
  validateStaffInviteSchema,
} from './staff.validation';

const body = { type: 'body' as const, metatype: undefined, data: undefined };
const query = { type: 'query' as const, metatype: undefined, data: undefined };

function fieldsOf(
  schema: ConstructorParameters<typeof ZodValidationPipe>[0],
  input: unknown,
  meta: typeof body | typeof query = body,
): string[] {
  try {
    new ZodValidationPipe(schema).transform(input, meta);
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    return ((err as AppError).details as Array<{ field: string }>).map((d) => d.field);
  }
  throw new Error('expected validation to throw');
}

describe('staff zod schemas', () => {
  it('list query: valid filters pass, bad role/status and unknown keys rejected', () => {
    expect(
      new ZodValidationPipe(staffListQuerySchema).transform(
        { role: 'HOST', status: 'ACTIVE', page: '1' },
        query,
      ),
    ).toMatchObject({ role: 'HOST', status: 'ACTIVE', skip: 0, take: 20 });
    expect(fieldsOf(staffListQuerySchema, { role: 'CUSTOMER' }, query)).toContain('role');
    expect(fieldsOf(staffListQuerySchema, { status: 'DELETED' }, query)).toContain('status');
    expect(fieldsOf(staffListQuerySchema, { department: 'BAR' }, query)).toEqual(['department']);
  });

  it('invite: valid passes with transforms; invalid/unknown/wrong-type rejected', () => {
    const out = new ZodValidationPipe(inviteStaffSchema).transform(
      {
        email: ' Host@EmberAndOak.com ',
        firstName: ' Alex ',
        roles: ['HOST'],
        department: 'FRONT_OF_HOUSE',
      },
      body,
    ) as Record<string, unknown>;
    expect(out).toMatchObject({ email: 'host@emberandoak.com', firstName: 'Alex' });

    expect(
      fieldsOf(inviteStaffSchema, { email: 'a@b.co', firstName: 'A', roles: ['CUSTOMER'] }),
    ).toContain('roles.0');
    expect(fieldsOf(inviteStaffSchema, { email: 'a@b.co', firstName: 'A', roles: [] })).toContain(
      'roles',
    );
    expect(
      fieldsOf(inviteStaffSchema, { email: 'a@b.co', firstName: 'A', password: 'secret123' }),
    ).toEqual(['password']);
    expect(fieldsOf(inviteStaffSchema, { email: 'a@b.co', firstName: 'A', roles: 'HOST' })).toContain(
      'roles',
    );
    expect(fieldsOf(inviteStaffSchema, { firstName: 'A' })).toContain('email');
  });

  it('update/roles: partial update passes, bad department and empty roles rejected', () => {
    expect(
      new ZodValidationPipe(updateStaffSchema).transform({ jobTitle: 'Lead Host' }, body),
    ).toEqual({ jobTitle: 'Lead Host' });
    expect(fieldsOf(updateStaffSchema, { department: 'VALET' })).toContain('department');
    expect(fieldsOf(updateStaffSchema, { email: 'a@b.co' })).toEqual(['email']);
    expect(
      new ZodValidationPipe(updateStaffRolesSchema).transform({ roles: ['MANAGER'] }, body),
    ).toEqual({ roles: ['MANAGER'] });
    expect(fieldsOf(updateStaffRolesSchema, {})).toContain('roles');
    expect(fieldsOf(updateStaffRolesSchema, { roles: [42] })).toContain('roles.0');
  });

  it('invite validate/accept: token and password rules enforced', () => {
    const token = 't'.repeat(32);
    expect(
      new ZodValidationPipe(validateStaffInviteSchema).transform({ token }, body),
    ).toEqual({ token });
    expect(fieldsOf(validateStaffInviteSchema, { token: 'short' })).toContain('token');
    expect(
      new ZodValidationPipe(acceptStaffInviteSchema).transform(
        { token, password: 'secret123', firstName: 'Alex' },
        body,
      ),
    ).toMatchObject({ firstName: 'Alex' });
    expect(
      fieldsOf(acceptStaffInviteSchema, { token, password: 'onlyletters' }),
    ).toContain('password');
    expect(
      fieldsOf(acceptStaffInviteSchema, { token, password: 'secret123', role: 'OWNER' }),
    ).toEqual(['role']);
  });
});
