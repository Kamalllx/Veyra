# ADR 0010 — AWS: ECS Fargate behind ALB and CloudFront; MongoDB Atlas on AWS; CDK in TypeScript

- Status: Accepted (infrastructure code complete; deployment pending account access — see PROGRESS)

## Decision

- **Compute:** three Fargate services (web, api, worker) in private subnets with no public IPs, deployment circuit breakers with automatic rollback.
- **Ingress:** CloudFront provides HTTPS on its default domain without needing a registered domain; it adds a secret origin header. The ALB's default action is `403`; only requests carrying the header are forwarded (`/api/*` → API, everything else → web). The API's internal port 4001 is reachable only from the worker security group via Cloud Map (`api.veyra.local`). *Trade-off:* CloudFront→ALB is HTTP inside AWS; a custom domain with an ACM certificate on the ALB gives end-to-end TLS (documented in the deployment guide).
- **Data:** MongoDB **Atlas on AWS** (real replica-set transactions and change streams). Amazon DocumentDB was not chosen because Veyra relies on MongoDB multi-document transaction and change-stream semantics that DocumentDB implements with differences. The connection string lives in Secrets Manager; Atlas network access allowlists the NAT gateway EIP.
- **Messaging:** SQS standard queue + DLQ (maxReceiveCount 5, 14-day retention, SSE).
- **IAM:** per-workload task roles — API may invoke **only the configured Bedrock model** (inference profile + its foundation model); worker may use only the two queues; web has no AWS permissions. GitHub Actions authenticates with **OIDC** into a role limited to one repository branch.
- **Observability:** CloudWatch log groups (30 days), metric filters for error logs and failed AI runs, alarms on target 5xx, unhealthy hosts, DLQ depth and queue age, SNS topic for notifications.
- **IaC:** AWS CDK (TypeScript) to stay in one language; tested with `aws-cdk-lib/assertions`.

## Cost notes

NAT gateway, ALB, CloudFront, Fargate tasks and Atlas incur charges even when idle; one NAT gateway is used for the demo (not HA). Scale services to zero or `cdk destroy` after evaluation.
