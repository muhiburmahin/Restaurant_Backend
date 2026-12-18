# ADR-0001: Modular monolith (one NestJS API)

**Status:** Accepted (17 Dec 2026)

## Context

One restaurant needs the full A-to-Z system (booking, ordering, gift cards,
loyalty, enquiries, events, admin, reports) at the lowest possible running
cost, operable by a small team. Money flows cross module boundaries
(order + payment + gift-card + loyalty redemption must be atomic).

## Decision

A single NestJS deployable (this package) with strict internal modules mirroring
the design screens and one PostgreSQL database via Prisma; any web app is a
separate deploy consuming `/api/v1`. Modules expose services; controllers
never touch another module's tables. Pure money/policy logic lives beside
its module (e.g. `orders/pricing.ts`) with unit tests.

## Consequences

- One process to deploy/monitor/pay for; transactions are local and simple.
- No network hops between modules; latency and failure modes stay boring.
- Scaling = one bigger instance long before any split is needed.
- If a module ever must be extracted, the service boundary is the seam.
- Discipline required: no cross-module table access, no circular imports —
  enforced in review/lint, documented in `../module-map.md`.
