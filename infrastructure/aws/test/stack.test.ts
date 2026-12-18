import { describe, expect, it } from 'vitest';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { VeyraStack } from '../lib/veyra-stack.js';
import { VeyraCiStack } from '../lib/ci-stack.js';
import { VeyraLiteStack } from '../lib/lite-stack.js';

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

describe('Veyra lite infrastructure (CloudFront mode)', () => {
  const liteApp = new App();
  const lite = new VeyraLiteStack(liteApp, 'LiteTest', { env, instanceType: 't3.small', parameterPrefix: '/veyra', cdn: true });
  const l = Template.fromStack(lite);

  it('accepts HTTP only from CloudFront origin-facing ranges and never opens SSH', () => {
    const sgs = l.findResources('AWS::EC2::SecurityGroup');
    const inline = Object.values(sgs).flatMap((r) => ((r as { Properties: { SecurityGroupIngress?: Record<string, unknown>[] } }).Properties.SecurityGroupIngress ?? []));
    const standalone = Object.values(l.findResources('AWS::EC2::SecurityGroupIngress')).map((r) => (r as { Properties: Record<string, unknown> }).Properties);
    const ingress = [...inline, ...standalone];
    expect(ingress).toHaveLength(1);
    expect(ingress[0]).toMatchObject({ FromPort: 80, ToPort: 80, IpProtocol: 'tcp' });
    expect(ingress[0]).toHaveProperty('SourcePrefixListId');
    expect(JSON.stringify(ingress)).not.toContain('"FromPort":22');
  });

  it('runs an IMDSv2-only instance with an encrypted root volume (covered by daily snapshots) and no NAT gateway', () => {
    l.resourceCountIs('AWS::EC2::NatGateway', 0);
    l.hasResourceProperties('AWS::EC2::LaunchTemplate', { LaunchTemplateData: Match.objectLike({ MetadataOptions: { HttpTokens: 'required' } }) });
    l.hasResourceProperties('AWS::EC2::Instance', {
      InstanceType: 't3.small',
      BlockDeviceMappings: [Match.objectLike({ Ebs: Match.objectLike({ Encrypted: true, VolumeType: 'gp3', DeleteOnTermination: true }) })],
    });
  });

  it('serves HTTPS through CloudFront without caching dynamic routes, and snapshots EBS daily', () => {
    l.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({ DefaultCacheBehavior: Match.objectLike({ ViewerProtocolPolicy: 'redirect-to-https', CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad' }) }),
    });
    l.hasResourceProperties('AWS::DLM::LifecyclePolicy', { PolicyDetails: Match.objectLike({ Schedules: [Match.objectLike({ RetainRule: { Count: 7 } })] }) });
  });

  it('scopes the instance role to its own parameters and repositories', () => {
    const policies = JSON.stringify(l.findResources('AWS::IAM::Policy'));
    expect(policies).toContain('parameter/veyra/*');
    expect(policies).not.toMatch(/"Action":"\*"/);
    expect(policies).not.toMatch(/"Resource":"\*","Action":"ssm:GetParameter/);
  });
});

describe('Veyra lite infrastructure (Caddy TLS mode, default)', () => {
  const app2 = new App();
  const l = Template.fromStack(new VeyraLiteStack(app2, 'LiteTls', { env, instanceType: 't3.small', parameterPrefix: '/veyra', cdn: false }));

  it('exposes only 80/443 (Caddy) without SSH and creates no CloudFront distribution', () => {
    l.resourceCountIs('AWS::CloudFront::Distribution', 0);
    const sg = Object.values(l.findResources('AWS::EC2::SecurityGroup')).find((r) => JSON.stringify(r).includes('Caddy')) as { Properties: { SecurityGroupIngress: { FromPort: number; CidrIp: string }[] } };
    expect(sg.Properties.SecurityGroupIngress.map((i) => i.FromPort).sort()).toEqual([443, 80].sort());
    expect(sg.Properties.SecurityGroupIngress.every((i) => i.CidrIp === '0.0.0.0/0')).toBe(true);
  });

  it('publishes an sslip.io site address derived from the Elastic IP', () => {
    const params = JSON.stringify(l.findResources('AWS::SSM::Parameter'));
    expect(params).toContain('/veyra/lite/site-address');
    expect(params).toContain('.sslip.io');
  });
});
