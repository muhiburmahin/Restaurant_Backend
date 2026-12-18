# HTTP status & error-envelope contract

Round-8 checklist gap audit (part 1). This is the authoritative
status/code contract for the API; the route catalogue and general
conventions live in [README.md](./README.md). Implementation:
`src/common/filters/all-exceptions.filter.ts` (mapping),
`src/common/middleware/` (415, timeout, compression),
`src/common/validation/header-validation.ts` (header formats).

## Error envelope

Every error response — including middleware rejections (415) and
request timeouts (504), which bypass Nest's filter pipeline — uses
exactly this shape:

```json
{
  "success": false,
  "statusCode": 400,
  "code": "VALIDATION_ERROR",
  "errorCode": "VALIDATION_ERROR",
  "message": "Validation failed. Check the highlighted fields.",
  "details": [{ "field": "partySize", "messages": ["partySize must be at least 1"] }],
  "requestId": "3f6b2c1e-…",
  "path": "/api/v1/public/reservations",
  "timestamp": "2026-12-18T03:38:18.000Z"
}
```

| Field | Meaning |
|---|---|
| `success` | Always `false` for errors (`true` + `data` for success). |
| `statusCode` | The HTTP status, repeated in the body. |
| `code` | Stable machine-readable error code (original field). |
| `errorCode` | Alias of `code`, identical value (added round 8 for clients using that convention). |
| `message` | Human-readable, exact for 4xx; generic for 5xx (internals never echoed). |
| `details` | Only when present. Validation errors: `[{ field, messages[] }]`. |
| `requestId` | Correlates with the `x-request-id` response header and server logs. |
| `path` | Request path, query string stripped, guest lookup codes masked (`/public/reservations/[code-redacted]`). Never the raw URL. |
| `timestamp` | ISO-8601 UTC instant the error response was produced. |

Backward compatibility: `path`, `timestamp` and `errorCode` are
additive (round 8). `success`, `statusCode`, `code`, `message`,
`details` and `requestId` keep their names, types and meanings, so
existing clients need no change.

## Status codes

| Status | Code(s) | When |
|---|---|---|
| 200 | — | Successful GET/PATCH/PUT/DELETE and action POSTs (`@HttpCode(OK)`). |
| 201 | — | Resource created (default for POST creates). |
| 400 | `VALIDATION_ERROR` (+ auth-specific codes) | DTO/body/query/header validation, malformed JSON, unknown properties, invalid header formats. Field-level `details`. |
| 401 | `UNAUTHORIZED`, `INVALID_CREDENTIALS`, `TOKEN_INVALID`, `TOKEN_EXPIRED`, `ACCOUNT_SUSPENDED`, `ACCOUNT_LOCKED`, `EMAIL_NOT_VERIFIED` | Missing/invalid/expired credentials. |
| 402 | `PAYMENT_PROVIDER_ERROR` | Card declined by the payment provider (client can fix the card). |
| 403 | `FORBIDDEN` | Authenticated but not permitted (deny-by-default permissions). |
| 404 | `NOT_FOUND` | Unknown route **or** unknown resource **or** wrong method on a known path (see 405 below). Guest code+phone mismatch is also 404, deliberately indistinguishable. |
| 405 | `METHOD_NOT_ALLOWED` | **Not emitted** (see below); the filter maps it if ever thrown. |
| 409 | `CONFLICT`, `VERSION_CONFLICT`, `INVALID_STATE_TRANSITION`, `IDEMPOTENCY_CONFLICT` | Duplicate unique value, optimistic-lock version clash, illegal state transition, idempotency-key reuse with a different body / still in progress. |
| 413 | `PAYLOAD_TOO_LARGE` | JSON/urlencoded body over `BODY_LIMIT_KB` (default 1024 KB) or upload over `MAX_UPLOAD_MB` (default 10 MB). |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Body sent with a Content-Type other than `application/json` (`+json` suffixes allowed), `application/x-www-form-urlencoded`, or `multipart/form-data`; also unsupported charset/encoding. |
| 422 | `VALIDATION_ERROR` | **Not emitted** (see below); the filter preserves 422 if ever thrown. |
| 429 | `RATE_LIMITED` | Per-IP throttle (stricter on credential endpoints). Health probes exempt. |
| 500 | `INTERNAL_ERROR` | Unexpected failure. Generic message; detail in logs under `requestId`. |
| 502 | `PAYMENT_PROVIDER_ERROR`, `THIRD_PARTY_ERROR`, `BAD_GATEWAY` | A provider/upstream (Stripe, SMS, SMTP, storage, fetch) failed or was unreachable (`ECONNREFUSED`/`ENOTFOUND`/…). Safe to retry; use an Idempotency-Key for writes. |
| 503 | `DATABASE_UNAVAILABLE`, `INTEGRATION_NOT_CONFIGURED`, `SERVICE_UNAVAILABLE` | Database unreachable; a required integration is not configured; `/health/ready` failing. Retry shortly. |
| 504 | `GATEWAY_TIMEOUT` | Handler exceeded `REQUEST_TIMEOUT_MS` (default 60 s), or a provider did not respond in time (Stripe connection error, socket/`AbortSignal` timeouts). The handler is not cancelled — it may still complete; retry writes with an Idempotency-Key. |

