import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import * as ts from 'typescript';
import {
  PERMISSIONS,
  ROLE_NAMES,
  ROLE_PERMISSIONS,
  type RoleNameValue,
} from '../auth/permissions';
import {
  PermissionsGuard,
  classifyRoute,
  hasAllPermissions,
} from '../../common/guards/permissions.guard';
import { AuthGuard } from '../../common/guards/auth.guard';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import { AUTHENTICATED_ONLY_KEY } from '../../common/decorators/authenticated-only.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { OrdersController } from '../orders/orders.controller';
import { ReservationsController } from '../reservations/reservations.controller';
import {
  assertDeactivateAllowed,
  assertGrantOwnerAllowed,
  assertRoleChangeAllowed,
} from '../staff/staff-roles';
import { EXPORT_TYPE_PERMISSIONS } from '../exports/exports.service';

/**
 * Round-13 adversarial: permissions matrix exhaustive test.
 *
 * Every route in src/ is extracted from the TypeScript AST (not a
 * hand-maintained controller list — round 3's list already missed the
 * theme controllers) and crossed with every role through the real
 * PermissionsGuard: 286 admin routes x 7 roles. No admin route may be
 * reachable by CUSTOMER; HOST/KITCHEN/STAFF reach is pinned to exact
 * counts; owner-only (danger zone) and owner/admin-only permissions
 * are pinned to exact holder sets.
 *
 * Defects found + fixed this round:
 *  1. POST /admin/orders/:id/status accepted status=CANCELLED under
 *     orders.update alone, so HOST/KITCHEN (no orders.cancel) could
 *     cancel + auto-refund any order, bypassing the orders.cancel
 *     route. CANCELLED now requires orders.cancel in-handler.
 *  2. POST /admin/reservations/:id/status accepted CANCELLED under
 *     reservations.update alone — reservations.cancel was required by
 *     no route at all. Now enforced in-handler.
 *  3. waiveDeposit / waiveDepositForfeit / managerOverride were
 *     self-asserted flags: any reservations.update/create holder
 *     (HOST) could waive deposits/forfeits and override the no-show
 *     grace period, despite the service calling them "manager
 *     decision". New reservations.override permission (OWNER/ADMIN/
 *     MANAGER) now gates them on status + admin-create.
 *  4. packages/contracts PERMISSIONS mirror was missing
 *     menu.availability (and now carries reservations.override).
 *  5. PermissionsGuard threw a TypeError (500) on a principal whose
 *     permissions was not an array instead of failing closed (403).
 */

// ------------------------------------------------------------------ AST
interface RouteInfo {
  verb: string;
  path: string;
  file: string;
  isPublic: boolean;
  authenticatedOnly: boolean;
  required: string[];
  classification: ReturnType<typeof classifyRoute>;
}

const HTTP_DECORATORS = ['Get', 'Post', 'Put', 'Patch', 'Delete', 'All', 'Head', 'Options'];
const ACCESS_DECORATORS = ['Public', 'AuthenticatedOnly', 'RequirePermissions'];

