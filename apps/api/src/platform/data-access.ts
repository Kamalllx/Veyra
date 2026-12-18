import { AsyncLocalStorage } from 'node:async_hooks';
import mongoose, { Types } from 'mongoose';
import type { DataAccessDto } from '@veyra/contracts';

/**
 * Captures every MongoDB operation executed inside a scope, at the driver boundary (Mongoose's
 * collection-level debug hook). Used to show copilot users exactly which collections, filters and
 * limits a tool ran — not a model's description of what it did. Scopes are isolated per async
 * context, so concurrent requests never see each other's operations.
 */
const scope = new AsyncLocalStorage<DataAccessDto[]>();
const MAX_OPS = 40;
const MAX_TEXT = 900;
const WRITE = /^(insert|update|delete|replace|findOneAndUpdate|findOneAndReplace|findOneAndDelete|bulkWrite|create)/i;
const HIDDEN_KEYS = new Set(['session', 'passwordHash', 'tokenHash', 'csrfToken']);

let installed = false;

export function installDataAccessCapture(): void {
  if (installed) return;
  installed = true;
  mongoose.set('debug', (collection: string, method: string, ...args: unknown[]) => {
    const ops = scope.getStore();
    if (!ops || ops.length >= MAX_OPS) return;
    const [query, ...rest] = args;
    const options = rest.find((r) => r && typeof r === 'object' && !Array.isArray(r));
    const renderedOptions = options ? render(options) : undefined;
    ops.push({
      collection,
      operation: method,
      query: clip(render(query)),
      ...(renderedOptions && renderedOptions !== '{}' ? { options: clip(renderedOptions) } : {}),
      write: WRITE.test(method),
    });
  });
}

export async function captureDataAccess<T>(fn: () => Promise<T>): Promise<{ value: T; dataAccess: DataAccessDto[] }> {
  const ops: DataAccessDto[] = [];
  const value = await scope.run(ops, fn);
  return { value, dataAccess: ops };
}

const clip = (s: string) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s);

/** JSON-like rendering that keeps Mongo types readable and never walks sessions or secrets. */
export function render(value: unknown, depth = 0): string {
  if (value === null || value === undefined) return String(value);
  if (value instanceof Types.ObjectId) return `ObjectId("${value.toString()}")`;
  if (value instanceof Date) return `ISODate("${value.toISOString()}")`;
  if (value instanceof RegExp) return `/${value.source.slice(0, 60)}/${value.flags}`;
  if (typeof value === 'string') return JSON.stringify(value.length > 80 ? `${value.slice(0, 80)}…` : value);
  if (typeof value !== 'object') return String(value);
  if (depth > 12) return '…';
  if (Array.isArray(value)) {
    const items = value.slice(0, 12).map((v) => render(v, depth + 1));
    return `[${items.join(', ')}${value.length > 12 ? `, …${value.length - 12} more` : ''}]`;
  }
  if (typeof (value as { toHexString?: unknown }).toHexString === 'function') {
    return `ObjectId("${(value as { toHexString: () => string }).toHexString()}")`;
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([k, v]) => !HIDDEN_KEYS.has(k) && v !== undefined && typeof v !== 'function');
  return `{${entries
    .slice(0, 20)
    .map(([k, v]) => `${k}: ${render(v, depth + 1)}`)
    .join(', ')}${entries.length > 20 ? ', …' : ''}}`;
}
