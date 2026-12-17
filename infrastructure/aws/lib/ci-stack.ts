import { CfnOutput, Duration, Stack, type StackProps } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';

export interface VeyraCiStackProps extends StackProps {
  githubRepo: string;
  githubBranch: string;
  /** Reuse an existing GitHub OIDC provider in the account instead of creating one. */
  existingOidcProviderArn?: string;
}

/**
 * GitHub Actions → AWS via OpenID Connect. No long-lived access keys exist anywhere.
 * The role can push images to the Veyra ECR repositories and assume the CDK bootstrap roles
 * (which perform the actual CloudFormation deployment), and is limited to one repository branch.
 */
export class VeyraCiStack extends Stack {
  constructor(scope: Construct, id: string, props: VeyraCiStackProps) {
    super(scope, id, props);
    const providerArn =
      props.existingOidcProviderArn ??
      (this.node.tryGetContext('veyra:existingOidcProviderArn') as string | undefined) ??
      new iam.OpenIdConnectProvider(this, 'GitHubOidc', { url: 'https://token.actions.githubusercontent.com', clientIds: ['sts.amazonaws.com'] }).openIdConnectProviderArn;

    const role = new iam.Role(this, 'DeployRole', {
      roleName: 'veyra-github-deploy',
      maxSessionDuration: Duration.hours(1),
      description: `GitHub Actions deploy role for ${props.githubRepo}@${props.githubBranch}`,
      assumedBy: new iam.WebIdentityPrincipal(providerArn, {
        StringEquals: { 'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com' },
        StringLike: { 'token.actions.githubusercontent.com:sub': [`repo:${props.githubRepo}:ref:refs/heads/${props.githubBranch}`, `repo:${props.githubRepo}:environment:production`] },
      }),
    });
    role.addToPolicy(new iam.PolicyStatement({ sid: 'EcrAuth', actions: ['ecr:GetAuthorizationToken'], resources: ['*'] }));
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'PushVeyraImages',
        actions: ['ecr:BatchCheckLayerAvailability', 'ecr:BatchGetImage', 'ecr:CompleteLayerUpload', 'ecr:InitiateLayerUpload', 'ecr:PutImage', 'ecr:UploadLayerPart', 'ecr:DescribeImages'],
        resources: [`arn:aws:ecr:${this.region}:${this.account}:repository/veyra-*`],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'AssumeCdkBootstrapRoles',
        actions: ['sts:AssumeRole'],
        resources: [`arn:aws:iam::${this.account}:role/cdk-*-${this.account}-${this.region}`],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ObserveDeployment',
        actions: ['ecs:DescribeServices', 'ecs:DescribeClusters', 'cloudformation:DescribeStacks'],
        resources: ['*'],
      }),
    );
    new CfnOutput(this, 'DeployRoleArn', { value: role.roleArn, description: 'Set as the AWS_DEPLOY_ROLE_ARN GitHub secret' });
  }
}