### Why 405 is not emitted

Nest/Express routing has no route-table "path exists, method does
not" signal in this setup: a wrong-method request simply matches no
route and returns the same 404 `NOT_FOUND` envelope as an unknown
path, with no `Allow` header. That is kept deliberately: it avoids
confirming which paths exist to unauthenticated probing, and clients
already handle one not-found shape. If a future router change makes
405 available, the filter already maps it to `METHOD_NOT_ALLOWED`.

### Why validation is 400, not 422

422 (syntactically valid, semantically invalid) is not distinguishable
reliably in this codebase: the same `validationError()` helper and
the same DTO pipes produce both shape errors ("partySize must be an
integer") and domain errors ("partySize exceeds the maximum for this
area"), often in one `details` list. Splitting them would break
clients that already handle 400 `VALIDATION_ERROR` with field-level
`details`, for no client-actionable difference — the fix is identical
(correct the named fields). All validation therefore stays
400 `VALIDATION_ERROR`; state/semantic conflicts that are not field
errors use 409 (`INVALID_STATE_TRANSITION`, `VERSION_CONFLICT`).

## Content-Type enforcement (415)

Requests that carry a body (Content-Length > 0 or chunked) must use
`application/json` (any `application/*+json` also accepted),
`application/x-www-form-urlencoded`, or `multipart/form-data`;
parameters such as `; charset=utf-8` are fine. Anything else — or a
body with no Content-Type — is rejected 415 before routing.
Body-less requests (GETs, action POSTs like cancel/claim) are never
rejected for a missing/stray Content-Type, so existing clients keep
working.

## Payload limits (413)

JSON/urlencoded bodies: `BODY_LIMIT_KB` (default 1024 KB).
Multipart uploads: `MAX_UPLOAD_MB` (default 10 MB) at the upload
interceptors. Both surface as 413 `PAYLOAD_TOO_LARGE` in the envelope
(round 8 fixed body-parser's `entity.too.large` tag being checked
against the wrong property, which previously fell through to 500).

## Timeouts (504)

Three clocks, outermost first:

1. `headersTimeout` 30 s (main.ts) — max time to receive headers
   (slow-loris bound). Socket destroyed, no body.
2. `requestTimeout` (main.ts) — whole request including upload;
   `max(120 s, REQUEST_TIMEOUT_MS + 60 s)` so it never pre-empts the
   envelope below. Socket destroyed, no body.
3. `REQUEST_TIMEOUT_MS` (default 60 s, env-tunable 1–300 s) — handler
   execution after body parsing. Expiry returns the 504
   `GATEWAY_TIMEOUT` envelope. Already-streaming responses are never
   cut. The handler keeps running to completion (Node cannot cancel
   it) and its late response is discarded; side effects may still
   land, so retry writes with an Idempotency-Key.

Provider calls that time out (Stripe connection errors, socket
timeout codes, `AbortSignal.timeout`) also map to 504; provider
failures that return/refuse map to 502; database outages map to 503.

## Response compression

gzip/deflate via the `compression` middleware when the client sends
`Accept-Encoding`. `COMPRESSION_ENABLED` (default `true`; set `false`
when a reverse proxy already compresses) and
`COMPRESSION_THRESHOLD_BYTES` (default 1024; smaller responses are
sent as-is) tune it. Excluded always: `text/event-stream`,
`Content-Disposition: attachment` downloads (CSV/PDF exports,
resumes), already-compressed media (images except SVG, video, audio,
PDF, zip/gzip, octet-stream), and any request with
`x-no-compression: 1`. `Vary: Accept-Encoding` is set;
`Cache-Control: no-transform` is honoured.

## Request-header validation

| Header | Rule | Failure |
|---|---|---|
| `x-request-id` | `[A-Za-z0-9][A-Za-z0-9._-]{0,127}` propagated; anything else is replaced with a fresh UUID (never echoed). | — (regenerated) |
| `Idempotency-Key` | On `@Idempotent` routes: 1–128 chars, starts alphanumeric, then letters/digits and `. _ ~ : -` (UUID/ULID/prefixed keys). Exactly one header. | 400 `VALIDATION_ERROR`, `details[0].field = "Idempotency-Key"` |
| `x-reservation-phone` / `x-waitlist-phone` | Guest lookup phone: 7–15 digits, optional leading `+`, spaces/`()`/`-` formatting, max 25 chars. Absent/blank falls back to the deprecated query phone. | 400 `VALIDATION_ERROR` naming the header; the number is never echoed |
| `Authorization` | `Bearer <access-token>` (AuthGuard). | 401 |

## Retry guidance for clients

- 400/401/403/404/409/413/415/422: fix the request; do not retry as-is.
- 402: fix the card, then retry.
- 429: back off (respect the throttle window).
- 502/503/504: retry with backoff; for writes send the same
  `Idempotency-Key` so a request that actually landed replays its
  original response instead of double-executing.
