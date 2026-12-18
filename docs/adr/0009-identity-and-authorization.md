# ADR 0009 — Server-side sessions, synchronizer CSRF tokens, warehouse-scoped RBAC

- Status: Accepted

## Decision

- **Authentication:** Argon2id password hashes (OWASP baseline parameters), constant-time dummy verification for unknown emails, lockout after 8 failures, rate-limited login. Sessions are random 256-bit tokens stored **hashed** in MongoDB with a TTL index; the browser holds an `HttpOnly`, `SameSite=Lax` (`Secure` in production) cookie. No JWTs or localStorage tokens.
- **CSRF:** a per-session synchronizer token returned by `/auth/login` and `/auth/me` must be echoed in `X-CSRF-Token` on every mutation, plus an Origin allowlist check.
- **Authorization** is computed server-side from the database on every request:
  - Roles: `ADMIN`, `WAREHOUSE_MANAGER`, `OPERATOR`, `AUDITOR`, each with warehouse scope.
  - Transfer actions use **relations** to the transfer (source manager, destination manager/operator, requester, admin) evaluated against the versioned workflow definition; the UI only renders the server's `allowedActions`.
  - **Network availability** (warehouse directory, material catalog, inventory balances) is readable by every signed-in user — required to request transfers and to plan rebalancing. **Ledgers, transfers, audit and discrepancies are scoped** to the user's warehouses (out-of-scope transfers return 404, not 403, to avoid leaking existence).
  - AI runs execute with the user's scope on an `AGENT` channel that has no workflow relations.
- **Input safety:** every body/query/param is parsed by Zod into primitives; a middleware rejects `$`-prefixed or dotted keys; search input is regex-escaped; CSV exports neutralise formula injection.

## Trade-off

Single demo organisation in the UI. `orgId` is on every collection and index and is always taken from the session, so multi-tenancy is a data-model-ready extension, but cross-tenant administration and negative tests are not built.
