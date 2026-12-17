import { CfnOutput, Duration, RemovalPolicy, SecretValue, Stack, type StackProps } from 'aws-cdk-lib';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import type { Construct } from 'constructs';

export interface VeyraStackProps extends StackProps {
  imageTag: string;
  bedrockModelId: string;
  bedrockRegion: string;
  desiredCount: number;
  alarmEmail: string;
}

const ORIGIN_HEADER = 'X-Veyra-Origin-Verify';

/**
 * Production-oriented Veyra topology:
 *   CloudFront (HTTPS, *.cloudfront.net) → ALB (only accepts requests carrying a secret origin header)
 *     /api/* → Express API (Fargate)      everything else → Next.js web (Fargate)
 *   Worker (Fargate) → API private listener :4001 via Cloud Map (never routed by the ALB)
 *   Worker ↔ SQS queue (+ dead-letter queue); API → Amazon Bedrock (scoped to one model)
 *   MongoDB Atlas on AWS is provisioned separately; its URI lives in Secrets Manager.
 */
export class VeyraStack extends Stack {
  constructor(scope: Construct, id: string, props: VeyraStackProps) {
    super(scope, id, props);

    // ------------------------------------------------------------ network
    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 1, // cost trade-off for a demo; use one per AZ for production HA
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'app', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 22 },
      ],
    });

    // ------------------------------------------------------------ images
    const repo = (name: string) =>
      new ecr.Repository(this, `${name}Repo`, {
        repositoryName: `veyra-${name.toLowerCase()}`,
        imageScanOnPush: true,
        imageTagMutability: ecr.TagMutability.MUTABLE,
        lifecycleRules: [{ maxImageCount: 25, description: 'Keep recent images for rollback' }],
        removalPolicy: RemovalPolicy.RETAIN,
      });
    const apiRepo = repo('Api');
    const webRepo = repo('Web');
    const workerRepo = repo('Worker');

    // ------------------------------------------------------------ secrets
    const mongoUri = new secretsmanager.Secret(this, 'MongoUri', {
      secretName: 'veyra/mongodb-uri',
      description: 'MongoDB Atlas (on AWS) SRV connection string. Replace the placeholder after deploy.',
      secretStringValue: SecretValue.unsafePlainText('mongodb+srv://REPLACE_WITH_ATLAS_URI'),
    });
    const internalToken = new secretsmanager.Secret(this, 'InternalToken', {
      secretName: 'veyra/internal-service-token',
      description: 'Bearer token for worker → API private calls',
      generateSecretString: { passwordLength: 48, excludePunctuation: true },
    });
    const originVerify = new secretsmanager.Secret(this, 'OriginVerify', {
      secretName: 'veyra/origin-verify',
      description: 'Shared secret header CloudFront adds so the ALB rejects direct traffic',
      generateSecretString: { passwordLength: 40, excludePunctuation: true },
    });
    const seedPassword = new secretsmanager.Secret(this, 'SeedPassword', {
      secretName: 'veyra/demo-password',
      description: 'Password for synthetic demo accounts (rotate after review)',
      generateSecretString: { passwordLength: 20, excludePunctuation: true, includeSpace: false, requireEachIncludedType: true },
    });

    // ------------------------------------------------------------ events
    const dlq = new sqs.Queue(this, 'EventsDlq', {
      queueName: 'veyra-events-dlq',
      retentionPeriod: Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });
    const queue = new sqs.Queue(this, 'EventsQueue', {
      queueName: 'veyra-events',
      visibilityTimeout: Duration.seconds(90),
      retentionPeriod: Duration.days(4),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      deadLetterQueue: { queue: dlq, maxReceiveCount: 5 },
    });

    // ------------------------------------------------------------ compute
    const cluster = new ecs.Cluster(this, 'Cluster', {
      vpc,
      clusterName: 'veyra',
      containerInsightsV2: ecs.ContainerInsights.ENABLED,
      defaultCloudMapNamespace: { name: 'veyra.local', useForServiceConnect: false },
    });

    const albSg = new ec2.SecurityGroup(this, 'AlbSg', { vpc, description: 'Public ALB (requests without the CloudFront origin header get 403)' });
    albSg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80), 'CloudFront to ALB');
    const webSg = new ec2.SecurityGroup(this, 'WebSg', { vpc, description: 'Next.js tasks' });
    const apiSg = new ec2.SecurityGroup(this, 'ApiSg', { vpc, description: 'API tasks' });
    const workerSg = new ec2.SecurityGroup(this, 'WorkerSg', { vpc, description: 'Worker tasks (no ingress)' });
    webSg.addIngressRule(albSg, ec2.Port.tcp(3000), 'ALB to web');
    apiSg.addIngressRule(albSg, ec2.Port.tcp(4000), 'ALB to public API');
    apiSg.addIngressRule(workerSg, ec2.Port.tcp(4001), 'Worker to private internal API only');

    const logGroup = (name: string) =>
      new logs.LogGroup(this, `${name}Logs`, { logGroupName: `/veyra/${name.toLowerCase()}`, retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY });
    const apiLogs = logGroup('Api');
    const webLogs = logGroup('Web');
    const workerLogs = logGroup('Worker');

    const alb = new elbv2.ApplicationLoadBalancer(this, 'Alb', { vpc, internetFacing: true, securityGroup: albSg, idleTimeout: Duration.seconds(120) });

    const distribution = new cloudfront.Distribution(this, 'Cdn', {
      comment: 'Veyra HTTPS front door',
      defaultBehavior: {
        origin: new origins.LoadBalancerV2Origin(alb, {
          protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
          readTimeout: Duration.seconds(60),
          keepaliveTimeout: Duration.seconds(60),
          customHeaders: { [ORIGIN_HEADER]: originVerify.secretValue.unsafeUnwrap() },
        }),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
        originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER,
        compress: true,
      },
      additionalBehaviors: {
        '/_next/static/*': {
          origin: new origins.LoadBalancerV2Origin(alb, {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
            customHeaders: { [ORIGIN_HEADER]: originVerify.secretValue.unsafeUnwrap() },
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        },
      },
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
    });
    const publicUrl = `https://${distribution.distributionDomainName}`;

    // Task definitions -------------------------------------------------------------
    const apiTask = new ecs.FargateTaskDefinition(this, 'ApiTask', { cpu: 512, memoryLimitMiB: 1024, runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.X86_64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX } });
    const baseModel = props.bedrockModelId.replace(/^(global|us|eu|apac|jp|au|ca)\./, '');
    apiTask.taskRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'InvokeConfiguredBedrockModelOnly',
        actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        resources: [
          `arn:aws:bedrock:${props.bedrockRegion}:${this.account}:inference-profile/${props.bedrockModelId}`,
          `arn:aws:bedrock:*::foundation-model/${baseModel}`,
        ],
      }),
    );
    apiTask.addContainer('api', {
      image: ecs.ContainerImage.fromEcrRepository(apiRepo, props.imageTag),
      logging: ecs.LogDrivers.awsLogs({ logGroup: apiLogs, streamPrefix: 'api' }),
      portMappings: [{ containerPort: 4000, name: 'public' }, { containerPort: 4001, name: 'internal' }],
      environment: {
        NODE_ENV: 'production',
        PORT: '4000',
        INTERNAL_PORT: '4001',
        COOKIE_SECURE: 'true',
        TRUST_PROXY: '2',
        ALLOWED_ORIGINS: publicUrl,
        AI_PROVIDER: 'bedrock',
        AWS_REGION: this.region,
        BEDROCK_REGION: props.bedrockRegion,
        BEDROCK_MODEL_ID: props.bedrockModelId,
        EVENT_DELIVERY: 'sqs',
        LIVE_EVENTS: 'change-stream',
        LOG_LEVEL: 'info',
      },
      secrets: {
        MONGODB_URI: ecs.Secret.fromSecretsManager(mongoUri),
        INTERNAL_SERVICE_TOKEN: ecs.Secret.fromSecretsManager(internalToken),
        SEED_DEMO_PASSWORD: ecs.Secret.fromSecretsManager(seedPassword),
      },
      healthCheck: {
        command: ['CMD', 'node', '-e', "fetch('http://127.0.0.1:4000/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"],
        interval: Duration.seconds(15),
        startPeriod: Duration.seconds(30),
      },
    });

    const webTask = new ecs.FargateTaskDefinition(this, 'WebTask', { cpu: 256, memoryLimitMiB: 512 });
    webTask.addContainer('web', {
      image: ecs.ContainerImage.fromEcrRepository(webRepo, props.imageTag),
      logging: ecs.LogDrivers.awsLogs({ logGroup: webLogs, streamPrefix: 'web' }),
      portMappings: [{ containerPort: 3000 }],
      environment: { NODE_ENV: 'production', PORT: '3000', HOSTNAME: '0.0.0.0' },
    });

    const workerTask = new ecs.FargateTaskDefinition(this, 'WorkerTask', { cpu: 256, memoryLimitMiB: 512 });
    queue.grantSendMessages(workerTask.taskRole);
    queue.grantConsumeMessages(workerTask.taskRole);
    dlq.grantConsumeMessages(workerTask.taskRole);
    dlq.grantSendMessages(workerTask.taskRole);
    workerTask.addContainer('worker', {
      image: ecs.ContainerImage.fromEcrRepository(workerRepo, props.imageTag),
      logging: ecs.LogDrivers.awsLogs({ logGroup: workerLogs, streamPrefix: 'worker' }),
      environment: {
        NODE_ENV: 'production',
        API_INTERNAL_URL: 'http://api.veyra.local:4001',
        EVENT_DELIVERY: 'sqs',
        SQS_QUEUE_URL: queue.queueUrl,
        SQS_DLQ_URL: dlq.queueUrl,
        AWS_REGION: this.region,
        LOG_LEVEL: 'info',
      },
      secrets: { INTERNAL_SERVICE_TOKEN: ecs.Secret.fromSecretsManager(internalToken) },
      healthCheck: {
        command: ['CMD', 'node', '-e', "fetch('http://127.0.0.1:4002/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"],
        interval: Duration.seconds(30),
        startPeriod: Duration.seconds(30),
      },
    });

    const privateSubnets = { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS };
    const service = (sid: string, taskDefinition: ecs.FargateTaskDefinition, sg: ec2.SecurityGroup, cloudMapName?: string) =>
      new ecs.FargateService(this, sid, {
        cluster,
        taskDefinition,
        desiredCount: props.desiredCount,
        securityGroups: [sg],
        vpcSubnets: privateSubnets,
        assignPublicIp: false,
        circuitBreaker: { enable: true, rollback: true },
        minHealthyPercent: 100,
        maxHealthyPercent: 200,
        enableExecuteCommand: false,
        ...(cloudMapName ? { cloudMapOptions: { name: cloudMapName, dnsTtl: Duration.seconds(10) } } : {}),
      });
    const apiService = service('ApiService', apiTask, apiSg, 'api');
    const webService = service('WebService', webTask, webSg);
    const workerService = service('WorkerService', workerTask, workerSg);

    // Routing: only requests carrying CloudFront's secret header are served. /internal is never routed.
    const listener = alb.addListener('Http', {
      port: 80,
      open: true,
      defaultAction: elbv2.ListenerAction.fixedResponse(403, { contentType: 'text/plain', messageBody: 'Forbidden' }),
    });
    const fromCdn = elbv2.ListenerCondition.httpHeader(ORIGIN_HEADER, [originVerify.secretValue.unsafeUnwrap()]);
    const apiTg = new elbv2.ApplicationTargetGroup(this, 'ApiTg', {
      vpc,
      port: 4000,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [apiService.loadBalancerTarget({ containerName: 'api', containerPort: 4000 })],
      healthCheck: { path: '/health/live', healthyHttpCodes: '200', interval: Duration.seconds(15) },
      deregistrationDelay: Duration.seconds(20),
    });
    const webTg = new elbv2.ApplicationTargetGroup(this, 'WebTg', {
      vpc,
      port: 3000,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [webService],
      healthCheck: { path: '/login', healthyHttpCodes: '200', interval: Duration.seconds(20) },
      deregistrationDelay: Duration.seconds(20),
    });
    listener.addAction('Api', { priority: 10, conditions: [fromCdn, elbv2.ListenerCondition.pathPatterns(['/api/*'])], action: elbv2.ListenerAction.forward([apiTg]) });
    listener.addAction('Web', { priority: 20, conditions: [fromCdn], action: elbv2.ListenerAction.forward([webTg]) });

    // ------------------------------------------------------------ alarms
    const topic = new sns.Topic(this, 'Alarms', { displayName: 'Veyra alarms' });
    if (props.alarmEmail) topic.addSubscription(new subs.EmailSubscription(props.alarmEmail));
    const alarm = (aid: string, metric: cloudwatch.IMetric, threshold: number, description: string, periods = 1) => {
      const a = new cloudwatch.Alarm(this, aid, {
        metric,
        threshold,
        evaluationPeriods: periods,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
        alarmDescription: description,
      });
      a.addAlarmAction(new cwActions.SnsAction(topic));
      return a;
    };
    alarm('Api5xx', apiTg.metrics.httpCodeTarget(elbv2.HttpCodeTarget.TARGET_5XX_COUNT, { period: Duration.minutes(5) }), 10, 'API returned ≥10 5xx responses in 5 minutes');
    alarm('ApiUnhealthy', apiTg.metrics.unhealthyHostCount({ period: Duration.minutes(1) }), 1, 'API targets unhealthy', 3);
    alarm('DlqNotEmpty', dlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5) }), 1, 'Events were dead-lettered; investigate and replay');
    alarm('QueueBacklog', queue.metricApproximateAgeOfOldestMessage({ period: Duration.minutes(5) }), 300, 'Oldest event waiting > 5 minutes (worker down or slow)');
    const errorFilter = new logs.MetricFilter(this, 'ApiErrorFilter', {
      logGroup: apiLogs,
      filterPattern: logs.FilterPattern.numberValue('$.level', '>=', 50),
      metricNamespace: 'Veyra',
      metricName: 'ApiErrorLogs',
      metricValue: '1',
    });
    alarm('ApiErrorLogs', errorFilter.metric({ period: Duration.minutes(5), statistic: 'Sum' }), 20, 'API logged ≥20 errors in 5 minutes');
    const aiFailures = new logs.MetricFilter(this, 'AiFailureFilter', {
      logGroup: apiLogs,
      filterPattern: logs.FilterPattern.all(logs.FilterPattern.stringValue('$.msg', '=', 'AI run finished'), logs.FilterPattern.stringValue('$.status', '=', 'FAILED')),
      metricNamespace: 'Veyra',
      metricName: 'AiRunFailures',
      metricValue: '1',
    });
    alarm('AiFailures', aiFailures.metric({ period: Duration.minutes(15), statistic: 'Sum' }), 5, 'AI runs failing (provider access, throttling or model issues)');

    // ------------------------------------------------------------ outputs
    new CfnOutput(this, 'Url', { value: publicUrl, description: 'Public HTTPS URL (CloudFront)' });
    new CfnOutput(this, 'AlbDns', { value: alb.loadBalancerDnsName, description: 'ALB (rejects requests without the CloudFront header)' });
    new CfnOutput(this, 'ApiRepoUri', { value: apiRepo.repositoryUri });
    new CfnOutput(this, 'WebRepoUri', { value: webRepo.repositoryUri });
    new CfnOutput(this, 'WorkerRepoUri', { value: workerRepo.repositoryUri });
    new CfnOutput(this, 'QueueUrl', { value: queue.queueUrl });
    new CfnOutput(this, 'DlqUrl', { value: dlq.queueUrl });
    new CfnOutput(this, 'ClusterName', { value: cluster.clusterName });
    new CfnOutput(this, 'ApiServiceName', { value: apiService.serviceName });
    new CfnOutput(this, 'WebServiceName', { value: webService.serviceName });
    new CfnOutput(this, 'WorkerServiceName', { value: workerService.serviceName });
    new CfnOutput(this, 'MongoSecretArn', { value: mongoUri.secretArn, description: 'Put the Atlas connection string here' });
    new CfnOutput(this, 'NatEgressNote', { value: 'Allowlist the NAT gateway Elastic IP in MongoDB Atlas network access' });
  }
}
