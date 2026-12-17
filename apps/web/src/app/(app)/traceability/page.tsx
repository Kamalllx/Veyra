'use client';

import * as React from 'react';
import { Suspense } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowDownToLine, ArrowUpFromLine, CircleDot, FileSearch, Lock, LockOpen, Scale, SlidersHorizontal, TriangleAlert, Truck, type LucideIcon } from 'lucide-react';
import { ADJUSTMENT_LABELS, type InventoryRowDto, type MovementDto, type WarehouseRef } from '@veyra/contracts';
import { api } from '@/lib/api';
import { cn, dateTime, titleCase } from '@/lib/utils';
import { useMaterial } from '@/lib/queries';
import { DefinitionList, Field, PageHeader, Section } from '@/components/app/page';
import { Code, EmptyState, ErrorState, HealthBadge, LoadingRows, Pill, Qty } from '@/components/app/display';
import { DataTable } from '@/components/app/data-table';
import { MaterialCombobox, WarehouseSelect } from '@/components/app/pickers';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/overlays';
import { useAuth } from '@/components/app/auth';

interface TraceResponse {
  material: { id: string; sku: string; name: string; uom: string; scale: number; category: string; trackingMode: string };
  lots: { lotNumber: string; firstSeenWarehouse: WarehouseRef; createdAt: string }[];
  origin: MovementDto | null;
  balances: InventoryRowDto[];
  movements: MovementDto[];
  nextCursor: string | null;
  physicalEvents: { id: string; at: string; kind: string; transferId: string; transferNumber: string; from: WarehouseRef; to: WarehouseRef; quantity: number; actor: { name: string }; note?: string }[];
  reservations: { id: string; transferId: string; transferNumber?: string; lotKey: string; quantity: number; status: string; createdAt: string; closedAt?: string }[];
  exceptions: { transferId: string; transferNumber: string; status: string; openedAt: string; resolvedAt: string | null; resolution: string | null; lines: { kind: string; expected: number; received: number; damaged: number }[] }[];
}

type JourneyItem = { id: string; at: string; icon: LucideIcon; tone: string; title: React.ReactNode; detail: React.ReactNode; href?: string };

