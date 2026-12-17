import { App } from 'aws-cdk-lib';
import { VeyraCiStack } from '../lib/ci-stack.js';
import { VeyraStack } from '../lib/veyra-stack.js';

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
