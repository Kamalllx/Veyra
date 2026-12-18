# Deployment guide (AWS)

## Current production: the lite stack (ADR 0015)

Live at **https://veyra-16-4-83-154.sslip.io**.

```bash
# one-time
pnpm --filter @veyra/infrastructure-aws exec cdk bootstrap aws://<account>/ap-south-1
aws ssm put-parameter --region ap-south-1 --name /veyra/groq-api-key --type SecureString --value <key>
pnpm --filter @veyra/infrastructure-aws exec cdk deploy VeyraLite          # add -c veyra:liteCdn=true once CloudFront is allowed

# every release (build → push to ECR → SSM rollout → health wait → smoke test)
pnpm deploy:aws                    # --seed-if-empty on first deploy, --reset-demo to restore demo data
```

Operations: `aws ssm start-session --target <InstanceId>` (no SSH), logs in CloudWatch `/veyra/lite`, daily EBS snapshots (7 kept). Switch the copilot to Bedrock with `aws ssm put-parameter --name /veyra/lite/ai-provider --value bedrock --overwrite` plus Bedrock access for the instance role, then `pnpm deploy:aws --skip-build`. Teardown: `cdk destroy VeyraLite` (the instance, EIP, ECR repos and log group are removed; snapshots stay until deleted).

The sections below describe the full Fargate topology (ADR 0010).

> **Status:** infrastructure code, images and pipelines are complete and verified locally (`cdk synth`, infrastructure assertions, all three images built and E2E-tested under Docker Compose). **No AWS resources have been provisioned**: the AWS CLI session on the build machine had expired and provisioning billable resources requires the account owner's approval. Follow the steps below to deploy.

## 0. Prerequisites and cost check

- AWS account with permission to bootstrap CDK; region `ap-south-1` (Mumbai) by default.
- Docker, Node 24, pnpm 10, AWS CLI v2 (`aws login` / SSO).
- A MongoDB Atlas cluster **hosted on AWS** (M10+ recommended for production; M0/M2 work for a demo) — transactions require a replica set, which every Atlas tier provides.
- Bedrock model access for a tool-capable model in your region. Verify before deploying:

```bash
aws bedrock list-inference-profiles --region ap-south-1 \
  --query "inferenceProfileSummaries[?contains(inferenceProfileId,'claude')].inferenceProfileId"
```

  Set the chosen id with `-c veyra:bedrockModelId=<id>` (default `global.anthropic.claude-haiku-4-5-20251001-v1:0`).
- **Charges while idle:** NAT gateway, ALB, CloudFront requests, 3 Fargate tasks, Secrets Manager, Atlas. Create an AWS Budget alarm first. Budgets alert; they do not cap spend.

## 1. Bootstrap and CI role

```bash
pnpm install
cd infrastructure/aws
pnpm exec cdk bootstrap aws://<ACCOUNT_ID>/ap-south-1
pnpm exec cdk deploy VeyraCi             # outputs DeployRoleArn (GitHub OIDC, main branch only)
# If the account already has a GitHub OIDC provider:
#   pnpm exec cdk deploy VeyraCi -c veyra:existingOidcProviderArn=arn:aws:iam::<acct>:oidc-provider/token.actions.githubusercontent.com
```

## 2. First deployment (images do not exist yet)

```bash
pnpm exec cdk deploy Veyra -c veyra:desiredCount=0 --outputs-file cdk-outputs.json
```

Then store the Atlas connection string and allowlist egress:

```bash
aws secretsmanager put-secret-value --secret-id veyra/mongodb-uri \
  --secret-string 'mongodb+srv://<user>:<pass>@<cluster>/veyra?retryWrites=true&w=majority'
# Atlas → Network Access → add the NAT gateway Elastic IP (EC2 console → NAT gateways)
```

## 3. Build and push images

```bash
REG=<ACCOUNT_ID>.dkr.ecr.ap-south-1.amazonaws.com
aws ecr get-login-password --region ap-south-1 | docker login --username AWS --password-stdin $REG
TAG=$(git rev-parse --short HEAD)
for app in api web worker; do
  docker buildx build --platform linux/amd64 -f apps/$app/Dockerfile -t $REG/veyra-$app:$TAG --push .
done
pnpm exec cdk deploy Veyra -c veyra:imageTag=$TAG -c veyra:desiredCount=1 --outputs-file cdk-outputs.json
```

## 4. Seed synthetic demo data (one-off task)

```bash
CLUSTER=$(jq -r .Veyra.ClusterName cdk-outputs.json)
TASKDEF=$(aws ecs describe-services --cluster $CLUSTER --services $(jq -r .Veyra.ApiServiceName cdk-outputs.json) --query 'services[0].taskDefinition' --output text)
SUBNETS=$(aws ecs describe-services --cluster $CLUSTER --services $(jq -r .Veyra.ApiServiceName cdk-outputs.json) --query 'services[0].networkConfiguration.awsvpcConfiguration' --output json)
aws ecs run-task --cluster $CLUSTER --launch-type FARGATE --task-definition $TASKDEF \
  --network-configuration "{\"awsvpcConfiguration\": $SUBNETS}" \
  --overrides '{"containerOverrides":[{"name":"api","command":["node","dist/seed.js"]}]}'
```

The demo password is generated into the `veyra/demo-password` secret (`aws secretsmanager get-secret-value --secret-id veyra/demo-password`). Rotate or disable demo users after review.

## 5. Smoke test

```bash
URL=$(jq -r .Veyra.Url cdk-outputs.json)
curl -fsS $URL/api/health/ready                         # {"status":"ready",...}
curl -s -o /dev/null -w "%{http_code}\n" $URL/api/v1/transfers   # 401 (auth enforced)
curl -s -o /dev/null -w "%{http_code}\n" http://$(jq -r .Veyra.AlbDns cdk-outputs.json)/  # 403 (direct ALB blocked)
```

Then sign in at `$URL`, run the [demo walkthrough](../DEMO.md), and as admin use **Settings → System → Live health check** to verify Bedrock.

## 6. Continuous deployment

Set in GitHub: secret `AWS_DEPLOY_ROLE_ARN`, variables `AWS_REGION=ap-south-1`, `DEPLOY_ENABLED=true`, and an environment `production` (add required reviewers if desired). Every push to `main` runs CI, pushes SHA-tagged images, `cdk deploy`s, waits for services to stabilise and smoke-tests the CloudFront URL.

**Rollback:** ECS circuit breakers roll back failed task revisions automatically. For a healthy-but-wrong release, re-run the workflow on the previous commit (images are immutable by SHA) or `cdk deploy -c veyra:imageTag=<previous sha>`.

## Optional: custom domain with end-to-end TLS

Request an ACM certificate (us-east-1 for CloudFront, ap-south-1 for the ALB), add an HTTPS listener on the ALB and switch the CloudFront origin to `HTTPS_ONLY`; set `ALLOWED_ORIGINS` to the custom domain. Without this, CloudFront→ALB traffic is HTTP inside AWS.

## Teardown

```bash
pnpm exec cdk destroy Veyra     # ECR repositories are retained; delete them manually if desired
```

## Fallback

If Fargate provisioning is blocked, the same images run on a single EC2 instance with `docker compose up -d` behind Caddy/Nginx with a certificate — not highly available; documented as a demo fallback only.
