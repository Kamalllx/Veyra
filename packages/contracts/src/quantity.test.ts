import { describe, expect, it } from 'vitest';
import { formatPaise, formatQuantity, parseQuantity, addQuantities } from './quantity.js';
import { createTransferInputSchema, stockAdjustmentInputSchema } from './index.js';

describe('parseQuantity', () => {
  it('parses whole units for scale 0', () => {
    expect(parseQuantity('220', 0)).toEqual({ ok: true, value: 220 });
  });
  it('rejects fractions for discrete units', () => {
    expect(parseQuantity('2.5', 0).ok).toBe(false);
  });
  it('converts decimals exactly without floating point drift', () => {
    expect(parseQuantity('0.1', 3)).toEqual({ ok: true, value: 100 });
    expect(parseQuantity('1234.567', 3)).toEqual({ ok: true, value: 1234567 });
    expect(parseQuantity('0.30', 2)).toEqual({ ok: true, value: 30 });
  });
  it('rejects excess precision, negatives and garbage', () => {
    expect(parseQuantity('1.2345', 3).ok).toBe(false);
    expect(parseQuantity('-5', 0).ok).toBe(false);
    expect(parseQuantity('1e5', 0).ok).toBe(false);
    expect(parseQuantity('', 0).ok).toBe(false);
  });
  it('rejects values beyond the safe integer range', () => {
    expect(parseQuantity('9999999999999999', 3).ok).toBe(false);
  });
});

describe('formatQuantity', () => {
  it('round-trips with parseQuantity', () => {
    for (const [text, scale] of [
      ['12.5', 3],
      ['0.01', 2],
      ['1500', 0],
    ] as const) {
      const parsed = parseQuantity(text, scale);
      if (!parsed.ok) throw new Error('parse failed');
      expect(formatQuantity(parsed.value, scale, { grouping: false })).toBe(text);
    }
  });
  it('groups thousands and handles negatives', () => {
    expect(formatQuantity(1234500, 3)).toBe('1,234.5');
    expect(formatQuantity(-300, 0)).toBe('-300');
  });
});

describe('money and overflow helpers', () => {
  it('formats paise with Indian grouping', () => {
    expect(formatPaise(176000)).toBe('₹1,760');
    expect(formatPaise(123456789)).toBe('₹12,34,567.89');
  });
  it('detects overflow', () => {
    expect(() => addQuantities(Number.MAX_SAFE_INTEGER, 1)).toThrow(RangeError);
  });
});

describe('request schemas', () => {
  const id = (n: number) => n.toString(16).padStart(24, '0');
  it('rejects identical source and destination', () => {
    const r = createTransferInputSchema.safeParse({
      sourceWarehouseId: id(1),
      destinationWarehouseId: id(1),
      lines: [{ materialId: id(9), quantity: 5 }],
    });
    expect(r.success).toBe(false);
  });
  it('rejects duplicate material lines', () => {
    const r = createTransferInputSchema.safeParse({
      sourceWarehouseId: id(1),
      destinationWarehouseId: id(2),
      lines: [
        { materialId: id(9), quantity: 5 },
        { materialId: id(9), quantity: 6 },
      ],
    });
    expect(r.success).toBe(false);
  });
  it('rejects fractional and zero quantities', () => {
    const base = { sourceWarehouseId: id(1), destinationWarehouseId: id(2) };
    expect(
      createTransferInputSchema.safeParse({ ...base, lines: [{ materialId: id(9), quantity: 1.5 }] })
        .success,
    ).toBe(false);
    expect(
      createTransferInputSchema.safeParse({ ...base, lines: [{ materialId: id(9), quantity: 0 }] })
        .success,
    ).toBe(false);
  });
  it('requires a delta for corrections and a count for cycle counts', () => {
    const base = { warehouseId: id(1), materialId: id(2), reason: 'Count' };
    expect(stockAdjustmentInputSchema.safeParse({ ...base, type: 'CORRECTION' }).success).toBe(false);
    expect(stockAdjustmentInputSchema.safeParse({ ...base, type: 'CYCLE_COUNT', quantity: 0 }).success).toBe(true);
    expect(stockAdjustmentInputSchema.safeParse({ ...base, type: 'GOODS_RECEIPT', quantity: 0 }).success).toBe(false);
  });
});
