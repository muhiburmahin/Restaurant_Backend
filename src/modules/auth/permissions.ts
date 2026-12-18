/**
 * Granular RBAC catalogue — single source of truth in code.
 * The seed upserts these into Permission / Role / RolePermission rows;
 * guards check the database copy so owners can adjust roles later.
 * Keep packages/contracts in sync (it mirrors the key list for the web app).
 */

export const PERMISSIONS = [
  // Reservations & waitlist
  'reservations.read',
  'reservations.create',
  'reservations.update',
  'reservations.cancel',
  // Manager-only money/policy overrides embedded in reservation writes:
  // waiveDeposit, waiveDepositForfeit, managerOverride (round 13 — these
  // were self-asserted flags any reservations.update holder could set).
  'reservations.override',
  'waitlist.read',
  'waitlist.manage',
  // Menu
  'menu.read',
  'menu.manage',
  'menu.availability', // 86 board only (sold-out toggle), not full menu CRUD
  // Orders
  'orders.read',
  'orders.create',
  'orders.update',
  'orders.cancel',
  // Gift cards & payments
  'gift_cards.read',
  'gift_cards.manage',
  'payments.read',
  // Sole refund gate (POST /admin/payments/:id/refund) for every
  // purpose — order, reservation deposit, event, gift card. Round
  // 36C removed the catalogue-only 'orders.refund' key: no route
  // checked it and its only holders (OWNER/ADMIN via ALL) already
  // hold payments.refund, so a second gate would have been dead
  // weight for seeded roles and wrong for non-order refunds.
  'payments.refund',
  // Loyalty
  'loyalty.read',
  'loyalty.adjust',
  // Enquiries (private dining / catering / corporate / media / contact)
  'enquiries.read',
  'enquiries.update',
  'enquiries.quote',
  // Events
  'events.read',
  'events.manage',
  // Reviews
  'reviews.read',
  'reviews.moderate',
  'reviews.reply',
  // Careers
  'careers.read',
  'careers.manage',
  'applications.read',
  'applications.update',
  // Content & marketing
  'content.read',
  'content.manage',
  'gallery.manage',
  'faq.manage',
  'newsletter.read',
  'newsletter.export',
  // Customers & staff
  'customers.read',
  'customers.update',
  'customers.export',
  'staff.read',
  'staff.manage',
  // Reports, settings, platform
  'reports.read',
  'reports.export',
  'settings.read',
  'settings.manage',
  'audit_logs.read',
  'dashboard.read',
  'checklist.manage',
  'notifications.manage',
  'uploads.create',
  'danger_zone.manage',
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number];

export const ROLE_NAMES = [
  'OWNER',
  'ADMIN',
  'MANAGER',
  'HOST',
  'KITCHEN',
  'STAFF',
  'CUSTOMER',
] as const;
export type RoleNameValue = (typeof ROLE_NAMES)[number];

const ALL = [...PERMISSIONS];

/** Deny-by-default mapping: a role only gets what is listed here. */
export const ROLE_PERMISSIONS: Record<RoleNameValue, PermissionKey[]> = {
  OWNER: ALL,
  // Everything except the owner-only danger zone.
  ADMIN: ALL.filter((p) => p !== 'danger_zone.manage'),
  MANAGER: [
    'dashboard.read',
    'reservations.read',
    'reservations.create',
    'reservations.update',
    'reservations.cancel',
    'reservations.override',
    'waitlist.read',
    'waitlist.manage',
    'menu.read',
    'menu.manage',
    'menu.availability',
    'orders.read',
    'orders.update',
    'orders.cancel',
    'gift_cards.read',
    'gift_cards.manage',
    'payments.read',
    'loyalty.read',
    'loyalty.adjust',
    'enquiries.read',
    'enquiries.update',
    'enquiries.quote',
    'events.read',
    'events.manage',
    'reviews.read',
    'reviews.moderate',
    'reviews.reply',
    'careers.read',
    'careers.manage',
    'applications.read',
    'applications.update',
    'content.read',
    'content.manage',
    'gallery.manage',
    'faq.manage',
    'newsletter.read',
    'customers.read',
    'customers.update',
    'staff.read',
    'reports.read',
    'reports.export',
    'settings.read',
    'checklist.manage',
    'notifications.manage',
    'uploads.create',
  ],
  HOST: [
    'dashboard.read',
    'reservations.read',
    'reservations.create',
    'reservations.update',
    'reservations.cancel',
    'waitlist.read',
    'waitlist.manage',
    'menu.read',
    'orders.read',
    'orders.update',
    'customers.read',
    'reviews.read',
    'enquiries.read',
    'checklist.manage',
  ],
  KITCHEN: [
    'dashboard.read',
    'menu.read',
    // 86 board only. menu.manage would also grant full menu CRUD (prices,
    // deletes) — the toggle endpoint must require menu.availability.
    'menu.availability',
    'orders.read',
    'orders.update',
    'checklist.manage',
  ],
  STAFF: ['dashboard.read', 'menu.read', 'reservations.read', 'orders.read'],
  // Customers act on their own account through account endpoints, which
  // check ownership, not staff permissions.
  CUSTOMER: [],
};

export const ROLE_DESCRIPTIONS: Record<RoleNameValue, string> = {
  OWNER: 'Everything, including settings, staff, exports and danger zone.',
  ADMIN: 'Everything except the owner-only danger zone.',
  MANAGER: 'Operations, enquiries, reviews, menu and reports.',
  HOST: 'Reservations, waitlist and pickup handoff.',
  KITCHEN: 'Orders queue and 86 board (sold-out toggle).',
  STAFF: 'Limited read access.',
  CUSTOMER: 'Own account only (bookings, orders, rewards, preferences).',
};
