# 0019: token and secret ownership

Status: accepted. Amended by [ADR 0048](0048-authorization-core.md): the
loggable field `denyReason` (see the amendment at the end), and by
[ADR 0077](0077-admin-app-architecture.md): the admin app's own credentials.

Better Auth owns its session, verification, and credential token persistence
through its adapter. Daisy application code owns only application secrets and
opaque integration configuration at the composition boundary. Neither side
logs token values, secrets, cookies, authorization headers, raw request bodies,
or raw exception objects. Structured logs may include event names, request IDs,
principal IDs, and stable error codes.

Acceptance criteria:

- Given an auth token or secret, should be stored only by its owning adapter and
  never emitted in logs.
- Given an auth failure, should expose a stable public error while preserving
  the internal cause for diagnostics without logging the raw cause.

## Browser responses

Amended 2026-09-23 (ISSUE-63). No response the browser can reach carries a
session token or a client IP address. The session token is the httpOnly
cookie's own value, and the browser client reads neither field.

- Better Auth's mounted `/list-sessions` is disabled. The account UI lists and
  revokes through `/api/account/sessions`.
- The `daisy-browser-session-shape` plugin
  (`apps/web/src/features/auth/sessions/browser-session-shape.ts`) removes `token` and
  `ipAddress` at any depth from every JSON response of the mounted
  `/api/auth/*` handler.
- Server code reads sessions through `auth.api.*`, with no Request, and so
  keeps the token it needs, for example to revoke a session by id.

## Loggable fields

Amended 2026-09-23 (ISSUE-47). `@daisy/logger` admits fields by allowlist.
A log line carries the base fields (`service`, `appVersion`, `gitCommit`,
`event`), the message, and only the fields named below, each only when its
value has the listed kind. Any other field is left out, and so is a listed
field whose value has another kind. The logger reads each listed name as an
own data property: it runs no getter and walks no nested value, so no
structure can make a log call throw. No kind admits an object, an array,
whitespace or a URL scheme, so a nested secret, a header pair, a Bearer value
or a credential URL cannot pass as any of them. The message must be fixed
prose: letters and light punctuation, no digits, and words of at most 24
characters. Any other message is replaced with `[REDACTED]`.

| Field                        | Kind  |
| ---------------------------- | ----- |
| `operation`                  | code  |
| `errorCode`                  | code  |
| `source`                     | code  |
| `sourceLevel`                | code  |
| `closeReason`                | code  |
| `cause`                      | code  |
| `invariantId`                | code  |
| `requestId`                  | id    |
| `traceId`                    | id    |
| `userId`                     | id    |
| `actorId`                    | id    |
| `providerMessageId`          | id    |
| `roundId`                    | id    |
| `sessionId`                  | id    |
| `route`                      | route |
| `path`                       | route |
| `clientIdHash`               | hash  |
| `durationMs`                 | count |
| `steps`                      | count |
| `toolCalls`                  | count |
| `status`                     | count |
| `silentClips`                | count |
| `audibleClips`               | count |
| `port`                       | count |
| `deleted`                    | count |
| `batches`                    | count |
| `closeCode`                  | count |
| `deliverySeqLagEstimate`     | count |
| `retained`                   | count |
| `running`                    | count |
| `topics`                     | count |
| `oldestAgeMs`                | count |
| `pending`                    | count |
| `stalenessTargetMs`          | count |
| `scanStartedAtMs`            | count |
| `sampledAtMs`                | count |
| `scanDurationMs`             | count |
| `scanPages`                  | count |
| `scanBudgetMs`               | count |
| `oldestRevisionRequestAgeMs` | count |
| `oldestObservedAgeMs`        | count |
| `claimed`                    | count |
| `settled`                    | count |
| `unconfirmed`                | count |
| `scanned`                    | count |
| `failed`                     | count |
| `windows`                    | count |
| `captureStartMs`             | count |
| `scope`                      | code  |
| `purpose`                    | code  |
| `lane`                       | code  |
| `mover`                      | code  |
| `dueAtMs`                    | count |
| `appliedAtMs`                | count |
| `vendorCalls`                | count |
| `vendorMs`                   | count |
| `vendorCallsOutsidePasses`   | count |
| `permissionWrites`           | count |
| `connections`                | count |
| `samples`                    | count |
| `activeSum`                  | count |
| `activeMax`                  | count |
| `waitingSum`                 | count |
| `waitingMax`                 | count |
| `holds`                      | count |
| `maxMs`                      | count |
| `p95Ms`                      | count |
| `waits`                      | count |
| `nodeIndex`                  | count |

Kinds: **code**, a letter followed by up to 79 letters, digits, `_`, `.` or
`-`; **id**, 1–128 letters, digits, `_` or `-`; **route**, one of the route
patterns `logRoutes` lists (ADR 0087, ISSUE-832), never a concrete URL, so no
username or id rides it; **hash**, a 64-character
lowercase hex digest; **count**, a non-negative safe integer.

A kind limits the shape of a value, not where it came from. A caller that put
a credential with an id's shape into `requestId` would log it. Values are
assigned at the call site from request state, codes or digests, never from
configuration, and a new field joins this table only with an ADR amendment.
`redact.test.ts` derives its secret keys from `@daisy/config`'s
`secretConfigKeys`, the fields the configuration schemas mark as secret, and
`scripts/observability-docs-drift-guard.test.ts` fails when this table and
`loggableFields` differ.

## Amendment (2026-09-29): `denyReason`

[ADR 0048](0048-authorization-core.md) adds one loggable field, `denyReason`,
of kind **code**. Its values are exactly the deny reasons `denied`,
`account-erased`, `unauthenticated`, `not-member` and `missing-capability`,
each with privacy category `none`. It explains why an authorization
decision denied and is logged with the operation, never with the resource's
contents. It is not in the table above yet: `loggableFields` and the table
are one change under the drift guard, so AZC-1.2 adds the field to both
together.

## Amendment (2026-10-26): admin app credentials

[ADR 0077](0077-admin-app-architecture.md) scopes the Better Auth ownership
above to the participant app. The admin app owns its own enrollment and
session tokens, WebAuthn challenges and operator passkeys, outside Better
Auth, in its own database: 32 OS CSPRNG bytes, base64url, stored and compared
only as SHA3-256 digests. Nothing else in this record changes; no admin token,
cookie or challenge is ever logged.

## Amendment (2026-10-27): delivery backlog counts

Bounded realtime delivery (RT-2.3c-arch1) reports what an instance still owes
its subscribers as `realtime.delivery.backlog`, on a readiness probe that
finds a retained row at least one second old. It
adds four fields of kind **count**, each with privacy category `none`:
`retained` (rows waiting or running), `running` (rows whose delivery has
started), `topics` (topics holding retained rows) and `oldestAgeMs` (the
oldest retained row's publication age). They carry no topic, resource or
actor identifier.
