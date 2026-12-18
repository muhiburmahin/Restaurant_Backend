# ADR-0002: Single restaurant now; later conversion kept feasible

**Status:** Accepted (17 Dec 2026, owner scope correction)

## Context

The owner wants one restaurant, one copy of the system — not a multi-tenant
SaaS. Building tenant isolation, tenant admin, per-tenant billing, etc. would
add cost and complexity with no current buyer. The owner may convert it
himself later.

## Decision

- **No multi-tenancy:** no tenant entity in the request path, no tenant
  isolation rules, no cross-tenant concerns, no tenant-admin UI.
- **Keep conversion feasible, cheaply:** clean module boundaries
  (ADR-0001), the existing `Location` model (flagship + "coming soon" second
  location), settings/content as data rather than hard-coded strings, and no
  global singletons that assume exactly one restaurant in code.
- Authorization is staff RBAC for this one restaurant (deny-by-default,
  granular permissions), not tenant scoping.

## Consequences

- Simpler schema, queries, auth, seed, deployment and support.
- A future conversion would add a tenant/organization layer and scope the
  location-owned tables — a real project, but not a rewrite, because data is
  already location-owned and modules are already separated.
- Anything claiming tenant isolation in docs/code is a bug against this ADR.
