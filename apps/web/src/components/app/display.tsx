'use client';

import * as React from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowDownToLine,
  Ban,
  CheckCircle2,
  CircleDashed,
  CircleSlash,
  FileQuestion,
  Info,
  PackageCheck,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
  Truck,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { formatPaise, formatQuantity, UOM_LABELS, type AlertSeverity, type Priority, type StockHealth, type TransferStatus, type Uom } from '@veyra/contracts';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/primitives';
import { errorMessage } from '@/lib/api';

type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'transit' | 'primary';

const TONES: Record<Tone, string> = {
  neutral: 'bg-foreground/[0.06] text-muted-foreground border-transparent',
  info: 'bg-info/12 text-info border-transparent',
  success: 'bg-success/12 text-success border-transparent',
  warning: 'bg-warning/15 text-[color-mix(in_srgb,var(--warning)_78%,black)] dark:text-warning border-transparent',
  danger: 'bg-destructive/12 text-destructive border-transparent',
  transit: 'bg-transit/12 text-transit border-transparent',
  primary: 'bg-primary/12 text-primary border-transparent',
};

export function Pill({ tone = 'neutral', icon: Icon, children, className }: { tone?: Tone; icon?: LucideIcon; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap', TONES[tone], className)}>
      {Icon && <Icon className="size-3.5 shrink-0" aria-hidden />}
      {children}
    </span>
  );
}

const STATUS: Record<TransferStatus, { tone: Tone; icon: LucideIcon; label: string }> = {
  REQUESTED: { tone: 'info', icon: CircleDashed, label: 'Requested' },
  APPROVED: { tone: 'primary', icon: CheckCircle2, label: 'Approved' },
  DISPATCHED: { tone: 'transit', icon: Truck, label: 'In transit' },
  RECEIVED: { tone: 'warning', icon: ArrowDownToLine, label: 'Received' },
  DISCREPANCY: { tone: 'danger', icon: AlertTriangle, label: 'Discrepancy' },
  COMPLETED: { tone: 'success', icon: PackageCheck, label: 'Completed' },
  REJECTED: { tone: 'neutral', icon: XCircle, label: 'Rejected' },
  CANCELLED: { tone: 'neutral', icon: Ban, label: 'Cancelled' },
};

export function StatusBadge({ status }: { status: TransferStatus }) {
  const s = STATUS[status];
  return (
    <Pill tone={s.tone} icon={s.icon}>
      {s.label}
    </Pill>
  );
}

const SEVERITY: Record<AlertSeverity, { tone: Tone; icon: LucideIcon }> = {
  CRITICAL: { tone: 'danger', icon: AlertOctagon },
  HIGH: { tone: 'warning', icon: AlertTriangle },
  MEDIUM: { tone: 'info', icon: Info },
  LOW: { tone: 'neutral', icon: Info },
};

export function SeverityBadge({ severity }: { severity: AlertSeverity }) {
  const s = SEVERITY[severity];
  return (
    <Pill tone={s.tone} icon={s.icon}>
      {severity.charAt(0) + severity.slice(1).toLowerCase()}
    </Pill>
  );
}

const HEALTH: Record<StockHealth, { tone: Tone; icon: LucideIcon; label: string }> = {
  OUT: { tone: 'danger', icon: CircleSlash, label: 'Out' },
  CRITICAL: { tone: 'danger', icon: AlertOctagon, label: 'Critical' },
  LOW: { tone: 'warning', icon: AlertTriangle, label: 'Below safety' },
  HEALTHY: { tone: 'success', icon: CheckCircle2, label: 'Healthy' },
  EXCESS: { tone: 'info', icon: TrendingUp, label: 'Excess' },
  UNPLANNED: { tone: 'neutral', icon: FileQuestion, label: 'Unplanned' },
};

export function HealthBadge({ health }: { health: StockHealth | string }) {
  const h = HEALTH[health as StockHealth] ?? HEALTH.UNPLANNED;
  return (
    <Pill tone={h.tone} icon={h.icon}>
      {h.label}
    </Pill>
  );
}

export function PriorityBadge({ priority }: { priority: Priority }) {
  if (priority === 'NORMAL') return <span className="text-xs text-muted-foreground">Normal</span>;
  const tone: Tone = priority === 'CRITICAL' ? 'danger' : priority === 'HIGH' ? 'warning' : 'neutral';
  return (
    <Pill tone={tone} icon={priority === 'LOW' ? undefined : ShieldAlert}>
      {priority.charAt(0) + priority.slice(1).toLowerCase()}
    </Pill>
  );
}

export function Qty({ value, scale, uom, className, signed }: { value: number | null | undefined; scale: number; uom?: Uom | string; className?: string; signed?: boolean }) {
  if (value === null || value === undefined) return <span className="text-muted-foreground">—</span>;
  const text = formatQuantity(value, scale);
  return (
    <span className={cn('font-mono tabular text-[13px] whitespace-nowrap', className)}>
      {signed && value > 0 ? '+' : ''}
      {text}
      {uom && <span className="ml-1 font-sans text-[11px] text-muted-foreground">{UOM_LABELS[uom as Uom] ?? uom}</span>}
    </span>
  );
}

