import { CfnOutput, Duration, Fn, RemovalPolicy, Stack, Tags, type StackProps } from 'aws-cdk-lib';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as dlm from 'aws-cdk-lib/aws-dlm';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';

export interface VeyraLiteStackProps extends StackProps {
  instanceType: string;
  /** SSM parameter path prefix holding runtime configuration and SecureString secrets. */
  parameterPrefix: string;
  /**
   * true: CloudFront terminates TLS on its default domain and the host only accepts CloudFront.
   * false: Caddy on the host terminates TLS with an automatic Let's Encrypt certificate for an
   * sslip.io name derived from the Elastic IP (used while the account cannot create CloudFront).
   */
  cdn: boolean;
}

const COMPOSE_VERSION = 'v2.40.3';

/**
 * Cost-minimal production topology for small deployments (ADR 0015): a single EC2 instance runs
 * the same production images as the Fargate stack (web, api, worker), a MongoDB replica set on
 * encrypted EBS, and Caddy. TLS is terminated either by CloudFront (cdn=true; the host then only
 * accepts CloudFront's origin-facing ranges) or by Caddy with Let's Encrypt (cdn=false).
 * The instance has no SSH: administration is through SSM Session Manager / Run Command. Images come
 * from private ECR, secrets from SSM SecureString parameters, logs go to CloudWatch, and EBS is
 * snapshotted daily.
 */
