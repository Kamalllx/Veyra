'use client';

import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Search, Warehouse as WarehouseIcon } from 'lucide-react';
import type { WarehouseDto } from '@veyra/contracts';
import { api } from '@/lib/api';
import { titleCase } from '@/lib/utils';
import { PageHeader, Section } from '@/components/app/page';
import { Code, EmptyState, Pill } from '@/components/app/display';
import { DataTable } from '@/components/app/data-table';
import { WarehouseDialog } from '@/components/app/warehouse-form';
import { useDebounced } from '@/components/app/pickers';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/primitives';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/overlays';
import { useAuth } from '@/components/app/auth';

export default function WarehousesPage() {
  const { can, user } = useAuth();
  const [status, setStatus] = React.useState<'ACTIVE' | 'ARCHIVED' | 'ALL'>('ACTIVE');
  const [search, setSearch] = React.useState('');
  const q = useDebounced(search, 250);
  const [open, setOpen] = React.useState(false);
  const list = useQuery({ queryKey: ['warehouses', 'page', status, q], queryFn: () => api<{ items: WarehouseDto[] }>('/warehouses', { query: { status, q } }).then((r) => r.items) });

  return (
    <>
      <PageHeader
        title="Warehouses"
        description="Sites in the material network. Archiving is only possible once a site holds no stock and has no active transfers."
        actions={
          can.admin && (
            <Button onClick={() => setOpen(true)}>
              <Plus /> New warehouse
            </Button>
          )
        }
      />
      <Section>
        <div className="flex flex-col gap-2 border-b p-3 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search code, name or city" className="pl-8" aria-label="Search warehouses" />
          </div>
          <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
            <SelectTrigger className="sm:w-40" aria-label="Status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ACTIVE">Active</SelectItem>
              <SelectItem value="ARCHIVED">Archived</SelectItem>
              <SelectItem value="ALL">All</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <DataTable
          caption="Warehouses"
          rows={list.data}
          loading={list.isFetching}
          error={list.error}
          onRetry={() => void list.refetch()}
          rowKey={(w) => w.id}
          rowHref={(w) => `/warehouses/${w.id}`}
          empty={<EmptyState icon={WarehouseIcon} title="No warehouses found" action={can.admin ? <Button size="sm" onClick={() => setOpen(true)}><Plus /> New warehouse</Button> : undefined} />}
          columns={[
            { key: 'code', header: 'Code', sortValue: (w) => w.code, cell: (w) => <Code>{w.code}</Code> },
            {
              key: 'name',
              header: 'Name',
              sortValue: (w) => w.name,
              cell: (w) => (
                <span className="flex items-center gap-2">
                  {w.name}
                  {user.warehouseIds.includes(w.id) && <Pill tone="primary">Your site</Pill>}
                </span>
              ),
            },
            { key: 'type', header: 'Type', hideBelow: 'md', cell: (w) => <span className="text-xs">{titleCase(w.type)}</span> },
            { key: 'city', header: 'Location', sortValue: (w) => w.address.city, cell: (w) => <span className="text-[13px]">{w.address.city}, {w.address.state}</span> },
            { key: 'caps', header: 'Capabilities', hideBelow: 'lg', cell: (w) => <span className="flex flex-wrap gap-1">{w.capabilities.length ? w.capabilities.map((c) => <Pill key={c}>{titleCase(c)}</Pill>) : <span className="text-xs text-muted-foreground">Standard</span>}</span> },
            { key: 'status', header: 'Status', cell: (w) => <Pill tone={w.status === 'ACTIVE' ? 'success' : 'neutral'}>{titleCase(w.status)}</Pill> },
          ]}
        />
      </Section>
      {open && <WarehouseDialog open onOpenChange={setOpen} />}
    </>
  );
}
