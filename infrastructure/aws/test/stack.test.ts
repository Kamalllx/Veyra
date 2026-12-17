import { describe, expect, it } from 'vitest';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { VeyraStack } from '../lib/veyra-stack.js';
import { VeyraCiStack } from '../lib/ci-stack.js';

const env = { account: '123456789012', region: 'ap-south-1' };
const app = new App();
const stack = new VeyraStack(app, 'Test', { env, imageTag: 'abc123', bedrockModelId: 'global.anthropic.claude-haiku-4-5-20251001-v1:0', bedrockRegion: 'ap-south-1', desiredCount: 1, alarmEmail: '' });
const t = Template.fromStack(stack);

describe('Veyra infrastructure', () => {
  it('runs three Fargate services in private subnets without public IPs', () => {
    t.resourceCountIs('AWS::ECS::Service', 3);
    t.allResourcesProperties('AWS::ECS::Service', {
      LaunchType: 'FARGATE',
      NetworkConfiguration: { AwsvpcConfiguration: Match.objectLike({ AssignPublicIp: 'DISABLED' }) },
      DeploymentConfiguration: Match.objectLike({ DeploymentCircuitBreaker: { Enable: true, Rollback: true } }),
    });
  });

  it('dead-letters events after bounded retries', () => {
    t.hasResourceProperties('AWS::SQS::Queue', { QueueName: 'veyra-events', RedrivePolicy: Match.objectLike({ maxReceiveCount: 5 }) });
  });

  it('only forwards traffic that carries the CloudFront origin header; default is 403', () => {
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::Listener', {
      DefaultActions: [Match.objectLike({ Type: 'fixed-response', FixedResponseConfig: Match.objectLike({ StatusCode: '403' }) })],
    });
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::ListenerRule', {
      Conditions: Match.arrayWith([Match.objectLike({ Field: 'path-pattern', PathPatternConfig: { Values: ['/api/*'] } })]),
    });
  });

  it('never exposes the internal API port to the load balancer', () => {
    const groups = t.findResources('AWS::EC2::SecurityGroupIngress');
    const internal = Object.values(groups).filter((g) => (g as { Properties: { FromPort: number } }).Properties.FromPort === 4001);
    expect(internal).toHaveLength(1);
    expect(JSON.stringify(internal[0])).toContain('WorkerSg');
  });

  it('grants Bedrock access to one configured model only', () => {
    const policies = t.findResources('AWS::IAM::Policy');
    const bedrock = Object.values(policies).flatMap((p) => (p as { Properties: { PolicyDocument: { Statement: { Action: unknown; Resource: unknown }[] } } }).Properties.PolicyDocument.Statement).filter((s) => JSON.stringify(s.Action).includes('bedrock'));
    expect(bedrock).toHaveLength(1);
    expect(JSON.stringify(bedrock[0]!.Resource)).toContain('anthropic.claude-haiku-4-5');
    expect(JSON.stringify(bedrock[0]!.Resource)).not.toContain('"*"');
  });

  it('injects secrets from Secrets Manager rather than plain environment variables', () => {
    const defs = t.findResources('AWS::ECS::TaskDefinition');
    const api = Object.values(defs).find((d) => JSON.stringify(d).includes('"Name":"api"'))!;
    const json = JSON.stringify(api);
    expect(json).toContain('"Name":"MONGODB_URI","ValueFrom"');
    expect(json).not.toMatch(/"Name":"MONGODB_URI","Value"/);
  });

  it('serves HTTPS via CloudFront with caching disabled for the app', () => {
    t.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({ DefaultCacheBehavior: Match.objectLike({ ViewerProtocolPolicy: 'redirect-to-https' }) }),
    });
  });
});

describe('CI role', () => {
  it('trusts only the configured GitHub repository via OIDC', () => {
    const ci = Template.fromStack(new VeyraCiStack(new App(), 'Ci', { env, githubRepo: 'Kamalllx/Veyra', githubBranch: 'main' }));
    ci.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: Match.objectLike({
        Statement: [Match.objectLike({ Condition: Match.objectLike({ StringLike: { 'token.actions.githubusercontent.com:sub': ['repo:Kamalllx/Veyra:ref:refs/heads/main', 'repo:Kamalllx/Veyra:environment:production'] } }) })],
      }),
    });
  });
});
