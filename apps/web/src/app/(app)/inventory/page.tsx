'use client';

import * as React from 'react';
import { Suspense } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Boxes, GitCompareArrows, MoreHorizontal, Plus, Search, SlidersHorizontal } from 'lucide-react';
import { STOCK_HEALTH, type InventoryRowDto } from '@veyra/contracts';
import { api } from '@/lib/api';
import { titleCase } from '@/lib/utils';
import { PageHeader, Section } from '@/components/app/page';
import { Code, EmptyState, HealthBadge, Qty, StockBar } from '@/components/app/display';
import { DataTable } from '@/components/app/data-table';
import { WarehouseSelect, useDebounced } from '@/components/app/pickers';
import { AdjustmentDialog, PolicyDialog, PositionDrawer } from '@/components/app/inventory-dialogs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/primitives';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/overlays';
import { useAuth } from '@/components/app/auth';

function InventoryInner() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { can, user } = useAuth();
  const warehouseId = params.get('warehouseId') ?? undefined;
  const materialId = params.get('materialId') ?? undefined;
  const health = params.get('health') ?? undefined;
  const [search, setSearch] = React.useState(params.get('q') ?? '');
  const q = useDebounced(search, 300);
  const [adjustOpen, setAdjustOpen] = React.useState(false);
  const [adjustPreset, setAdjustPreset] = React.useState<{ warehouseId?: string; lotKey?: string } | undefined>();
  const [policyRow, setPolicyRow] = React.useState<InventoryRowDto | null>(null);
  const [drawerId, setDrawerId] = React.useState<string | null>(null);

  const set = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) (v ? next.set(k, v) : next.delete(k));
    router.replace(`${pathname}${next.toString() ? `?${next}` : ''}`, { scroll: false });
  };

  const list = useInfiniteQuery({
    queryKey: ['inventory', 'list', { warehouseId, materialId, health, q }],
    queryFn: ({ pageParam }) => api<{ items: InventoryRowDto[]; nextCursor: string | null }>('/inventory', { query: { warehouseId, materialId, health, q, limit: 200, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: 30_000,
  });
  const rows = list.data?.pages.flatMap((p) => p.items);
  const canAdjustAny = can.admin || user.role === 'WAREHOUSE_MANAGER';

  return (
    <>
      <PageHeader
        title="Inventory"
        description="Book stock, reservations and in-flight quantities for every warehouse position. Book on-hand changes only through adjustments and completed transfers."
        actions={
          canAdjustAny && (
            <Button
              onClick={() => {
                setAdjustPreset({ warehouseId });
                setAdjustOpen(true);
              }}
            >
              <Plus /> Adjust stock
            </Button>
          )
        }
      />
      <Section>
        <div className="flex flex-col gap-2 border-b p-3 md:flex-row md:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter by SKU or material name" className="pl-8" aria-label="Filter materials" />
          </div>
          <WarehouseSelect value={warehouseId} onChange={(v) => set({ warehouseId: v })} includeAll="All warehouses" className="md:w-56" />
          <Select value={health ?? 'ALL'} onValueChange={(v) => set({ health: v === 'ALL' ? undefined : v })}>
            <SelectTrigger className="md:w-44" aria-label="Stock health">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">Any health</SelectItem>
              {STOCK_HEALTH.map((h) => (
                <SelectItem key={h} value={h}>
                  {h === 'LOW' ? 'Below safety' : titleCase(h)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {materialId && (
            <Button variant="outline" onClick={() => set({ materialId: undefined })}>
              Clear material filter
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1.5"><span className="h-2 w-5 rounded-full bg-primary" /> Available</span>
          <span className="flex items-center gap-1.5"><span className="h-2 w-5 rounded-full bg-[repeating-linear-gradient(45deg,var(--muted-foreground)_0,var(--muted-foreground)_2px,transparent_2px,transparent_4px)] opacity-60" /> Reserved</span>
          <span className="flex items-center gap-1.5"><span className="h-3 w-0.5 bg-warning" /> Safety</span>
          <span className="flex items-center gap-1.5"><span className="h-3 w-0.5 bg-foreground/60" /> Target</span>
          <span>Quantities are per material in its own unit — never summed across units.</span>
        </div>
        <DataTable
          caption="Inventory positions"
          rows={rows}
          loading={list.isFetching && !list.isFetchingNextPage}
          error={list.error}
          onRetry={() => void list.refetch()}
          rowKey={(r) => r.id}
          onRowClick={(r) => setDrawerId(r.id)}
          empty={<EmptyState icon={Boxes} title="No stock positions match" description="Positions appear once stock is initialised with an opening balance or received through a transfer." />}
          columns={[
            {
              key: 'material',
              header: 'Material',
              sortValue: (r) => r.material.sku,
              cell: (r) => (
                <div className="min-w-0">
                  <Code>{r.material.sku}</Code>
                  {r.lotKey !== 'UNTRACKED' && <span className="ml-1.5 rounded bg-muted px-1 font-mono text-[10.5px]">{r.lotKey}</span>}
                  <div className="max-w-[16rem] truncate text-xs text-muted-foreground">{r.material.name}</div>
                </div>
              ),
            },
            { key: 'wh', header: 'Warehouse', sortValue: (r) => r.warehouse.code, cell: (r) => <Code>{r.warehouse.code}</Code> },
            { key: 'bar', header: 'Level', hideBelow: 'lg', cell: (r) => <StockBar onHand={r.onHand} reserved={r.reserved} safety={r.safetyStock} target={r.targetStock} className="w-24" /> },
            { key: 'onHand', header: 'On hand', align: 'right', sortValue: (r) => r.onHand, cell: (r) => <Qty value={r.onHand} scale={r.material.scale} uom={r.material.uom} /> },
            { key: 'reserved', header: 'Reserved', align: 'right', hideBelow: 'sm', sortValue: (r) => r.reserved, cell: (r) => <Qty value={r.reserved} scale={r.material.scale} /> },
            { key: 'available', header: 'Available', align: 'right', sortValue: (r) => r.available, cell: (r) => <Qty value={r.available} scale={r.material.scale} className="font-semibold" /> },
            { key: 'incoming', header: 'Incoming', align: 'right', hideBelow: 'lg', sortValue: (r) => r.incoming, cell: (r) => <Qty value={r.incoming} scale={r.material.scale} className={r.incoming ? '' : 'text-muted-foreground'} /> },
            { key: 'transit', header: 'Out in transit', align: 'right', hideBelow: '2xl', cell: (r) => <Qty value={r.outgoingInTransit} scale={r.material.scale} className={r.outgoingInTransit ? 'text-transit' : 'text-muted-foreground'} /> },
            { key: 'physical', header: 'Physical est.', align: 'right', hideBelow: '2xl', cell: (r) => <Qty value={r.physicalEstimate} scale={r.material.scale} className="text-muted-foreground" /> },
            { key: 'levels', header: 'Safety / target', align: 'right', hideBelow: 'md', cell: (r) => <span className="text-xs"><Qty value={r.safetyStock} scale={r.material.scale} /> / <Qty value={r.targetStock} scale={r.material.scale} /></span> },
            { key: 'health', header: 'Health', sortValue: (r) => ['OUT', 'CRITICAL', 'LOW', 'HEALTHY', 'EXCESS', 'UNPLANNED'].indexOf(r.health), cell: (r) => <HealthBadge health={r.health} /> },
            {
              key: 'actions',
              header: <span className="sr-only">Actions</span>,
              align: 'right',
              cell: (r) => (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${r.material.sku} at ${r.warehouse.code}`}>
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>
                    <DropdownMenuItem onSelect={() => setDrawerId(r.id)}>
                      <Boxes /> View position & ledger
                    </DropdownMenuItem>
                    {can.write && (
                      <DropdownMenuItem asChild>
                        <Link href={`/transfers/new?destination=${r.warehouse.id}&materialId=${r.material.id}`}>
                          <Plus /> Request transfer here
                        </Link>
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem asChild>
                      <Link href={`/intelligence/rebalance?materialId=${r.material.id}&destinationWarehouseId=${r.warehouse.id}`}>
                        <GitCompareArrows /> Find donors
                      </Link>
                    </DropdownMenuItem>
                    {(can.admin || can.manage(r.warehouse.id)) && (
                      <>
                        <DropdownMenuItem
                          onSelect={() => {
                            setAdjustPreset({ warehouseId: r.warehouse.id, lotKey: r.lotKey });
                            setAdjustOpen(true);
                          }}
                        >
                          <SlidersHorizontal /> Adjust stock
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setPolicyRow(r)}>
                          <SlidersHorizontal /> Set safety & target
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              ),
            },
          ]}
        />
        <div className="flex items-center justify-between border-t px-3 py-2.5 text-xs text-muted-foreground">
          <span>{rows ? `${rows.length} position${rows.length === 1 ? '' : 's'} loaded` : ''}</span>
          {list.hasNextPage && (
            <Button variant="outline" size="sm" onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage}>
              Load more
            </Button>
          )}
        </div>
      </Section>
      {adjustOpen && <AdjustmentDialog open onOpenChange={setAdjustOpen} preset={adjustPreset} />}
      {policyRow && <PolicyDialog key={policyRow.id} row={policyRow} onOpenChange={(o) => !o && setPolicyRow(null)} />}
      <PositionDrawer id={drawerId} onOpenChange={(o) => !o && setDrawerId(null)} />
    </>
  );
}

export default function InventoryPage() {
  return (
    <Suspense>
      <InventoryInner />
    </Suspense>
  );
}
