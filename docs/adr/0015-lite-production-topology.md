# ADR 0015 — Lite production topology: one EC2 host, Caddy TLS, Groq for the copilot

- Status: Accepted (the Fargate topology in ADR 0010 remains the scale-out design)

## Context

The available AWS account is on the credit-based Free plan (≈ $28 of credit). On that account:

- Amazon Bedrock rejects every model in every region with `ValidationException: Operation not allowed` (new-account gate; requires an AWS Support case).
- CloudFront refuses to create distributions: *"Your account must be verified before you can add new CloudFront resources."*
- The ADR 0010 topology (3 Fargate services, ALB, NAT gateway, CloudFront) costs ≈ $85/month and would exhaust the credit in days. Fargate has no free allowance.

## Decision

**`VeyraLite` stack** (`infrastructure/aws/lib/lite-stack.ts`):

- One `t3.small` (free-tier eligible) in a single public subnet, no NAT gateway. It runs the **same production images** as the Fargate design (api, worker, web) with Docker Compose (`deploy/aws-lite/compose.yml`), plus a MongoDB 8 single-node replica set (transactions require a replica set) on encrypted gp3 EBS with a 0.25 GB WiredTiger cache and a 2 GB swap file.
- **TLS:** Caddy terminates HTTPS with an automatically issued and renewed Let's Encrypt certificate for `veyra-<elastic-ip>.sslip.io`, a public wildcard DNS name derived from the Elastic IP, so no domain purchase is needed. `cdn=true` switches to CloudFront (default domain, host accepting only CloudFront's origin-facing prefix list) once the account is verified; both modes are covered by infrastructure tests.
- **No SSH.** The security group allows only 80/443 (80 for HTTP→HTTPS redirect and the ACME challenge). Administration and deployment go through SSM Session Manager / Run Command with an instance role scoped to `/veyra/*` parameters, the three ECR repositories and its log group.
- **Secrets** (`/veyra/groq-api-key`, `/veyra/lite/internal-token`, demo password) are SSM SecureString parameters, fetched on the host at deploy time into a root-only `.env`. Nothing secret is in the repository, image or user data.
- **Images** in private ECR (scan on push, last 4 kept). **Logs** to CloudWatch (`/veyra/lite`, 7 days) via the Docker `awslogs` driver. **Backups:** DLM daily EBS snapshots, 7 retained. IMDSv2 required.
- **Rollout:** `pnpm deploy:aws` (`scripts/deploy-aws-lite.mjs`) builds, tags with the git SHA, pushes, ships the compose file and remote script via SSM Run Command, waits for every container to be healthy (`docker compose up --wait`), optionally seeds, and smoke-tests the public URL.
- **AI provider:** `AI_PROVIDER=groq` through an OpenAI-compatible adapter (`openai/gpt-oss-120b`; routing on `gpt-oss-20b`; automatic fallback across models because free-tier limits are per model; identical tool lists on every call so prompt caching applies and cached tokens do not count toward rate limits). Bedrock remains a one-variable switch once access is granted.

## Consequences

- Cost ≈ $20/month on standard pricing (t3.small, public IPv4, 30 GB gp3, snapshots, a few cents of ECR), much of it inside free allowances. Measured run times on Groq: 4–15 s per copilot question.
- Single instance: no zone redundancy, deploys restart containers (seconds of unavailability), and the database shares the host. Acceptable for a demonstration; the Fargate/Atlas design (ADR 0010) is the production-scale path and is unchanged.
- Data on the host is protected by EBS encryption and daily snapshots, not by a managed database service.
- Groq free tier: about 100 requests/day per model. The copilot fails visibly with `AI_THROTTLED` when exhausted; every deterministic feature keeps working.
