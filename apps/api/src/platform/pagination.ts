import { Types } from 'mongoose';
import { AppError } from './errors.js';

/**
 * Opaque keyset cursor over (sortValue, _id). Stable under concurrent inserts — unlike skip/offset —
 * and served by compound indexes ending in _id.
 */
export interface CursorPosition {
  v: string | number | null;
  id: string;
}

export function encodeCursor(pos: CursorPosition): string {
  return Buffer.from(JSON.stringify(pos)).toString('base64url');
}

export function decodeCursor(cursor: string | undefined): CursorPosition | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as CursorPosition;
    if (typeof parsed !== 'object' || !parsed || !Types.ObjectId.isValid(parsed.id)) throw new Error('bad');
    if (parsed.v !== null && typeof parsed.v !== 'string' && typeof parsed.v !== 'number') throw new Error('bad');
    return parsed;
  } catch {
    throw new AppError('VALIDATION_FAILED', 'Invalid pagination cursor');
  }
}

/** Builds the keyset filter for `field` in the given direction, with _id as tiebreaker. */
export function keysetFilter(
  field: string,
  order: 'asc' | 'desc',
  pos: CursorPosition | null,
  kind: 'date' | 'string' | 'number',
): Record<string, unknown> {
  if (!pos) return {};
  const op = order === 'desc' ? '$lt' : '$gt';
  const id = new Types.ObjectId(pos.id);
  const value = pos.v === null ? null : kind === 'date' ? new Date(pos.v as string) : pos.v;
  if (value === null) {
    // Nulls sort first ascending / last descending in MongoDB.
    return order === 'desc'
      ? { [field]: null, _id: { $lt: id } }
      : { $or: [{ [field]: null, _id: { $gt: id } }, { [field]: { $ne: null } }] };
  }
  const clauses: Record<string, unknown>[] = [{ [field]: { [op]: value } }, { [field]: value, _id: { [op]: id } }];
  if (order === 'desc') clauses.push({ [field]: null });
  return { $or: clauses };
}

export function cursorFrom(doc: Record<string, unknown> & { _id: Types.ObjectId }, field: string): string {
  const raw = doc[field];
  const v = raw instanceof Date ? raw.toISOString() : (raw as string | number | null | undefined) ?? null;
  return encodeCursor({ v, id: doc._id.toString() });
}

export function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const oid = (id: string) => new Types.ObjectId(id);
