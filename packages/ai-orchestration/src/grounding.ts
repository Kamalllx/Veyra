/**
 * Numeric grounding check. Every number ≥ 10 that the model writes must appear somewhere in the
 * authoritative tool evidence (raw, display-formatted, or paise→rupee converted). Ungrounded
 * numbers are reported and redacted so the UI never shows an unverified figure as fact.
 */

/** Dates and times are not figures: ISO dates/timestamps, clock times and "18 Dec" / "Dec 18". */
const DATE_TIME = /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b|\b\d{1,2}:\d{2}(?::\d{2})?\b|\b\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\b|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+\d{1,2}\b/g;
const IDENTIFIER = /\b[A-Za-z]+[A-Za-z0-9]*[-_/.]?[A-Za-z0-9-_/.]*\d[A-Za-z0-9-_/.]*\b/g;
const NUMBER = /(?<![A-Za-z\d.])\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|(?<![A-Za-z\d.])\d+(?:\.\d+)?/g;

export function normalizeNumber(token: string): string {
  const plain = token.replace(/,/g, '');
  if (!plain.includes('.')) return String(Number(plain));
  const n = Number(plain);
  return Number.isFinite(n) ? String(n) : plain;
}

/** Collects every number (and number-like string fragment) present in evidence payloads. */
export function collectGroundTruth(values: unknown[]): Set<string> {
  const out = new Set<string>();
  const add = (n: number) => {
    if (!Number.isFinite(n)) return;
    out.add(String(n));
    out.add(String(Math.round(n * 100) / 100));
  };
  const visit = (v: unknown, key: string, depth: number): void => {
    if (depth > 12 || v === null || v === undefined) return;
    if (typeof v === 'number') {
      add(v);
      if (/paise/i.test(key)) {
        add(v / 100);
        add(Math.round(v / 100));
      }
      if (/hours/i.test(key) && v % 24 === 0) add(v / 24);
      return;
    }
    if (typeof v === 'string') {
      for (const m of v.matchAll(NUMBER)) out.add(normalizeNumber(m[0]));
      return;
    }
    if (Array.isArray(v)) {
      for (const x of v) visit(x, key, depth + 1);
      // Column totals of tabular evidence (e.g. "80 transfers in total") are verifiable figures.
      const sums = new Map<string, number>();
      for (const row of v) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
        for (const [k, x] of Object.entries(row as Record<string, unknown>)) if (typeof x === 'number' && Number.isFinite(x)) sums.set(k, (sums.get(k) ?? 0) + x);
      }
      if (v.length > 1) for (const total of sums.values()) add(total);
      return;
    }
    if (typeof v === 'object') for (const [k, x] of Object.entries(v as Record<string, unknown>)) visit(x, k, depth + 1);
  };
  for (const v of values) visit(v, '', 0);
  return out;
}

export interface GroundingResult {
  text: string;
  ungrounded: string[];
}

export function groundText(text: string, truth: Set<string>): GroundingResult {
  const ungrounded: string[] = [];
  // Mask identifiers (SKUs, warehouse codes, transfer numbers, evidence ids) before scanning numbers.
  const masks: string[] = [];
  const mask = (m: string) => {
    masks.push(m);
    return `${masks.length - 1}`;
  };
  const masked = text.replace(DATE_TIME, mask).replace(IDENTIFIER, (m) => {
    masks.push(m);
    return `\uE000${masks.length - 1}\uE001`;
  });
  const checked = masked.replace(NUMBER, (token) => {
    const norm = normalizeNumber(token);
    const value = Number(norm);
    if (!Number.isFinite(value) || value < 10) return token;
    if (Number.isInteger(value) && value >= 1990 && value <= 2100) return token; // years
    if (truth.has(norm)) return token;
    ungrounded.push(token);
    return '‹unverified›';
  });
  const restored = checked.replace(/\uE000(\d+)\uE001/g, (_m, i: string) => masks[Number(i)] ?? '');
  return { text: restored, ungrounded };
}
