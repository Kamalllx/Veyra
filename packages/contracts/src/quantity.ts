/**
 * Exact conversion between human decimal quantities ("12.5" kg) and integer base units (12500 g).
 * Implemented with string arithmetic so that no binary floating point is ever involved.
 */

const DECIMAL = /^\s*(\d{1,16})(?:\.(\d*))?\s*$/;

export type ParseQuantityResult =
  | { ok: true; value: number }
  | { ok: false; error: string };

export function parseQuantity(input: string, scale: number): ParseQuantityResult {
  if (!Number.isInteger(scale) || scale < 0 || scale > 6) {
    return { ok: false, error: 'Unsupported unit scale' };
  }
  const match = DECIMAL.exec(input);
  if (!match) return { ok: false, error: 'Enter a non-negative number' };
  const whole = match[1] ?? '0';
  const fraction = (match[2] ?? '').replace(/0+$/, '');
  if (fraction.length > scale) {
    return {
      ok: false,
      error:
        scale === 0
          ? 'This unit is counted in whole numbers'
          : `At most ${scale} decimal place${scale === 1 ? '' : 's'} allowed`,
    };
  }
  const digits = whole + fraction.padEnd(scale, '0');
  const value = Number(digits);
  if (!Number.isSafeInteger(value)) return { ok: false, error: 'Quantity is too large' };
  return { ok: true, value };
}

/** Formats base units as a decimal string with grouping, e.g. 1234500 (scale 3) → "1,234.5". */
export function formatQuantity(baseUnits: number, scale: number, opts: { grouping?: boolean } = {}): string {
  const grouping = opts.grouping ?? true;
  const negative = baseUnits < 0;
  const abs = Math.abs(Math.trunc(baseUnits)).toString();
  const padded = abs.padStart(scale + 1, '0');
  const whole = scale > 0 ? padded.slice(0, -scale) : padded;
  const fraction = scale > 0 ? padded.slice(-scale).replace(/0+$/, '') : '';
  const groupedWhole = grouping ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : whole;
  return `${negative ? '-' : ''}${groupedWhole}${fraction ? `.${fraction}` : ''}`;
}

export function formatQuantityWithUnit(baseUnits: number, scale: number, uomLabel: string): string {
  return `${formatQuantity(baseUnits, scale)} ${uomLabel}`;
}

/** Overflow-checked integer addition for quantities. */
export function addQuantities(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) throw new RangeError('Quantity overflow');
  return sum;
}

/** Formats integer paise as Indian rupees, e.g. 176000 → "₹1,760". */
export function formatPaise(paise: number): string {
  const rupees = Math.trunc(paise / 100);
  const remainder = Math.abs(paise % 100);
  const whole = Math.abs(rupees).toString();
  // Indian digit grouping: last three digits, then groups of two.
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return `${paise < 0 ? '-' : ''}₹${grouped}${remainder ? `.${remainder.toString().padStart(2, '0')}` : ''}`;
}
