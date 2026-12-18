#!/usr/bin/env node
/**
 * Deploys the current commit to the Veyra lite stack (ADR 0015):
 *   1. read stack outputs  2. build production images  3. push to ECR (tag = git short SHA)
 *   4. ensure SSM parameters  5. ship compose + remote script and roll out via SSM Run Command
 *   6. smoke-test through the public URL (Caddy/Let's Encrypt or CloudFront).
 *
 *   node scripts/deploy-aws-lite.mjs [--skip-build] [--seed-if-empty|--reset-demo]
 *
 * Needs: AWS credentials (CLI), Docker, the VeyraLite stack deployed (pnpm --filter
 * @veyra/infrastructure-aws exec cdk deploy VeyraLite). No secret is printed or written to the repo.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const REGION = process.env.AWS_REGION ?? 'ap-south-1';
const STACK = 'VeyraLite';
const args = new Set(process.argv.slice(2));
const mode = args.has('--reset-demo') ? '--reset-demo' : args.has('--seed-if-empty') ? '--seed-if-empty' : '';
const env = { ...process.env, MSYS_NO_PATHCONV: '1', AWS_PAGER: '' };

const run = (cmd, argv, opts = {}) => execFileSync(cmd, argv, { encoding: 'utf8', env, stdio: ['pipe', 'pipe', 'inherit'], ...opts }).trim();
const aws = (...argv) => run('aws', [...argv, '--region', REGION]);
const step = (msg) => console.log(`\n▸ ${msg}`);

step('Reading stack outputs');
const outputs = Object.fromEntries(JSON.parse(aws('cloudformation', 'describe-stacks', '--stack-name', STACK, '--query', 'Stacks[0].Outputs', '--output', 'json')).map((o) => [o.OutputKey, o.OutputValue]));
const { Registry: registry, InstanceId: instanceId, Url: url } = outputs;
const tag = run('git', ['rev-parse', '--short=12', 'HEAD']) + (run('git', ['status', '--porcelain']) ? '-dirty' : '');
console.log(`  url ${url}\n  instance ${instanceId}\n  tag ${tag}`);

if (!args.has('--skip-build')) {
  step('Building production images');
  const r = spawnSync('docker', ['compose', 'build', 'api', 'worker', 'web'], { stdio: 'inherit', env });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

step('Pushing images to ECR');
const password = aws('ecr', 'get-login-password');
run('docker', ['login', '--username', 'AWS', '--password-stdin', registry], { input: password });
for (const svc of ['api', 'worker', 'web']) {
  const target = `${registry}/veyra-lite/${svc}:${tag}`;
  run('docker', ['tag', `veyra-${svc}:local`, target]);
  const r = spawnSync('docker', ['push', '--quiet', target], { stdio: 'inherit', env });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

step('Ensuring runtime parameters');
const ensure = (name, value, secure) => {
  try {
    aws('ssm', 'get-parameter', '--name', name, '--query', 'Parameter.Name', '--output', 'text');
  } catch {
    aws('ssm', 'put-parameter', '--name', name, '--type', secure ? 'SecureString' : 'String', '--value', value);
    console.log(`  created ${name}`);
  }
};
ensure('/veyra/lite/internal-token', randomBytes(32).toString('hex'), true);
ensure('/veyra/lite/ai-provider', 'groq', false);
ensure('/veyra/lite/demo-password', 'Veyra@Demo2026', true);
try {
  aws('ssm', 'get-parameter', '--name', '/veyra/groq-api-key', '--query', 'Parameter.Name', '--output', 'text');
} catch {
  console.warn('  /veyra/groq-api-key is missing — the copilot will report that no provider is configured');
}

step('Rolling out on the host (SSM Run Command)');
const b64 = (p) => readFileSync(new URL(`../deploy/aws-lite/${p}`, import.meta.url)).toString('base64');
const commands = [
  'set -euo pipefail',
  'test -f /opt/veyra/.bootstrapped || { echo "host bootstrap not finished yet"; exit 75; }',
  `echo ${b64('compose.yml')} | base64 -d > /opt/veyra/compose.yml`,
  `echo ${b64('remote-deploy.sh')} | base64 -d > /opt/veyra/remote-deploy.sh`,
  'chmod 700 /opt/veyra/remote-deploy.sh',
  `/opt/veyra/remote-deploy.sh ${tag} ${mode}`,
];
const commandId = aws('ssm', 'send-command', '--instance-ids', instanceId, '--document-name', 'AWS-RunShellScript', '--comment', `veyra deploy ${tag}`, '--timeout-seconds', '900', '--parameters', JSON.stringify({ commands, executionTimeout: ['900'] }), '--query', 'Command.CommandId', '--output', 'text');
let status = 'Pending';
let invocation;
for (let i = 0; i < 180 && ['Pending', 'InProgress', 'Delayed'].includes(status); i++) {
  await new Promise((r) => setTimeout(r, 5000));
  try {
    invocation = JSON.parse(aws('ssm', 'get-command-invocation', '--command-id', commandId, '--instance-id', instanceId, '--output', 'json'));
    status = invocation.Status;
  } catch {
    /* invocation not registered yet */
  }
}
console.log((invocation?.StandardOutputContent ?? '').trim());
if (status !== 'Success') {
  console.error((invocation?.StandardErrorContent ?? '').trim().slice(-3000));
  console.error(`Rollout ${status}`);
  process.exit(1);
}

step('Smoke test through the public URL');
async function smoke() {
  for (let i = 0; i < 30; i++) {
    try {
      const health = await fetch(`${url}/api/health/ready`);
      const login = await fetch(`${url}/login`);
      if (health.ok && login.ok) {
        console.log(`  ${url}/api/health/ready → ${health.status} · /login → ${login.status}`);
        return true;
      }
    } catch {
      /* TLS certificate or edge not ready yet */
    }
    await new Promise((r) => setTimeout(r, 10_000));
  }
  return false;
}
if (await smoke()) console.log(`
✓ Deployed ${tag} → ${url}`);
else {
  console.error('Smoke test failed');
  process.exitCode = 1;
}
