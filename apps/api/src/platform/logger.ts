import pino, { type Logger } from 'pino';

/** Keys whose values must never reach logs. */
export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.tokenHash',
  '*.csrfToken',
  'password',
  'token',
];

export function createLogger(level: string, pretty = false): Logger {
  return pino({
    level,
    base: { service: 'veyra-api' },
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    timestamp: pino.stdTimeFunctions.isoTime,
    ...(pretty
      ? { transport: { target: 'pino-pretty', options: { singleLine: true, translateTime: 'HH:MM:ss' } } }
      : {}),
  });
}

export let logger: Logger = createLogger(process.env.LOG_LEVEL ?? 'info');

export function setLogger(l: Logger): void {
  logger = l;
}
