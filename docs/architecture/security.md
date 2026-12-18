# Security architecture

## Trust boundaries

```mermaid
flowchart LR
  B["Browser<br/>(untrusted)"] -->|"HTTPS · HttpOnly session cookie · X-CSRF-Token"| E["CloudFront → ALB<br/>(origin-secret header)"]
  E --> API["API: authn → CSRF → Zod → authz → transaction"]
  W["Worker"] -->|"private :4001 · bearer service token<br/>SG: worker → api only"| API
  API --> DB[("MongoDB Atlas<br/>TLS · least-privilege user")]
  API -->|"IAM task role: one model"| BR["Bedrock"]
  M["LLM output<br/>(untrusted)"] -->|"tool requests"| API
```

## Controls

| Threat | Control | Where |
|---|---|---|
| Credential stuffing / brute force | Argon2id, generic errors, constant-time dummy verify, lockout after 8 failures, login rate limit | `identity.module.ts` |
| Session theft | Random 256-bit token, stored hashed, `HttpOnly`, `SameSite=Lax`, `Secure` in prod, TTL, revoked on logout/deactivation/password change | `identity.models.ts`, `auth-middleware.ts` |
| CSRF | Session-bound synchronizer token on all mutations + Origin allowlist | `auth-middleware.ts`, `middleware.ts` |
| Broken access control | Role + warehouse scope from DB each request; workflow relations; 404 for out-of-scope records; tests for every role boundary | `@veyra/domain`, transfer/AI tests |
| NoSQL injection | Zod parsing into primitives, operator/dotted-key rejection, simple query parser, regex escaping | `middleware.ts`, modules |
| Mass assignment | Explicit DTO schemas; server-only fields never accepted | `@veyra/contracts` |
| XSS | React escaping, no `dangerouslySetInnerHTML`, CSP (`default-src 'self'`, `frame-ancestors 'none'`) | `next.config.ts` |
| Clickjacking / sniffing | `X-Frame-Options: DENY`, `nosniff`, Helmet on API | web + API |
| CSV formula injection | Prefix `=+-@` cells, quote everything | transfer/audit exports |
| Replay / double effects | Idempotency keys, CAS, unique movement keys | ADR 0004 |
| Internal API exposure | Separate port, never routed by ALB, SG restricted to worker, timing-safe token check | `events.routes.ts`, CDK |
| Secrets in code | Secrets Manager → ECS secrets; `.env.example` only; production config refuses default internal token | `config.ts`, CDK |
| Prompt injection / tool abuse | Read-only tools, allowlists per specialist, Zod inputs, scoped execution, untrusted-text labelling, proposals only | ADR 0008 |
| Hallucinated figures | Numeric grounding with redaction; evidence-first UI | `grounding.ts` |
| Sensitive data to the model / logs | Prompt redaction (emails, phones, keys), Pino redaction paths, audit metadata redaction | `ai.module.ts`, `logger.ts`, `audit.ts` |
| Denial of wallet | Per-user AI rate limit, per-run budgets, daily token budget | policy |
| Over-privileged cloud roles | Per-service task roles; Bedrock limited to one model; CI via OIDC for one branch | CDK |

## Known gaps

- CloudFront→ALB traffic is HTTP inside AWS when no custom domain/certificate is configured.
- The audit log is append-only by application convention, not cryptographically chained.
- No MFA or SSO; Cognito/OIDC SSO would replace password login for production.
- Single-organisation UI; cross-tenant negative tests would be required before multi-tenancy.
