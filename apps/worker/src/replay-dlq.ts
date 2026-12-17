import { DeleteMessageCommand, ReceiveMessageCommand, SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { loadWorkerConfig } from './config.js';

/**
 * Moves messages from the dead-letter queue back to the main queue after the root cause has been
 * fixed. Consumers are idempotent, so replaying an already-applied event is harmless.
 *   pnpm --filter @veyra/worker replay-dlq -- --max 100
 */
async function main(): Promise<void> {
  const config = loadWorkerConfig();
  if (!config.SQS_QUEUE_URL || !config.SQS_DLQ_URL) throw new Error('SQS_QUEUE_URL and SQS_DLQ_URL are required');
  const maxArg = process.argv.indexOf('--max');
  const max = maxArg > -1 ? Number(process.argv[maxArg + 1]) : 100;
  const sqs = new SQSClient({ region: config.AWS_REGION });
  let moved = 0;
  while (moved < max) {
    const res = await sqs.send(new ReceiveMessageCommand({ QueueUrl: config.SQS_DLQ_URL, MaxNumberOfMessages: Math.min(10, max - moved), WaitTimeSeconds: 2, MessageAttributeNames: ['All'] }));
    const messages = res.Messages ?? [];
    if (messages.length === 0) break;
    for (const m of messages) {
      await sqs.send(new SendMessageCommand({ QueueUrl: config.SQS_QUEUE_URL, MessageBody: m.Body!, MessageAttributes: m.MessageAttributes }));
      await sqs.send(new DeleteMessageCommand({ QueueUrl: config.SQS_DLQ_URL, ReceiptHandle: m.ReceiptHandle! }));
      moved += 1;
    }
  }
  console.log(`Replayed ${moved} message(s) from the DLQ`);
}

main().catch((err: unknown) => {
  console.error((err as Error).message);
  process.exit(1);
});