export class VeyraLiteStack extends Stack {
  constructor(scope: Construct, id: string, props: VeyraLiteStackProps) {
    super(scope, id, props);
    Tags.of(this).add('app', 'veyra');
    Tags.of(this).add('stack', 'veyra-lite');

    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 1,
      natGateways: 0,
      subnetConfiguration: [{ name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 }],
      restrictDefaultSecurityGroup: true,
    });

    const repos = Object.fromEntries(
      (['api', 'web', 'worker'] as const).map((name) => [
        name,
        new ecr.Repository(this, `Repo-${name}`, {
          repositoryName: `veyra-lite/${name}`,
          imageScanOnPush: true,
          removalPolicy: RemovalPolicy.DESTROY,
          emptyOnDelete: true,
          lifecycleRules: [
            { maxImageCount: 4, description: 'Keep the last few deployments for rollback' },
          ],
        }),
      ]),
    ) as Record<'api' | 'web' | 'worker', ecr.Repository>;

    const logGroup = new logs.LogGroup(this, 'Logs', {
      logGroupName: '/veyra/lite',
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const sg = new ec2.SecurityGroup(this, 'InstanceSg', {
      vpc,
      description: props.cdn
        ? 'Veyra lite: HTTP from CloudFront only; no SSH'
        : 'Veyra lite: HTTP/HTTPS to Caddy; no SSH',
      allowAllOutbound: true,
    });
    if (props.cdn) {
      const cloudFrontRanges = ec2.PrefixList.fromLookup(this, 'CloudFrontOriginFacing', {
        prefixListName: 'com.amazonaws.global.cloudfront.origin-facing',
      });
      sg.addIngressRule(
        ec2.Peer.prefixList(cloudFrontRanges.prefixListId),
        ec2.Port.tcp(80),
        'CloudFront origin-facing ranges',
      );
    } else {
      sg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS (Caddy)');
      sg.addIngressRule(
        ec2.Peer.anyIpv4(),
        ec2.Port.tcp(80),
        'HTTP redirect to HTTPS and ACME HTTP-01 challenge',
      );
    }

    const role = new iam.Role(this, 'InstanceRole', {
      assumedBy: new iam.ServicePrincipal('ec2.amazonaws.com'),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonSSMManagedInstanceCore')],
    });
    for (const r of Object.values(repos)) r.grantPull(role);
    logGroup.grantWrite(role);
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['ssm:GetParameter', 'ssm:GetParameters', 'ssm:GetParametersByPath'],
        resources: [
          `arn:aws:ssm:${this.region}:${this.account}:parameter${props.parameterPrefix}`,
          `arn:aws:ssm:${this.region}:${this.account}:parameter${props.parameterPrefix}/*`,
        ],
      }),
    );

    const userData = ec2.UserData.forLinux();
    userData.addCommands(
      'set -euxo pipefail',
      'dnf install -y docker',
      'mkdir -p /usr/local/lib/docker/cli-plugins',
      `curl -fsSL https://github.com/docker/compose/releases/download/${COMPOSE_VERSION}/docker-compose-linux-x86_64 -o /usr/local/lib/docker/cli-plugins/docker-compose`,
      'chmod +x /usr/local/lib/docker/cli-plugins/docker-compose',
      'systemctl enable --now docker',
      // 2 GB swap absorbs short memory spikes (image pulls, Node startup) on a 2 GB instance.
      'if [ ! -f /swapfile ]; then dd if=/dev/zero of=/swapfile bs=1M count=2048 && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo "/swapfile swap swap defaults 0 0" >> /etc/fstab; fi',
      'mkdir -p /opt/veyra',
      'echo ready > /opt/veyra/.bootstrapped',
    );

    const instance = new ec2.Instance(this, 'Host', {
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      instanceType: new ec2.InstanceType(props.instanceType),
      machineImage: ec2.MachineImage.latestAmazonLinux2023(),
      securityGroup: sg,
      role,
      userData,
      requireImdsv2: true,
      ssmSessionPermissions: true,
      blockDevices: [
        {
          deviceName: '/dev/xvda',
          volume: ec2.BlockDeviceVolume.ebs(30, {
            volumeType: ec2.EbsDeviceVolumeType.GP3,
            encrypted: true,
            deleteOnTermination: true,
          }),
        },
      ],
    });
    Tags.of(instance).add('Name', 'veyra-lite');
    Tags.of(instance).add('veyra-backup', 'daily');

    const eip = new ec2.CfnEIP(this, 'Eip', {
      domain: 'vpc',
      instanceId: instance.instanceId,
      tags: [{ key: 'Name', value: 'veyra-lite' }],
    });
    // CloudFront needs a host name: the EIP's public DNS name is ec2-a-b-c-d.<region>.compute.amazonaws.com.
    const originHost = Fn.join('', [
      'ec2-',
      Fn.join('-', Fn.split('.', eip.attrPublicIp)),
      `.${this.region}.compute.amazonaws.com`,
    ]);

    const dlmRole = new iam.Role(this, 'SnapshotRole', {
      assumedBy: new iam.ServicePrincipal('dlm.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName(
          'service-role/AWSDataLifecycleManagerServiceRole',
        ),
      ],
    });
    new dlm.CfnLifecyclePolicy(this, 'DailySnapshots', {
      description: 'Veyra lite daily EBS snapshots - keep 7',
      state: 'ENABLED',
      executionRoleArn: dlmRole.roleArn,
      policyDetails: {
        resourceTypes: ['INSTANCE'],
        targetTags: [{ key: 'veyra-backup', value: 'daily' }],
        schedules: [
          {
            name: 'daily',
            createRule: { interval: 24, intervalUnit: 'HOURS', times: ['20:30'] },
            retainRule: { count: 7 },
            copyTags: true,
          },
        ],
      },
    });

    let publicUrl: string;
    if (!props.cdn) {
      const sslipHost = Fn.join('', [
        'veyra-',
        Fn.join('-', Fn.split('.', eip.attrPublicIp)),
        '.sslip.io',
      ]);
      publicUrl = Fn.join('', ['https://', sslipHost]);
      new ssm.StringParameter(this, 'SiteAddressParam', {
        parameterName: `${props.parameterPrefix}/lite/site-address`,
        stringValue: sslipHost,
      });
    } else {
      const origin = new origins.HttpOrigin(originHost, {
        protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
        httpPort: 80,
        readTimeout: Duration.seconds(60),
        keepaliveTimeout: Duration.seconds(60),
      });
      const distribution = new cloudfront.Distribution(this, 'Cdn', {
        comment: 'Veyra lite',
        priceClass: cloudfront.PriceClass.PRICE_CLASS_200,
        httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
        defaultBehavior: {
          origin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER,
          compress: true,
          responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        },
        additionalBehaviors: {
          // Content-hashed build assets are immutable: cache them at the edge.
          '/_next/static/*': {
            origin,
            viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
            cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
            compress: true,
          },
        },
      });

      publicUrl = `https://${distribution.distributionDomainName}`;
      new ssm.StringParameter(this, 'SiteAddressParam', {
        parameterName: `${props.parameterPrefix}/lite/site-address`,
        stringValue: ':80',
      });
      new CfnOutput(this, 'DistributionId', { value: distribution.distributionId });
    }
    new ssm.StringParameter(this, 'PublicUrlParam', {
      parameterName: `${props.parameterPrefix}/lite/public-url`,
      stringValue: publicUrl,
    });
    new ssm.StringParameter(this, 'RegistryParam', {
      parameterName: `${props.parameterPrefix}/lite/registry`,
      stringValue: `${this.account}.dkr.ecr.${this.region}.amazonaws.com`,
    });
    new ssm.StringParameter(this, 'LogGroupParam', {
      parameterName: `${props.parameterPrefix}/lite/log-group`,
      stringValue: logGroup.logGroupName,
    });

    new CfnOutput(this, 'Url', { value: publicUrl });
    new CfnOutput(this, 'InstanceId', { value: instance.instanceId });
    new CfnOutput(this, 'OriginHost', { value: originHost });
    new CfnOutput(this, 'Registry', {
      value: `${this.account}.dkr.ecr.${this.region}.amazonaws.com`,
    });
  }
}