export function Money({ paise, className }: { paise: number | null | undefined; className?: string }) {
  if (paise === null || paise === undefined) return <span className="text-muted-foreground">—</span>;
  return <span className={cn('font-mono tabular text-[13px]', className)}>{formatPaise(paise)}</span>;
}

export function Code({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn('font-mono text-[12.5px] font-medium tracking-tight', className)}>{children}</span>;
}

/**
 * Horizontal stock gauge: book on-hand with the reserved part hatched, plus safety and target markers.
 * Scaled to max(onHand, target × 1.25) so markers stay visible.
 */
export function StockBar({ onHand, reserved, safety, target, className }: { onHand: number; reserved: number; safety: number; target: number; className?: string }) {
  const max = Math.max(onHand, target * 1.25, safety * 1.5, 1);
  const pct = (n: number) => `${Math.min(100, (n / max) * 100)}%`;
  const available = onHand - reserved;
  const tone = available <= 0 ? 'bg-destructive' : available < safety ? 'bg-warning' : 'bg-primary';
  return (
    <div className={cn('relative h-2 w-full min-w-24 rounded-full bg-muted', className)} role="img" aria-label={`On hand ${onHand}, reserved ${reserved}, safety ${safety}, target ${target}`}>
      <div className={cn('absolute inset-y-0 left-0 rounded-full', tone)} style={{ width: pct(Math.max(0, available)) }} />
      {reserved > 0 && (
        <div
          className="absolute inset-y-0 rounded-r-full bg-[repeating-linear-gradient(45deg,var(--muted-foreground)_0,var(--muted-foreground)_2px,transparent_2px,transparent_4px)] opacity-50"
          style={{ left: pct(Math.max(0, available)), width: pct(reserved) }}
        />
      )}
      {safety > 0 && <div className="absolute -top-0.5 -bottom-0.5 w-0.5 rounded bg-warning" style={{ left: pct(safety) }} title="Safety stock" />}
      {target > 0 && <div className="absolute -top-0.5 -bottom-0.5 w-0.5 rounded bg-foreground/60" style={{ left: pct(target) }} title="Target stock" />}
    </div>
  );
}

export function EmptyState({ icon: Icon = FileQuestion, title, description, action, className }: { icon?: LucideIcon; title: string; description?: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 px-6 py-12 text-center', className)}>
      <div className="app-icon mb-2 flex size-12 items-center justify-center bg-[linear-gradient(180deg,#f2f2f6,#dcdce3)] dark:bg-[linear-gradient(180deg,#4a4a50,#2e2e33)]">
        <Icon className="size-6 text-muted-foreground" aria-hidden />
      </div>
      <p className="text-[14px] font-semibold">{title}</p>
      {description && <p className="max-w-sm text-sm text-muted-foreground">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  return (
    <div role="alert" className={cn('flex flex-col items-center justify-center gap-2 px-6 py-10 text-center', className)}>
      <div className="mb-1 flex size-10 items-center justify-center rounded-full bg-destructive/10">
        <AlertTriangle className="size-5 text-destructive" aria-hidden />
      </div>
      <p className="text-sm font-medium">Couldn’t load this</p>
      <p className="max-w-md text-sm text-muted-foreground">{errorMessage(error)}</p>
      {onRetry && (
        <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>
          <RefreshCw /> Try again
        </Button>
      )}
    </div>
  );
}

export function LoadingRows({ rows = 6, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn('space-y-2 p-4', className)} aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-8 w-full" style={{ opacity: 1 - i * 0.12 }} />
      ))}
    </div>
  );
}

export function Callout({ tone = 'info', icon: Icon = Info, title, children, className }: { tone?: Tone; icon?: LucideIcon; title?: string; children?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex gap-3 rounded-xl border px-3.5 py-3 text-sm', TONES[tone], className)}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 space-y-0.5 text-foreground">
        {title && <p className="font-medium">{title}</p>}
        {children && <div className="text-[13px] text-muted-foreground">{children}</div>}
      </div>
    </div>
  );
}

export function Stat({ label, value, hint, tone, icon: Icon, href }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: Tone; icon?: LucideIcon; href?: string }) {
  const body = (
    <div className={cn('group flex h-full flex-col gap-1.5 rounded-xl bg-card px-4 py-3.5 shadow-card transition-[box-shadow,transform] duration-300 ease-[var(--ease-out-quint)]', href && 'hover:-translate-y-0.5 hover:shadow-[0_0_0_0.5px_rgb(0_0_0/0.06),0_10px_28px_-8px_rgb(0_0_0/0.18)] active:translate-y-0 active:scale-[0.99]')}>
      <div className="flex items-start justify-between gap-2">
        <span className="truncate text-xs font-medium text-muted-foreground">{label}</span>
        {Icon && <Icon className={cn('size-4 shrink-0', tone === 'danger' ? 'text-destructive' : tone === 'warning' ? 'text-warning' : 'text-muted-foreground')} aria-hidden />}
      </div>
      <div className="text-[26px] leading-tight font-semibold tabular tracking-[-0.02em]">{value}</div>
      <div className="min-h-4 text-xs text-muted-foreground">{hint}</div>
    </div>
  );
  return href ? (
    <a href={href} className="rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40">
      {body}
    </a>
  ) : (
    body
  );
}