function collectRoutes(): RouteInfo[] {
  const srcRoot = join(__dirname, '..', '..');
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith('.ts') && !name.endsWith('.spec.ts')) files.push(path);
    }
  };
  walk(srcRoot);

  const routes: RouteInfo[] = [];
  for (const file of files) {
    const sf = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const decName = (d: ts.Decorator): string | null =>
      ts.isCallExpression(d.expression) && ts.isIdentifier(d.expression.expression)
        ? d.expression.expression.text
        : null;
    const decArgs = (d: ts.Decorator): string[] =>
      ts.isCallExpression(d.expression)
        ? d.expression.arguments.map((a) =>
            ts.isStringLiteral(a) ? a.text : a.getText(sf),
          )
        : [];
    const accessMeta = (node: ts.Node): Record<string, string[]> => {
      const meta: Record<string, string[]> = {};
      for (const d of ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : []) {
        const name = decName(d);
        if (name && ACCESS_DECORATORS.includes(name)) meta[name] = decArgs(d);
      }
      return meta;
    };

    const visit = (node: ts.Node): void => {
      if (ts.isClassDeclaration(node)) {
        const classDecs = ts.getDecorators(node) ?? [];
        const ctrl = classDecs.find((d) => decName(d) === 'Controller');
        if (ctrl) {
          const base = decArgs(ctrl)[0] ?? '';
          const classMeta = accessMeta(node);
          for (const member of node.members) {
            if (!ts.isMethodDeclaration(member)) continue;
            const http = (ts.getDecorators(member) ?? []).find((d) =>
              HTTP_DECORATORS.includes(decName(d) ?? ''),
            );
            if (!http) continue;
            const meta = accessMeta(member);
            // Reflector.getAllAndOverride semantics: handler metadata
            // overrides class metadata per key (not union).
            const isPublic = 'Public' in meta || 'Public' in classMeta;
            const authenticatedOnly =
              'AuthenticatedOnly' in meta || 'AuthenticatedOnly' in classMeta;
            const required =
              meta.RequirePermissions ?? classMeta.RequirePermissions ?? [];
            const path = `/${base}/${decArgs(http)[0] ?? ''}`
              .replace(/\/+/g, '/')
              .replace(/\/$/, '');
            routes.push({
              verb: (decName(http) ?? '').toUpperCase(),
              path: path === '' ? '/' : path,
              file: file.slice(srcRoot.length + 1),
              isPublic,
              authenticatedOnly,
              required,
              classification: classifyRoute({ isPublic, authenticatedOnly, required }),
            });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return routes;
}

const ROUTES = collectRoutes();
const ADMIN = ROUTES.filter((r) => r.path.startsWith('/admin'));
const byKey = new Map(ROUTES.map((r) => [`${r.verb} ${r.path}`, r]));

// ------------------------------------------------------------- guard rig
function guardAllows(route: RouteInfo, permissions: readonly string[] | undefined): boolean {
  const meta: Record<string, unknown> = {
    [IS_PUBLIC_KEY]: route.isPublic || undefined,
    [AUTHENTICATED_ONLY_KEY]: route.authenticatedOnly || undefined,
    [PERMISSIONS_KEY]: route.required.length > 0 ? route.required : undefined,
  };
  const guard = new PermissionsGuard({
    getAllAndOverride: (key: string) => meta[key],
  } as never);
  const ctx = {
    getHandler: () => function handler() {},
    getClass: () => class Ctrl {},
    switchToHttp: () => ({
      getRequest: () => ({
        user:
          permissions === undefined
            ? undefined
            : { id: 'u1', role: 'X', roles: [], permissions: [...permissions] },
      }),
    }),
  } as never;
  try {
    return guard.canActivate(ctx) === true;
  } catch {
    return false;
  }
}

const accessibleCount = (role: RoleNameValue): number =>
  ADMIN.filter((r) => guardAllows(r, ROLE_PERMISSIONS[role])).length;

// ------------------------------------------------------------ inventory
describe('round13: exhaustive route inventory (AST, no hand list)', () => {
  it('pins the audited inventory: 379 routes = 286 admin + 74 public + 19 authenticated', () => {
    // A new/removed route must fail here so the matrix below is
    // re-audited deliberately, not silently absorbed.
    expect(ROUTES).toHaveLength(379);
    expect(ADMIN).toHaveLength(286);
    expect(ROUTES.filter((r) => r.classification === 'public')).toHaveLength(74);
    expect(ROUTES.filter((r) => r.classification === 'authenticated')).toHaveLength(19);
    expect(ROUTES.filter((r) => r.classification === 'permissions')).toHaveLength(286);
  });

  it('every route is classified exactly once; none unclassified or conflicting', () => {
    const bad = ROUTES.filter(
      (r) => r.classification === 'unclassified' || r.classification === 'conflict',
    );
    expect(bad.map((r) => `${r.verb} ${r.path}`)).toEqual([]);
  });

  it('no duplicate verb+path routes', () => {
    expect(byKey.size).toBe(ROUTES.length);
  });

  it('every /admin route requires permissions; no permission route lives outside /admin', () => {
    for (const r of ADMIN) {
      expect(r.classification).toBe('permissions');
      expect(r.required.length).toBeGreaterThanOrEqual(1);
    }
    for (const r of ROUTES.filter((x) => x.classification === 'permissions')) {
      expect(r.path.startsWith('/admin')).toBe(true);
    }
  });

  it('every required permission exists in the catalogue', () => {
    const catalogue = new Set<string>(PERMISSIONS);
    for (const r of ROUTES) {
      for (const p of r.required) expect(catalogue.has(p)).toBe(true);
    }
  });

  it('mutating verbs never ride on a .read permission (one pinned exception)', () => {
    // POST /admin/roi/calculate is a pure calculator with a public
    // twin (POST /public/roi/calculate); it persists nothing.
    const offenders = ADMIN.filter(
      (r) => r.verb !== 'GET' && r.required.every((p) => p.endsWith('.read')),
    ).map((r) => `${r.verb} ${r.path}`);
    expect(offenders).toEqual(['POST /admin/roi/calculate']);
  });

  it('every DELETE route requires a manage/update permission, never read', () => {
    for (const r of ADMIN.filter((x) => x.verb === 'DELETE')) {
      expect(r.required.some((p) => p.endsWith('.read'))).toBe(false);
    }
    expect(ADMIN.filter((r) => r.verb === 'DELETE').length).toBeGreaterThan(30);
  });

  it('catalogue permissions not required by any decorator are exactly the known set', () => {
    // reservations.cancel / reservations.override are enforced
    // in-handler on the status/create writes (tested below) because
    // they are conditional on the request body. orders.create is an
    // idempotency scope name; gallery.manage/faq.manage are
    // catalogue-only (gallery/faq routes use content.manage).
    // Round 36C removed the likewise catalogue-only orders.refund:
    // refunds are gated solely by payments.refund (all purposes).
    const used = new Set(ROUTES.flatMap((r) => r.required));
    const unused = PERMISSIONS.filter((p) => !used.has(p)).sort();
    expect(unused).toEqual([
      'faq.manage',
      'gallery.manage',
      'orders.create',
      'reservations.cancel',
      'reservations.override',
    ]);
    expect(PERMISSIONS).toHaveLength(53);
    expect(PERMISSIONS as readonly string[]).not.toContain('orders.refund');
  });
});

// --------------------------------------------------------- role x route
describe('round13: role x admin-route matrix through the real guard', () => {
  it('CUSTOMER (and anonymous) reach zero admin routes', () => {
    expect(ROLE_PERMISSIONS.CUSTOMER).toEqual([]);
    expect(accessibleCount('CUSTOMER')).toBe(0);
    for (const r of ADMIN) expect(guardAllows(r, undefined)).toBe(false);
  });

  it('pins exact reach per role: OWNER 286, ADMIN 284, MANAGER 227, HOST 50, KITCHEN 20, STAFF 19', () => {
    expect(accessibleCount('OWNER')).toBe(286);
    expect(accessibleCount('ADMIN')).toBe(284);
    expect(accessibleCount('MANAGER')).toBe(227);
    expect(accessibleCount('HOST')).toBe(50);
    expect(accessibleCount('KITCHEN')).toBe(20);
    expect(accessibleCount('STAFF')).toBe(19);
  });

  it('guard verdict equals the permission-superset rule for every role x route cell', () => {
    for (const role of ROLE_NAMES) {
      for (const r of ADMIN) {
        expect(guardAllows(r, ROLE_PERMISSIONS[role])).toBe(
          hasAllPermissions(ROLE_PERMISSIONS[role], r.required),
        );
      }
    }
  });

  it('danger-zone routes are exactly the two customer anonymize/delete writes, OWNER only', () => {
    const danger = ADMIN.filter((r) => r.required.includes('danger_zone.manage'));
    expect(danger.map((r) => `${r.verb} ${r.path}`).sort()).toEqual([
      'POST /admin/customers/:id/anonymize',
      'POST /admin/customers/:id/delete',
    ]);
    for (const r of danger) {
      for (const role of ROLE_NAMES) {
        expect(guardAllows(r, ROLE_PERMISSIONS[role])).toBe(role === 'OWNER');
      }
    }
  });

  it('sensitive permissions have exact holder sets', () => {
    const holders = (perm: string): RoleNameValue[] =>
      ROLE_NAMES.filter((role) =>
        (ROLE_PERMISSIONS[role] as string[]).includes(perm),
      );
    expect(holders('danger_zone.manage')).toEqual(['OWNER']);
    for (const perm of [
      'staff.manage',
      'settings.manage',
      'audit_logs.read',
      'payments.refund',
      'customers.export',
      'newsletter.export',
    ]) {
      expect(holders(perm)).toEqual(['OWNER', 'ADMIN']);
    }
    for (const perm of [
      'reservations.override',
      'orders.cancel',
      'reports.export',
      'gift_cards.manage',
      'loyalty.adjust',
      'enquiries.quote',
      'reviews.moderate',
      'uploads.create',
    ]) {
      expect(holders(perm)).toEqual(['OWNER', 'ADMIN', 'MANAGER']);
    }
    // 86 board: kitchen yes, host/staff no (menu.manage stays manager+).
    expect(holders('menu.availability')).toEqual([
      'OWNER',
      'ADMIN',
      'MANAGER',
      'KITCHEN',
    ]);
    expect(holders('menu.manage')).toEqual(['OWNER', 'ADMIN', 'MANAGER']);
    expect(holders('checklist.manage')).toEqual([
      'OWNER',
      'ADMIN',
      'MANAGER',
      'HOST',
      'KITCHEN',
    ]);
  });

  it('HOST/KITCHEN/STAFF are denied every sensitive admin surface', () => {
    const sensitivePrefixes = [
      '/admin/staff',
      '/admin/roles',
      '/admin/permissions',
      '/admin/restaurant-config',
      '/admin/theme',
      '/admin/payments',
      '/admin/refunds',
      '/admin/reports',
      '/admin/exports',
      '/admin/audit-logs',
      '/admin/notifications',
      '/admin/promotions',
      '/admin/media',
      '/admin/metrics',
      '/admin/outbox',
      '/admin/careers',
      '/admin/loyalty',
      '/admin/events',
      '/admin/gift-cards',
      '/admin/content',
    ];
    for (const role of ['HOST', 'KITCHEN', 'STAFF'] as const) {
      for (const r of ADMIN) {
        // Pinned exception: contact-messages live under /admin/content
        // but are gated by enquiries.read, which HOST holds by design
        // (read-only; PATCH needs enquiries.update, denied below).
        if (r.path.startsWith('/admin/content/contact-messages')) continue;
        if (sensitivePrefixes.some((p) => r.path.startsWith(p))) {
          expect(guardAllows(r, ROLE_PERMISSIONS[role])).toBe(false);
        }
      }
    }
    const contactPatch = byKey.get('PATCH /admin/content/contact-messages/:id');
    expect(contactPatch?.required).toEqual(['enquiries.update']);
    expect(guardAllows(contactPatch!, ROLE_PERMISSIONS.HOST)).toBe(false);
  });

  it('KITCHEN mutating reach is exactly: 86 toggle, order pipeline, checklist', () => {
    const mutating = ADMIN.filter(
      (r) => r.verb !== 'GET' && guardAllows(r, ROLE_PERMISSIONS.KITCHEN),
    ).map((r) => `${r.verb} ${r.path} [${r.required.join(',')}]`);
    expect(mutating.sort()).toEqual([
      'PATCH /admin/dashboard/checklist/:id [checklist.manage]',
      'POST /admin/dashboard/checklist [checklist.manage]',
      'POST /admin/menu/items/:id/86 [menu.availability]',
      'POST /admin/orders/:id/status [orders.update]',
      'POST /admin/roi/calculate [dashboard.read]',
    ]);
  });

  it('STAFF is read-only: every reachable admin route is a GET except the ROI calculator', () => {
    const mutating = ADMIN.filter(
      (r) => r.verb !== 'GET' && guardAllows(r, ROLE_PERMISSIONS.STAFF),
    ).map((r) => `${r.verb} ${r.path}`);
    expect(mutating).toEqual(['POST /admin/roi/calculate']);
    expect(ROLE_PERMISSIONS.STAFF.every((p) => p.endsWith('.read'))).toBe(true);
  });

  it('spot-pins the highest-value route permissions', () => {
    const pin = (key: string, perm: string): void =>
      expect(byKey.get(key)?.required).toEqual([perm]);
    pin('POST /admin/payments/:id/refund', 'payments.refund');
    pin('POST /admin/orders/:id/cancel', 'orders.cancel');
    pin('PATCH /admin/staff/:id/roles', 'staff.manage');
    pin('POST /admin/staff/:id/deactivate', 'staff.manage');
    pin('GET /admin/audit-logs', 'audit_logs.read');
    pin('GET /admin/metrics', 'settings.manage');
    pin('POST /admin/outbox/dead-letter/:id/retry', 'settings.manage');
    pin('GET /admin/exports/:id/download', 'reports.export');
    pin('GET /admin/customers/:id/data-export', 'customers.export');
    pin('GET /admin/content/newsletter/export', 'newsletter.export');
    pin('POST /admin/media/upload', 'uploads.create');
    pin('POST /admin/menu/items/:id/86', 'menu.availability');
    pin('POST /admin/gift-cards/:id/adjust', 'gift_cards.manage');
    pin('POST /admin/loyalty/members/:userId/adjust', 'loyalty.adjust');
  });
});

// ------------------------------------------------------- catalogue hygiene
describe('round13: catalogue + role mapping hygiene', () => {
  it('no duplicate permissions; role keys match ROLE_NAMES; grants are catalogue-only, no dupes', () => {
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length);
    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual([...ROLE_NAMES].sort());
    const catalogue = new Set<string>(PERMISSIONS);
    for (const role of ROLE_NAMES) {
      const granted = ROLE_PERMISSIONS[role];
      expect(new Set(granted).size).toBe(granted.length);
      for (const p of granted) expect(catalogue.has(p)).toBe(true);
    }
  });

  it('OWNER = all, ADMIN = all minus danger zone, CUSTOMER = none', () => {
    expect([...ROLE_PERMISSIONS.OWNER].sort()).toEqual([...PERMISSIONS].sort());
    expect([...ROLE_PERMISSIONS.ADMIN].sort()).toEqual(
      PERMISSIONS.filter((p) => p !== 'danger_zone.manage').sort(),
    );
    expect(ROLE_PERMISSIONS.CUSTOMER).toEqual([]);
  });

  it('packages/contracts mirror carries exactly the API catalogue', () => {
    // Standalone backend zip has no sibling packages/contracts — the
    // mirror check only applies inside the monorepo layout.
    const mirrorPath = join(
      __dirname, '..', '..', '..', '..', '..', 'packages', 'contracts', 'src', 'roles.ts',
    );
    if (!existsSync(mirrorPath)) return;
    const contracts = readFileSync(mirrorPath, 'utf8');
    const mirrored = [...contracts.matchAll(/'([a-z_]+\.[a-z_]+)'/g)].map((m) => m[1]);
    expect([...mirrored].sort()).toEqual([...PERMISSIONS].sort());
  });

  it('export per-type permissions are catalogue keys; customers needs customers.export', () => {
    const catalogue = new Set<string>(PERMISSIONS);
    for (const perm of Object.values(EXPORT_TYPE_PERMISSIONS)) {
      expect(catalogue.has(perm)).toBe(true);
    }
    expect(EXPORT_TYPE_PERMISSIONS.customers).toBe('customers.export');
    expect(EXPORT_TYPE_PERMISSIONS.payments).toBe('payments.read');
  });
});

// -------------------------------------------------------- guard adversarial
describe('round13: PermissionsGuard adversarial metadata', () => {
  const route = (partial: Partial<RouteInfo>): RouteInfo => ({
    verb: 'GET',
    path: '/admin/x',
    file: 'x',
    isPublic: false,
    authenticatedOnly: false,
    required: [],
    classification: 'unclassified',
    ...partial,
  });

  it('conflicting classifications fail closed (public+permissions, public+authenticated)', () => {
    expect(
      guardAllows(route({ isPublic: true, required: ['menu.read'] }), ROLE_PERMISSIONS.OWNER),
    ).toBe(false);
    expect(
      guardAllows(route({ isPublic: true, authenticatedOnly: true }), ROLE_PERMISSIONS.OWNER),
    ).toBe(false);
    expect(
      guardAllows(
        route({ authenticatedOnly: true, required: ['menu.read'] }),
        ROLE_PERMISSIONS.OWNER,
      ),
    ).toBe(false);
  });

  it('unclassified route denies even OWNER; authenticated-only denies anonymous', () => {
    expect(guardAllows(route({}), ROLE_PERMISSIONS.OWNER)).toBe(false);
    expect(guardAllows(route({ authenticatedOnly: true }), undefined)).toBe(false);
    expect(guardAllows(route({ authenticatedOnly: true }), [])).toBe(true);
  });

  it('permission matching is exact: case/whitespace variants do not grant', () => {
    const r = route({ required: ['orders.cancel'] });
    expect(guardAllows(r, ['Orders.Cancel'])).toBe(false);
    expect(guardAllows(r, [' orders.cancel '])).toBe(false);
    expect(guardAllows(r, ['orders.cancel '])).toBe(false);
    expect(guardAllows(r, ['orders'])).toBe(false);
    expect(guardAllows(r, ['orders.cancel'])).toBe(true);
  });

  it('malformed principal (permissions not an array) fails closed with 403, not a TypeError', () => {
    const guard = new PermissionsGuard({
      getAllAndOverride: (key: string) =>
        key === PERMISSIONS_KEY ? ['menu.read'] : undefined,
    } as never);
    const ctx = {
      getHandler: () => function handler() {},
      getClass: () => class Ctrl {},
      switchToHttp: () => ({
        getRequest: () => ({ user: { id: 'u1', permissions: 'menu.read' } }),
      }),
    } as never;
    expect(() => guard.canActivate(ctx)).toThrow(/Missing required permission/);
  });
});

// ------------------------------------------- embedded privileged actions
describe('round13: body-embedded privileged actions (defects 1-3)', () => {
  const userFor = (role: RoleNameValue) =>
    ({
      id: `u-${role}`,
      email: `${role.toLowerCase()}@example.com`,
      firstName: role,
      lastName: 'Test',
      role,
      roles: [role],
      permissions: [...ROLE_PERMISSIONS[role]],
      status: 'ACTIVE',
    }) as never;

  it('orders: HOST/KITCHEN cannot cancel via the status route; pipeline steps still work', () => {
    const changeStatus = jest.fn().mockResolvedValue({ ok: true });
    const ctrl = new OrdersController({ changeStatus } as never);
    for (const role of ['HOST', 'KITCHEN'] as const) {
      expect(() =>
        ctrl.changeStatus(
          'ord1',
          { status: 'CANCELLED', reason: 'x' } as never,
          userFor(role),
        ),
      ).toThrow(/orders\.cancel/);
    }
    expect(changeStatus).not.toHaveBeenCalled();
    // Non-cancel pipeline transition remains available to kitchen.
    void ctrl.changeStatus('ord1', { status: 'PREPARING' } as never, userFor('KITCHEN'));
    expect(changeStatus).toHaveBeenCalledTimes(1);
    // MANAGER holds orders.cancel: cancel via status route allowed.
    void ctrl.changeStatus(
      'ord1',
      { status: 'CANCELLED', reason: 'x' } as never,
      userFor('MANAGER'),
    );
    expect(changeStatus).toHaveBeenCalledTimes(2);
  });

  it('reservations: CANCELLED via status requires reservations.cancel', () => {
    const changeStatus = jest.fn().mockResolvedValue({ ok: true });
    const ctrl = new ReservationsController({ changeStatus } as never);
    const updateOnly = {
      ...(userFor('HOST') as object),
      permissions: ['reservations.read', 'reservations.update'],
    } as never;
    expect(() =>
      ctrl.changeStatus('res1', { status: 'CANCELLED' } as never, updateOnly),
    ).toThrow(/reservations\.cancel/);
    expect(changeStatus).not.toHaveBeenCalled();
    // HOST holds reservations.cancel: plain cancel allowed.
    void ctrl.changeStatus('res1', { status: 'CANCELLED' } as never, userFor('HOST'));
    expect(changeStatus).toHaveBeenCalledTimes(1);
  });

  it('reservations: waive/override flags require reservations.override (HOST denied, MANAGER allowed)', () => {
    const changeStatus = jest.fn().mockResolvedValue({ ok: true });
    const create = jest.fn().mockResolvedValue({ ok: true });
    const ctrl = new ReservationsController({ changeStatus, create } as never);
    for (const dto of [
      { status: 'CONFIRMED', waiveDeposit: true },
      { status: 'NO_SHOW', waiveDepositForfeit: true },
      { status: 'NO_SHOW', managerOverride: true, reason: 'x' },
      { status: 'CANCELLED', waiveDepositForfeit: true },
    ]) {
      expect(() => ctrl.changeStatus('res1', dto as never, userFor('HOST'))).toThrow(
        /reservations\.override/,
      );
    }
    expect(changeStatus).not.toHaveBeenCalled();
    void ctrl.changeStatus(
      'res1',
      { status: 'CONFIRMED', waiveDeposit: true } as never,
      userFor('MANAGER'),
    );
    expect(changeStatus).toHaveBeenCalledTimes(1);
    // Admin-create deposit waiver is gated the same way.
    expect(() =>
      ctrl.adminCreate({ waiveDeposit: true } as never, userFor('HOST')),
    ).toThrow(/reservations\.override/);
    expect(create).not.toHaveBeenCalled();
    void ctrl.adminCreate({ waiveDeposit: false } as never, userFor('HOST'));
    expect(create).toHaveBeenCalledTimes(1);
  });
});

// ------------------------------------------------------- owner-only guards
describe('round13: staff owner-only guards', () => {
  it('only an owner can grant OWNER (invite/update paths share the guard)', () => {
    expect(() => assertGrantOwnerAllowed(['ADMIN'], ['OWNER'])).toThrow(/Only an owner/);
    expect(() => assertGrantOwnerAllowed(['MANAGER'], ['OWNER', 'HOST'])).toThrow(
      /Only an owner/,
    );
    expect(() => assertGrantOwnerAllowed(['OWNER'], ['OWNER'])).not.toThrow();
    expect(() => assertGrantOwnerAllowed(['ADMIN'], ['MANAGER'])).not.toThrow();
  });

  it('role change: self-removal, non-owner removal, and last-owner removal all denied', () => {
    const base = {
      actorId: 'a1',
      targetId: 't1',
      beforeRoles: ['OWNER'] as const,
      afterRoles: ['ADMIN'] as const,
      activeOwnerCount: 2,
    };
    expect(() =>
      assertRoleChangeAllowed({ ...base, actorId: 't1', actorRoles: ['OWNER'] }),
    ).toThrow(/own OWNER/);
    expect(() =>
      assertRoleChangeAllowed({ ...base, actorRoles: ['ADMIN'] }),
    ).toThrow(/Only an owner can remove/);
    expect(() =>
      assertRoleChangeAllowed({
        ...base,
        actorRoles: ['OWNER'],
        activeOwnerCount: 1,
      }),
    ).toThrow(/last active owner/);
    expect(() =>
      assertRoleChangeAllowed({ ...base, actorRoles: ['OWNER'] }),
    ).not.toThrow();
    // Stripping every staff role is a validation error, not a demotion.
    expect(() =>
      assertRoleChangeAllowed({
        actorId: 'a1',
        actorRoles: ['OWNER'],
        targetId: 't1',
        beforeRoles: ['HOST'],
        afterRoles: ['CUSTOMER'],
        activeOwnerCount: 1,
      }),
    ).toThrow(/at least one staff role/);
  });

  it('deactivate: self, non-owner-on-owner, and last-owner all denied', () => {
    const base = { actorId: 'a1', targetId: 't1', activeOwnerCount: 2 };
    expect(() =>
      assertDeactivateAllowed({
        ...base,
        actorId: 't1',
        actorRoles: ['OWNER'],
        targetRoles: ['HOST'],
      }),
    ).toThrow(/own account/);
    expect(() =>
      assertDeactivateAllowed({
        ...base,
        actorRoles: ['ADMIN'],
        targetRoles: ['OWNER'],
      }),
    ).toThrow(/Only an owner can deactivate/);
    expect(() =>
      assertDeactivateAllowed({
        ...base,
        actorRoles: ['OWNER'],
        targetRoles: ['OWNER'],
        activeOwnerCount: 1,
      }),
    ).toThrow(/last active owner/);
  });
});

// ------------------------------------------------ AuthGuard DB authority
describe('round13: AuthGuard trusts DB roles/permissions, never token claims', () => {
  function harness(dbUser: Record<string, unknown>, payloadRole = 'OWNER') {
    const request: { headers: Record<string, string>; user?: unknown } = {
      headers: { authorization: 'Bearer token' },
    };
    const guard = new AuthGuard(
      { getAllAndOverride: () => undefined } as never,
      {
        verifyAsync: async () => ({
          sub: 'u1',
          email: 'u@example.com',
          role: payloadRole,
          type: 'access',
          iat: 1,
          exp: 9999999999,
        }),
      } as never,
      { get: () => 'secret' } as never,
      { user: { findFirst: async () => dbUser } } as never,
    );
    const ctx = {
      getHandler: () => function handler() {},
      getClass: () => class Ctrl {},
      switchToHttp: () => ({ getRequest: () => request }),
    } as never;
    return { guard, ctx, request };
  }
  const baseUser = {
    id: 'u1',
    email: 'u@example.com',
    firstName: 'U',
    lastName: 'Ser',
    status: 'ACTIVE',
    suspendedAt: null,
    passwordChangedAt: null,
  };
  const roleRow = (name: string, perms: string[]) => ({
    role: {
      name,
      rolePermissions: perms.map((key) => ({ permission: { key } })),
    },
  });

  it('token claiming OWNER with CUSTOMER rows in DB gets zero permissions', async () => {
    const { guard, ctx, request } = harness({
      ...baseUser,
      role: 'CUSTOMER',
      userRoles: [roleRow('CUSTOMER', [])],
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(request.user).toMatchObject({ role: 'CUSTOMER', permissions: [] });
  });

  it('scalar OWNER with no UserRole rows fails closed (no permissions)', async () => {
    const { guard, ctx, request } = harness({
      ...baseUser,
      role: 'OWNER',
      userRoles: [],
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(request.user).toMatchObject({ permissions: [] });
    // ...and therefore reaches no admin route through the matrix guard.
    expect(
      ADMIN.every(
        (r) =>
          !guardAllows(
            r,
            (request.user as { permissions: string[] }).permissions,
          ),
      ),
    ).toBe(true);
  });

  it('stale scalar role does not resurrect removed grants', async () => {
    const { guard, ctx, request } = harness({
      ...baseUser,
      role: 'ADMIN',
      userRoles: [roleRow('HOST', [...ROLE_PERMISSIONS.HOST])],
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    const user = request.user as { role: string; permissions: string[] };
    expect(user.role).toBe('HOST');
    expect(user.permissions).not.toContain('staff.manage');
  });

  it('suspended staff are denied before permissions are even read', async () => {
    const { guard, ctx } = harness({
      ...baseUser,
      role: 'OWNER',
      status: 'SUSPENDED',
      userRoles: [roleRow('OWNER', [...PERMISSIONS])],
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(/suspended/);
  });
});
