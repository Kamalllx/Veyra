# Infrastructure architecture (AWS, `infrastructure/aws`)

```mermaid
flowchart TB
  U["Users"] -->|HTTPS| CF["CloudFront<br/>default *.cloudfront.net cert<br/>caching disabled (static assets cached)"]
  CF -->|"HTTP + X-Veyra-Origin-Verify"| ALB
  subgraph VPC["VPC · 2 AZs"]
    subgraph Public["Public subnets"]
      ALB["ALB · default 403<br/>/api/* → API TG · * → Web TG"]
      NAT["NAT gateway (1)"]
    end
    subgraph Private["Private subnets (no public IPs)"]
      WEB["Fargate: web :3000"]
      API["Fargate: api :4000 public · :4001 internal<br/>Cloud Map api.veyra.local"]
      WRK["Fargate: worker"]
    end
  end
  ALB --> WEB & API
  WRK -->|":4001 (SG)"| API
  API & WRK --> NAT
  NAT --> ATLAS[("MongoDB Atlas on AWS")]
  NAT --> BR["Bedrock Runtime"]
  NAT --> SQS["SQS veyra-events → DLQ"]
  SM["Secrets Manager<br/>mongodb-uri · internal token · origin secret · demo password"] --> API & WRK
  ECR["ECR veyra-api / web / worker<br/>scan on push · keep 25"] --> WEB & API & WRK
  API & WEB & WRK --> CWL["CloudWatch Logs /veyra/*"]
  CWL --> AL["Alarms → SNS"]
  GH["GitHub Actions (OIDC)"] --> ECR
  GH -->|"cdk deploy via bootstrap roles"| CFN["CloudFormation"]
```

| Resource | Configuration |
|---|---|
| ECS services | 1 task each by default (`veyra:desiredCount`), circuit breaker + rollback, min healthy 100 % |
| Task sizes | api 0.5 vCPU / 1 GB; web and worker 0.25 vCPU / 0.5 GB; x86_64 |
| Health | API target `/health/live`; web target `/login`; container health checks via Node `fetch` |
| Alarms | target 5xx ≥ 10/5 min, unhealthy API targets, DLQ visible > 0, queue age > 5 min, API error logs ≥ 20/5 min, failed AI runs ≥ 5/15 min |
| IAM | API: `bedrock:InvokeModel*` on the configured inference profile + its foundation model; worker: SQS on two queues; execution role: ECR pull, logs, the referenced secrets |
| Outputs | Url, ALB DNS, ECR URIs, queue URLs, cluster/service names, Mongo secret ARN |

`pnpm --filter @veyra/infrastructure-aws test` asserts private networking, DLQ redrive, ALB default deny, internal-port isolation, single-model Bedrock policy, secrets injection and the OIDC trust condition.
