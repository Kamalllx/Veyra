'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Archive, ArchiveRestore, Pencil, Plus, SlidersHorizontal } from 'lucide-react';
import type { InventoryRowDto, RouteDto, TransferSummaryDto, UserDto, WarehouseDto } from '@veyra/contracts';
import { api, errorMessage } from '@/lib/api';
import { relativeTime, titleCase } from '@/lib/utils';
import { useRoutes } from '@/lib/queries';
import { DefinitionList, Field, PageHeader, Section } from '@/components/app/page';
import { Callout, Code, ErrorState, HealthBadge, LoadingRows, Money, Pill, Qty, StatusBadge, StockBar } from '@/components/app/display';
import { DataTable } from '@/components/app/data-table';
import { WarehouseDialog } from '@/components/app/warehouse-form';
import { AdjustmentDialog } from '@/components/app/inventory-dialogs';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger, Textarea } from '@/components/ui/primitives';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/overlays';
import { useAuth } from '@/components/app/auth';

type Detail = WarehouseDto & { stats: { stockedPositions: number; activeTransfers: number } };

export default function WarehouseDetailPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const { can } = useAuth();
  const [edit, setEdit] = React.useState(false);
  const [statusOpen, setStatusOpen] = React.useState(false);
  const [adjust, setAdjust] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [statusError, setStatusError] = React.useState<string | null>(null);
  const w = useQuery({ queryKey: ['warehouse', id], queryFn: () => api<Detail>(`/warehouses/${id}`) });
  const stock = useQuery({ queryKey: ['inventory', 'warehouse', id], queryFn: () => api<{ items: InventoryRowDto[] }>('/inventory', { query: { warehouseId: id, limit: 200 } }).then((r) => r.items) });
  const scoped = can.scoped(id);
  const transfers = useQuery({
    queryKey: ['transfers', 'warehouse', id],
    queryFn: () => api<{ items: TransferSummaryDto[] }>('/transfers', { query: { warehouseId: id, limit: 15 } }).then((r) => r.items),
    enabled: scoped,
  });
  const routes = useRoutes();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<{ items: UserDto[] }>('/users').then((r) => r.items), enabled: can.admin });

  const changeStatus = useMutation({
    mutationFn: () => api<WarehouseDto>(`/warehouses/${id}/${w.data!.status === 'ACTIVE' ? 'archive' : 'reactivate'}`, { method: 'POST', body: { expectedVersion: w.data!.version, reason } }),
    onSuccess: (r) => {
      toast.success(`${r.code} is now ${r.status.toLowerCase()}`);
      void qc.invalidateQueries({ queryKey: ['warehouse', id] });
      void qc.invalidateQueries({ queryKey: ['warehouses'] });
      setStatusOpen(false);
    },
    onError: (e) => setStatusError(errorMessage(e)),
  });

  if (w.error) return <ErrorState error={w.error} onRetry={() => void w.refetch()} />;
  if (!w.data) return <LoadingRows rows={8} />;
  const d = w.data;
  const lanes = (routes.data ?? []).filter((r) => r.source.id === id || r.destination.id === id);
  const below = (stock.data ?? []).filter((r) => ['LOW', 'CRITICAL', 'OUT'].includes(r.health) && r.safetyStock > 0).length;
  const assigned = (users.data ?? []).filter((u) => u.warehouseIds.includes(id));

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Warehouses', href: '/warehouses' }, { label: d.code }]}
        title={
          <span>
            <span className="font-mono">{d.code}</span> · {d.name}
          </span>
        }
        meta={
          <>
            <Pill tone={d.status === 'ACTIVE' ? 'success' : 'neutral'}>{titleCase(d.status)}</Pill>
            <span className="text-xs text-muted-foreground">
              {titleCase(d.type)} · {d.address.city}, {d.address.state}
            </span>
          </>
        }
        actions={
          <>
            {(can.admin || can.manage(id)) && d.status === 'ACTIVE' && (
              <Button variant="outline" onClick={() => setAdjust(true)}>
                <SlidersHorizontal /> Adjust stock
              </Button>
            )}
            {can.write && d.status === 'ACTIVE' && (
              <Button variant="outline" asChild>
                <Link href={`/transfers/new?destination=${id}`}>
                  <Plus /> Request inbound
                </Link>
              </Button>
            )}
            {can.admin && (
              <>
                <Button variant="outline" onClick={() => setEdit(true)}>
                  <Pencil /> Edit
                </Button>
                <Button
                  variant="outline"
                  className={d.status === 'ACTIVE' ? 'text-destructive hover:text-destructive' : ''}
                  onClick={() => {
                    setReason('');
                    setStatusError(null);
                    setStatusOpen(true);
                  }}
                >
                  {d.status === 'ACTIVE' ? <Archive /> : <ArchiveRestore />} {d.status === 'ACTIVE' ? 'Archive' : 'Reactivate'}
                </Button>
              </>
            )}
          </>
        }
      />
      <div className="grid gap-4 xl:grid-cols-3">
        <Section className="xl:col-span-2">
          <Tabs defaultValue="stock" className="p-4">
            <TabsList>
              <TabsTrigger value="stock">Stock ({stock.data?.length ?? 0})</TabsTrigger>
              <TabsTrigger value="transfers">Transfers</TabsTrigger>
              <TabsTrigger value="lanes">Lanes ({lanes.length})</TabsTrigger>
            </TabsList>
            <TabsContent value="stock" className="-mx-4 pt-3">
              <DataTable
                rows={stock.data}
                loading={stock.isLoading}
                rowKey={(r) => r.id}
                rowHref={(r) => `/inventory?warehouseId=${id}&materialId=${r.material.id}`}
                columns={[
                  { key: 'm', header: 'Material', sortValue: (r) => r.material.sku, cell: (r) => <span><Code>{r.material.sku}</Code>{r.lotKey !== 'UNTRACKED' && <span className="ml-1 font-mono text-[10.5px] text-muted-foreground">{r.lotKey}</span>}<div className="max-w-[14rem] truncate text-xs text-muted-foreground">{r.material.name}</div></span> },
                  { key: 'bar', header: 'Level', hideBelow: 'md', cell: (r) => <StockBar onHand={r.onHand} reserved={r.reserved} safety={r.safetyStock} target={r.targetStock} className="w-28" /> },
                  { key: 'on', header: 'On hand', align: 'right', sortValue: (r) => r.onHand, cell: (r) => <Qty value={r.onHand} scale={r.material.scale} uom={r.material.uom} /> },
                  { key: 'av', header: 'Available', align: 'right', sortValue: (r) => r.available, cell: (r) => <Qty value={r.available} scale={r.material.scale} className="font-semibold" /> },
                  { key: 'in', header: 'Incoming', align: 'right', hideBelow: 'lg', cell: (r) => <Qty value={r.incoming} scale={r.material.scale} /> },
                  { key: 'h', header: 'Health', cell: (r) => <HealthBadge health={r.health} /> },
                ]}
              />
            </TabsContent>
            <TabsContent value="transfers" className="-mx-4 pt-3">
              {!scoped ? (
                <p className="px-4 py-6 text-sm text-muted-foreground">Transfer history for this site is visible to its staff, auditors and admins.</p>
              ) : (
                <DataTable
                  rows={transfers.data}
                  loading={transfers.isLoading}
                  rowKey={(t) => t.id}
                  rowHref={(t) => `/transfers/${t.id}`}
                  columns={[
                    { key: 'n', header: 'Transfer', cell: (t) => <Code>{t.number}</Code> },
                    { key: 's', header: 'Status', cell: (t) => <StatusBadge status={t.status} /> },
                    { key: 'dir', header: 'Direction', cell: (t) => <span className="text-xs">{t.source.id === id ? `Outbound → ${t.destination.code}` : `Inbound ← ${t.source.code}`}</span> },
                    { key: 'at', header: 'Updated', align: 'right', cell: (t) => <span className="text-xs text-muted-foreground">{relativeTime(t.updatedAt)}</span> },
                  ]}
                />
              )}
              {scoped && (
                <div className="px-4 pt-3">
                  <Link href={`/transfers?warehouseId=${id}`} className="text-xs text-primary hover:underline">
                    All transfers for {d.code}
                  </Link>
                </div>
              )}
            </TabsContent>
            <TabsContent value="lanes" className="-mx-4 pt-3">
              <DataTable<RouteDto>
                rows={lanes}
                rowKey={(r) => r.id}
                columns={[
                  { key: 'lane', header: 'Lane', cell: (r) => <span className="text-[13px]"><Code>{r.source.code}</Code> → <Code>{r.destination.code}</Code></span> },
                  { key: 'cost', header: 'Cost / unit', align: 'right', cell: (r) => <Money paise={r.costPerUnitPaise} /> },
                  { key: 'lead', header: 'Lead time', align: 'right', cell: (r) => <span className="font-mono text-[13px]">{r.leadTimeHours}h</span> },
                  { key: 'caps', header: 'Rated for', hideBelow: 'md', cell: (r) => <span className="text-xs">{r.capabilities.length ? r.capabilities.map(titleCase).join(', ') : 'Standard'}</span> },
                ]}
              />
              <p className="px-4 pt-2 text-xs text-muted-foreground">Route costs and lead times are configured planning assumptions, not carrier quotations.</p>
            </TabsContent>
          </Tabs>
        </Section>
        <div className="space-y-4">
          <Section title="Site">
            <div className="p-4">
              <DefinitionList
                className="sm:grid-cols-1"
                items={[
                  { label: 'Address', value: [d.address.line1, d.address.city, d.address.state, d.address.postalCode].filter(Boolean).join(', ') },
                  { label: 'Capabilities', value: d.capabilities.length ? d.capabilities.map(titleCase).join(', ') : 'Standard handling' },
                  { label: 'Contact', value: d.contactName ? `${d.contactName}${d.contactEmail ? ` · ${d.contactEmail}` : ''}` : '—' },
                  { label: 'Stocked positions', value: d.stats.stockedPositions },
                  { label: 'Active transfers', value: d.stats.activeTransfers },
                  { label: 'Below safety stock', value: below },
                ]}
              />
              {d.notes && <p className="mt-3 text-xs text-muted-foreground">{d.notes}</p>}
            </div>
          </Section>
          {can.admin && (
            <Section title="People with access" actions={<Link href="/admin/users" className="text-xs text-primary hover:underline">Manage</Link>}>
              <ul className="divide-y">
                {assigned.length === 0 && <li className="px-4 py-3 text-sm text-muted-foreground">Only organisation-wide roles</li>}
                {assigned.map((u) => (
                  <li key={u.id} className="flex items-center justify-between px-4 py-2.5 text-sm">
                    {u.name}
                    <span className="text-xs text-muted-foreground">{titleCase(u.role)}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      </div>
      {edit && <WarehouseDialog open onOpenChange={setEdit} warehouse={d} />}
      {adjust && <AdjustmentDialog open onOpenChange={setAdjust} preset={{ warehouseId: id }} />}
      <Dialog open={statusOpen} onOpenChange={setStatusOpen}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{d.status === 'ACTIVE' ? `Archive ${d.code}?` : `Reactivate ${d.code}?`}</DialogTitle>
            <DialogDescription>{d.status === 'ACTIVE' ? 'Archived sites cannot receive transfers or adjustments. History is preserved.' : 'The site will accept stock and transfers again.'}</DialogDescription>
          </DialogHeader>
          {d.status === 'ACTIVE' && (d.stats.stockedPositions > 0 || d.stats.activeTransfers > 0) && (
            <Callout tone="warning" title="Will be refused">
              {d.code} still has {d.stats.stockedPositions} stocked position(s) and {d.stats.activeTransfers} active transfer(s).
            </Callout>
          )}
          <Field label="Reason" htmlFor="st-reason">
            <Textarea id="st-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />
          </Field>
          {statusError && <Callout tone="danger">{statusError}</Callout>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setStatusOpen(false)}>
              Cancel
            </Button>
            <Button variant={d.status === 'ACTIVE' ? 'destructive' : 'default'} onClick={() => changeStatus.mutate()} loading={changeStatus.isPending} disabled={reason.trim().length < 3}>
              {d.status === 'ACTIVE' ? 'Archive' : 'Reactivate'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