function TraceInner() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { user } = useAuth();
  const materialId = params.get('materialId') ?? undefined;
  const lotKey = params.get('lotKey') ?? undefined;
  const warehouseId = params.get('warehouseId') ?? undefined;
  const material = useMaterial(materialId);
  const set = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) (v ? next.set(k, v) : next.delete(k));
    router.replace(`${pathname}?${next}`, { scroll: false });
  };
  const trace = useInfiniteQuery({
    queryKey: ['traceability', materialId, lotKey, warehouseId],
    queryFn: ({ pageParam }) => api<TraceResponse>('/traceability', { query: { materialId, lotKey, warehouseId, limit: 100, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (l) => l.nextCursor ?? undefined,
    enabled: !!materialId,
  });
  const first = trace.data?.pages[0];
  const scale = first?.material.scale ?? 0;
  const uom = first?.material.uom;

  const journey: JourneyItem[] = React.useMemo(() => {
    if (!trace.data) return [];
    const items: JourneyItem[] = [];
    for (const m of trace.data.pages.flatMap((p) => p.movements)) {
      const map: Record<string, { icon: LucideIcon; tone: string; title: string }> = {
        ADJUSTMENT: { icon: SlidersHorizontal, tone: 'text-info', title: m.adjustmentType ? ADJUSTMENT_LABELS[m.adjustmentType] : 'Adjustment' },
        TRANSFER_OUT: { icon: ArrowUpFromLine, tone: 'text-destructive', title: 'Transferred out (book)' },
        TRANSFER_IN: { icon: ArrowDownToLine, tone: 'text-success', title: 'Transferred in (book)' },
        RESERVATION: { icon: Lock, tone: 'text-muted-foreground', title: 'Reserved' },
        RESERVATION_RELEASE: { icon: LockOpen, tone: 'text-muted-foreground', title: 'Reservation released' },
      };
      const s = map[m.type]!;
      items.push({
        id: m.id,
        at: m.createdAt,
        icon: s.icon,
        tone: s.tone,
        title: (
          <>
            {s.title} · <Code>{m.warehouse.code}</Code>
            {m.lotKey !== 'UNTRACKED' && <span className="ml-1 font-mono text-[11px] text-muted-foreground">{m.lotKey}</span>}
          </>
        ),
        detail: (
          <>
            <Qty value={m.delta !== 0 ? m.delta : m.reservedDelta} scale={scale} uom={uom} signed /> · on-hand after <Qty value={m.onHandAfter} scale={scale} /> · {m.actor.name}
            {m.reason && <span className="block text-muted-foreground">“{m.reason}”</span>}
          </>
        ),
        href: m.transferId ? `/transfers/${m.transferId}` : undefined,
      });
    }
    for (const e of first?.physicalEvents ?? []) {
      const kind = e.kind === 'DISPATCH' ? { icon: Truck, tone: 'text-transit', title: 'Dispatched' } : e.kind === 'RECEIPT' ? { icon: ArrowDownToLine, tone: 'text-primary', title: 'Physically received' } : e.kind === 'DISCREPANCY' ? { icon: TriangleAlert, tone: 'text-destructive', title: 'Receipt discrepancy' } : { icon: Scale, tone: 'text-warning', title: 'Discrepancy resolved' };
      items.push({
        id: e.id,
        at: e.at,
        icon: kind.icon,
        tone: kind.tone,
        title: (
          <>
            {kind.title} · <Code>{e.from.code}</Code> → <Code>{e.to.code}</Code>
          </>
        ),
        detail: (
          <>
            <Qty value={e.quantity} scale={scale} uom={uom} /> on <span className="font-mono">{e.transferNumber}</span> · {e.actor.name}
            {e.note && <span className="block text-muted-foreground">“{e.note}”</span>}
          </>
        ),
        href: `/transfers/${e.transferId}`,
      });
    }
    return items.sort((a, b) => b.at.localeCompare(a.at));
  }, [trace.data, first, scale, uom]);

  return (
    <>
      <PageHeader title="Material traceability" description="Where a material came from, where it is now, and every movement, reservation, physical handover and quality exception in between." />
      <Section className="mb-4">
        <div className="grid gap-3 p-3 md:grid-cols-[2fr_1fr_1fr]">
          <Field label="Material" htmlFor="t-m">
            <MaterialCombobox id="t-m" value={material.data ?? null} onChange={(m) => set({ materialId: m?.id, lotKey: undefined })} />
          </Field>
          <Field label="Lot" htmlFor="t-lot">
            <Select value={lotKey ?? 'ALL'} onValueChange={(v) => set({ lotKey: v === 'ALL' ? undefined : v })} disabled={!material.data || material.data.trackingMode !== 'LOT'}>
              <SelectTrigger id="t-lot">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">{material.data?.trackingMode === 'LOT' ? 'All lots' : 'Not lot-tracked'}</SelectItem>
                {(material.data?.lots ?? []).map((l) => (
                  <SelectItem key={l.lotNumber} value={l.lotNumber}>
                    {l.lotNumber}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Warehouse ledger" htmlFor="t-w">
            <WarehouseSelect id="t-w" value={warehouseId} onChange={(v) => set({ warehouseId: v })} includeAll={user.role === 'ADMIN' || user.role === 'AUDITOR' ? 'All warehouses' : 'My warehouses'} filter={(w) => user.role === 'ADMIN' || user.role === 'AUDITOR' || user.warehouseIds.includes(w.id)} />
          </Field>
        </div>
      </Section>
      {!materialId ? (
        <Section>
          <EmptyState icon={FileSearch} title="Choose a material to trace" description="Search by SKU or name. Lot-tracked materials can be traced per heat or batch number." />
        </Section>
      ) : trace.error ? (
        <ErrorState error={trace.error} onRetry={() => void trace.refetch()} />
      ) : !first ? (
        <LoadingRows rows={8} />
      ) : (
        <div className="grid gap-4 xl:grid-cols-3">
          <div className="space-y-4 xl:col-span-2">
            <Section title="Journey" description="Newest first. Book movements come from the ledger; physical events come from transfer handovers.">
              {journey.length === 0 ? (
                <EmptyState title="No movements in your scope" />
              ) : (
                <ol className="space-y-0 p-4">
                  {journey.map((j, i) => (
                    <li key={j.id} className="relative flex gap-3 pb-4">
                      {i < journey.length - 1 && <span className="absolute top-7 bottom-0 left-[13px] w-px bg-border" aria-hidden />}
                      <span className="z-[1] flex size-7 shrink-0 items-center justify-center rounded-full border bg-card">
                        <j.icon className={cn('size-3.5', j.tone)} aria-hidden />
                      </span>
                      <div className="min-w-0 flex-1 pt-0.5">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                          <p className="text-[13px] font-medium">{j.href ? <Link href={j.href} className="hover:underline">{j.title}</Link> : j.title}</p>
                          <time className="text-xs text-muted-foreground">{dateTime(j.at)}</time>
                        </div>
                        <div className="mt-0.5 text-xs">{j.detail}</div>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
              {trace.hasNextPage && (
                <div className="border-t p-2.5 text-center">
                  <Button variant="outline" size="sm" onClick={() => void trace.fetchNextPage()} loading={trace.isFetchingNextPage}>
                    Load older movements
                  </Button>
                </div>
              )}
            </Section>
            <Section title="Reservation history">
              <DataTable
                rows={first.reservations}
                rowKey={(r) => r.id}
                dense
                rowHref={(r) => `/transfers/${r.transferId}`}
                empty={<p className="py-6 text-center text-sm text-muted-foreground">No reservations in your scope</p>}
                columns={[
                  { key: 't', header: 'Transfer', cell: (r) => <Code>{r.transferNumber ?? r.transferId.slice(-6)}</Code> },
                  { key: 'q', header: 'Quantity', align: 'right', cell: (r) => <Qty value={r.quantity} scale={scale} uom={uom} /> },
                  { key: 'lot', header: 'Lot', hideBelow: 'md', cell: (r) => (r.lotKey === 'UNTRACKED' ? '—' : <Code>{r.lotKey}</Code>) },
                  { key: 's', header: 'Status', cell: (r) => <Pill tone={r.status === 'ACTIVE' ? 'primary' : r.status === 'CONSUMED' ? 'success' : 'neutral'}>{titleCase(r.status)}</Pill> },
                  { key: 'at', header: 'Reserved', align: 'right', cell: (r) => <span className="text-xs text-muted-foreground">{dateTime(r.createdAt)}</span> },
                ]}
              />
            </Section>
          </div>
          <div className="space-y-4">
            <Section title={`${first.material.sku}`} description={first.material.name}>
              <div className="p-4">
                <DefinitionList
                  className="sm:grid-cols-1"
                  items={[
                    { label: 'Category · unit', value: `${first.material.category} · ${first.material.uom}` },
                    {
                      label: 'Origin in Veyra',
                      value: first.origin ? (
                        <span>
                          {first.origin.adjustmentType ? ADJUSTMENT_LABELS[first.origin.adjustmentType] : titleCase(first.origin.type)} at <Code>{first.origin.warehouse.code}</Code> · {dateTime(first.origin.createdAt)}
                          {first.origin.reference && <span className="block text-xs text-muted-foreground">Ref {first.origin.reference}</span>}
                        </span>
                      ) : (
                        '—'
                      ),
                    },
                    { label: 'Lots', value: first.lots.length ? first.lots.map((l) => `${l.lotNumber} (first at ${l.firstSeenWarehouse.code})`).join(', ') : 'Not lot-tracked' },
                  ]}
                />
              </div>
            </Section>
            <Section title="Current location & balances">
              <DataTable
                rows={first.balances.filter((b) => b.onHand > 0 || b.incoming > 0 || b.reserved > 0)}
                rowKey={(b) => b.id}
                dense
                empty={<p className="py-6 text-center text-sm text-muted-foreground">No stock on hand</p>}
                columns={[
                  { key: 'w', header: 'Site', cell: (b) => <span><Code>{b.warehouse.code}</Code>{b.lotKey !== 'UNTRACKED' && <span className="ml-1 font-mono text-[10.5px] text-muted-foreground">{b.lotKey}</span>}</span> },
                  { key: 'on', header: 'On hand', align: 'right', cell: (b) => <Qty value={b.onHand} scale={scale} /> },
                  { key: 'av', header: 'Avail.', align: 'right', cell: (b) => <Qty value={b.available} scale={scale} /> },
                  { key: 'h', header: '', cell: (b) => <HealthBadge health={b.health} /> },
                ]}
              />
            </Section>
            <Section title="Quality exceptions">
              {first.exceptions.length === 0 ? (
                <p className="px-4 py-6 text-center text-sm text-muted-foreground">No receipt discrepancies recorded</p>
              ) : (
                <ul className="divide-y">
                  {first.exceptions.map((x) => (
                    <li key={x.transferId} className="px-4 py-3">
                      <Link href={`/transfers/${x.transferId}`} className="flex items-center justify-between gap-2 hover:underline">
                        <Code>{x.transferNumber}</Code>
                        <Pill tone={x.resolvedAt ? 'neutral' : 'danger'} icon={x.resolvedAt ? CircleDot : TriangleAlert}>
                          {x.resolvedAt ? titleCase(x.resolution ?? 'resolved') : 'Open'}
                        </Pill>
                      </Link>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {x.lines.map((l) => titleCase(l.kind)).join(', ')} · opened {dateTime(x.openedAt)}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>
        </div>
      )}
    </>
  );
}

export default function TraceabilityPage() {
  return (
    <Suspense>
      <TraceInner />
    </Suspense>
  );
}
