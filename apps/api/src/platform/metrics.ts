/**
 * In-process operational counters and latency histograms. Exposed (admin-only) at
 * /api/v1/system/metrics and periodically emitted as a structured log line that CloudWatch
 * metric filters / Embedded Metric Format can turn into alarms.
 */
type Labels = Record<string, string>;

const counters = new Map<string, number>();
const latencies = new Map<string, number[]>();
const MAX_SAMPLES = 2000;

const key = (name: string, labels?: Labels) =>
  labels ? `${name}{${Object.entries(labels).map(([k, v]) => `${k}=${v}`).join(',')}}` : name;

export const metrics = {
  increment(name: string, labels?: Labels, by = 1): void {
    const k = key(name, labels);
    counters.set(k, (counters.get(k) ?? 0) + by);
  },
  observe(name: string, valueMs: number, labels?: Labels): void {
    const k = key(name, labels);
    const arr = latencies.get(k) ?? [];
    arr.push(valueMs);
    if (arr.length > MAX_SAMPLES) arr.splice(0, arr.length - MAX_SAMPLES);
    latencies.set(k, arr);
  },
  snapshot() {
    const pct = (arr: number[], p: number) => {
      if (arr.length === 0) return null;
      const sorted = [...arr].sort((a, b) => a - b);
      return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]! * 10) / 10;
    };
    return {
      counters: Object.fromEntries(counters),
      latencies: Object.fromEntries(
        [...latencies].map(([k, arr]) => [k, { count: arr.length, p50: pct(arr, 50), p95: pct(arr, 95), p99: pct(arr, 99) }]),
      ),
    };
  },
  reset(): void {
    counters.clear();
    latencies.clear();
  },
};
