'use client';

import * as React from 'react';
import { Suspense } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, ChevronLeft, ChevronRight, Download, Plus, Search, X } from 'lucide-react';
import { PRIORITIES, TRANSFER_STATUSES, type TransferSummaryDto } from '@veyra/contracts';
import { api, qs } from '@/lib/api';
import { dateTime, relativeTime, titleCase } from '@/lib/utils';
import { PageHeader, Section } from '@/components/app/page';
import { Code, EmptyState, PriorityBadge, Qty, StatusBadge } from '@/components/app/display';
import { DataTable } from '@/components/app/data-table';
import { WarehouseSelect, useDebounced } from '@/components/app/pickers';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/primitives';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/overlays';
import { useAuth } from '@/components/app/auth';

type Filters = { q?: string; status?: string; warehouseId?: string; direction?: string; priority?: string; overdue?: string; sort?: string; order?: string };

function TransfersInner() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { can } = useAuth();
  const filters: Filters = Object.fromEntries(['q', 'status', 'warehouseId', 'direction', 'priority', 'overdue', 'sort', 'order'].map((k) => [k, params.get(k) ?? undefined]));
  const [search, setSearch] = React.useState(filters.q ?? '');
  const debounced = useDebounced(search, 300);
  const signature = params.toString();
  const [pager, setPager] = React.useState<{ signature: string; cursors: (string | undefined)[] }>({ signature, cursors: [undefined] });
  const cursors = pager.signature === signature ? pager.cursors : [undefined];
  const setCursors = (fn: (c: (string | undefined)[]) => (string | undefined)[]) => setPager({ signature, cursors: fn(cursors) });
  const page = cursors.length - 1;

  const setFilter = (patch: Partial<Filters>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === '' || v === null) next.delete(k);
      else next.set(k, v);
    }
    router.replace(`${pathname}${next.toString() ? `?${next}` : ''}`, { scroll: false });
  };

  React.useEffect(() => {
    if ((filters.q ?? '') !== debounced) setFilter({ q: debounced || undefined });
  }, [debounced]); // eslint-disable-line react-hooks/exhaustive-deps

  const query = { ...filters, direction: filters.direction ?? 'ANY', sort: filters.sort ?? 'createdAt', order: filters.order ?? 'desc', limit: 25 };
  const list = useQuery({
    queryKey: ['transfers', 'list', query, cursors[page]],
    queryFn: () => api<{ items: TransferSummaryDto[]; nextCursor: string | null; total: number }>('/transfers', { query: { ...query, cursor: cursors[page] } }),
    placeholderData: (prev) => prev,
    refetchInterval: 30_000,
  });

  const active = Object.entries(filters).filter(([k, v]) => v && !['sort', 'order', 'q'].includes(k));
  const exportHref = `/api/v1/transfers/export.csv${qs({ ...query, limit: undefined })}`;

  return (
    <>
      <PageHeader
        title="Transfers"
        description="Every stock transfer request across the warehouses you can access, with its full lifecycle."
        actions={
          <>
            <Button variant="outline" asChild>
              <a href={exportHref} download>
                <Download /> Export CSV
              </a>
            </Button>
            {can.write && (
              <Button asChild>
                <Link href="/transfers/new">
                  <Plus /> New transfer
                </Link>
              </Button>
            )}
          </>
        }
      />
      <Section>
        <div className="flex flex-col gap-2 border-b p-3 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search number, SKU, warehouse code or reason" className="pl-8" aria-label="Search transfers" />
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            <Select value={filters.status ?? 'ALL'} onValueChange={(v) => setFilter({ status: v === 'ALL' ? undefined : v })}>
              <SelectTrigger className="sm:w-40" aria-label="Status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All statuses</SelectItem>
                <SelectItem value="ACTIVE">Active (open)</SelectItem>
                <SelectItem value="TERMINAL">Closed</SelectItem>
                {TRANSFER_STATUSES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {titleCase(s)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <WarehouseSelect value={filters.warehouseId} onChange={(v) => setFilter({ warehouseId: v, direction: v ? filters.direction : undefined })} includeAll="All warehouses" className="sm:w-52" />
            {filters.warehouseId && (
              <Select value={filters.direction ?? 'ANY'} onValueChange={(v) => setFilter({ direction: v === 'ANY' ? undefined : v })}>
                <SelectTrigger className="sm:w-32" aria-label="Direction">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ANY">In & out</SelectItem>
                  <SelectItem value="OUTBOUND">Outbound</SelectItem>
                  <SelectItem value="INBOUND">Inbound</SelectItem>
                </SelectContent>
              </Select>
            )}
            <Select value={filters.priority ?? 'ALL'} onValueChange={(v) => setFilter({ priority: v === 'ALL' ? undefined : v })}>
              <SelectTrigger className="sm:w-36" aria-label="Priority">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">Any priority</SelectItem>
                {PRIORITIES.map((p) => (
                  <SelectItem key={p} value={p}>
                    {titleCase(p)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button variant={filters.overdue === 'true' ? 'secondary' : 'outline'} onClick={() => setFilter({ overdue: filters.overdue === 'true' ? undefined : 'true' })} aria-pressed={filters.overdue === 'true'}>
              Overdue only
            </Button>
          </div>
        </div>
        {active.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-b px-3 py-2 text-xs">
            <span className="text-muted-foreground">Filters:</span>
            {active.map(([k, v]) => (
              <button key={k} onClick={() => setFilter({ [k]: undefined })} className="inline-flex items-center gap-1 rounded-md border bg-muted px-1.5 py-0.5 hover:bg-secondary">
                {k}: {k === 'warehouseId' ? 'selected site' : String(v).toLowerCase()} <X className="size-3" aria-label={`Remove ${k} filter`} />
              </button>
            ))}
            <button onClick={() => setFilter({ status: undefined, warehouseId: undefined, direction: undefined, priority: undefined, overdue: undefined })} className="ml-1 text-primary hover:underline">
              Clear all
            </button>
          </div>
        )}
        <DataTable
          caption="Transfers"
          rows={list.data?.items}
          loading={list.isFetching}
          error={list.error}
          onRetry={() => void list.refetch()}
          rowKey={(t) => t.id}
          rowHref={(t) => `/transfers/${t.id}`}
          sort={{ field: query.sort, order: query.order as 'asc' | 'desc' }}
          onSortChange={(s) => setFilter({ sort: s.field, order: s.order })}
          empty={
            <EmptyState
              icon={ArrowLeftRight}
              title="No transfers match"
              description="Try clearing filters or searching for a different number or SKU."
              action={can.write ? <Button asChild size="sm"><Link href="/transfers/new"><Plus /> New transfer</Link></Button> : undefined}
            />
          }
          columns={[
            { key: 'number', header: 'Number', sortField: 'number', cell: (t) => <Code>{t.number}</Code> },
            { key: 'status', header: 'Status', cell: (t) => <StatusBadge status={t.status} /> },
            {
              key: 'lane',
              header: 'Source → destination',
              cell: (t) => (
                <span className="text-[13px]">
                  <Code>{t.source.code}</Code> <span className="text-muted-foreground">→</span> <Code>{t.destination.code}</Code>
                </span>
              ),
            },
            {
              key: 'items',
              header: 'Items',
              hideBelow: 'md',
              cell: (t) => (
                <div className="space-y-0.5">
                  {t.lines.slice(0, 2).map((l) => (
                    <div key={l.lineId} className="flex items-center gap-2 text-xs">
                      <Code>{l.material.sku}</Code>
                      <Qty value={l.quantity} scale={l.material.scale} uom={l.material.uom} />
                    </div>
                  ))}
                  {t.lineCount > 2 && <div className="text-xs text-muted-foreground">+{t.lineCount - 2} more</div>}
                </div>
              ),
            },
            { key: 'priority', header: 'Priority', hideBelow: 'lg', cell: (t) => <PriorityBadge priority={t.priority} /> },
            {
              key: 'neededBy',
              header: 'Needed by',
              sortField: 'neededBy',
              hideBelow: 'lg',
              cell: (t) => (t.neededBy ? <span className={t.overdue ? 'text-xs font-medium text-destructive' : 'text-xs'}>{dateTime(t.neededBy)}{t.overdue ? ' · overdue' : ''}</span> : <span className="text-xs text-muted-foreground">—</span>),
            },
            { key: 'requestedBy', header: 'Requested by', hideBelow: 'lg', cell: (t) => <span className="text-xs">{t.requestedBy.name}</span> },
            { key: 'createdAt', header: 'Created', sortField: 'createdAt', align: 'right', cell: (t) => <span className="text-xs text-muted-foreground" title={dateTime(t.createdAt)}>{relativeTime(t.createdAt)}</span> },
          ]}
        />
        <div className="flex items-center justify-between gap-2 border-t px-3 py-2.5 text-xs text-muted-foreground">
          <span>{list.data ? `${list.data.total.toLocaleString('en-IN')} transfer${list.data.total === 1 ? '' : 's'} · page ${page + 1}` : ' '}</span>
          <div className="flex gap-1">
            <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setCursors((c) => c.slice(0, -1))}>
              <ChevronLeft /> Previous
            </Button>
            <Button variant="outline" size="sm" disabled={!list.data?.nextCursor} onClick={() => setCursors((c) => [...c, list.data!.nextCursor!])}>
              Next <ChevronRight />
            </Button>
          </div>
        </div>
      </Section>
    </>
  );
}

export default function TransfersPage() {
  return (
    <Suspense>
      <TransfersInner />
    </Suspense>
  );
}
