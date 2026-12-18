import { App } from 'aws-cdk-lib';
import { VeyraCiStack } from '../lib/ci-stack.js';
import { VeyraStack } from '../lib/veyra-stack.js';
import { VeyraLiteStack } from '../lib/lite-stack.js';

const app = new App();
const ctx = (k: string) => app.node.tryGetContext(`veyra:${k}`) as string | number | undefined;
const env = { account: process.env.CDK_DEFAULT_ACCOUNT, region: String(ctx('region') ?? process.env.CDK_DEFAULT_REGION ?? 'ap-south-1') };

new VeyraStack(app, 'Veyra', {
  env,
  description: 'Veyra material operations platform: ECS Fargate services, ALB, CloudFront, SQS and Bedrock access',
  imageTag: String(ctx('imageTag') ?? 'latest'),
  bedrockModelId: String(ctx('bedrockModelId')),
  bedrockRegion: String(ctx('bedrockRegion') ?? env.region),
  desiredCount: Number(ctx('desiredCount') ?? 1),
  alarmEmail: String(ctx('alarmEmail') ?? ''),
});

new VeyraCiStack(app, 'VeyraCi', {
  env,
  description: 'GitHub Actions OIDC role for Veyra image publication and CDK deployment (no long-lived keys)',
  githubRepo: String(ctx('githubRepo')),
  githubBranch: String(ctx('githubBranch') ?? 'main'),
});

// Cost-minimal production topology (single EC2 host behind CloudFront) — see ADR 0015.
new VeyraLiteStack(app, 'VeyraLite', {
  env,
  description: 'Veyra lite: CloudFront + single EC2 host (Docker Compose), ECR, SSM parameters, CloudWatch logs, daily EBS snapshots',
  instanceType: String(ctx('liteInstanceType') ?? 't3.small'),
  parameterPrefix: '/veyra',
  // CloudFront needs a verified account; until then Caddy + Let's Encrypt terminate TLS on the host.
  cdn: String(ctx('liteCdn') ?? 'false') === 'true',
});
