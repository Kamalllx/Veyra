'use client';

import * as React from 'react';
import Link from 'next/link';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FileSearch, Package, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { DEFAULT_SCALE, HANDLING_CAPABILITIES, MATERIAL_CATEGORIES, UOMS, UOM_LABELS, formatQuantity, parseQuantity, type HandlingCapability, type InventoryRowDto, type MaterialDto, type Uom } from '@veyra/contracts';
import { api, errorMessage } from '@/lib/api';
import { titleCase } from '@/lib/utils';
import { useMaterial } from '@/lib/queries';
import { DefinitionList, Field, PageHeader, Section } from '@/components/app/page';
import { Callout, Code, EmptyState, HealthBadge, LoadingRows, Pill, Qty } from '@/components/app/display';
import { DataTable } from '@/components/app/data-table';
import { QuantityInput, useDebounced } from '@/components/app/pickers';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Textarea } from '@/components/ui/primitives';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SheetContent } from '@/components/ui/overlays';
import { useAuth } from '@/components/app/auth';

interface Draft {
  sku: string;
  name: string;
  category: string;
  description: string;
  uom: Uom;
  trackingMode: 'NONE' | 'LOT';
  handlingRequirements: HandlingCapability[];
  safety: string;
  target: string;
  freightFactor: string;
  specs: { key: string; value: string }[];
}

function MaterialDialog({ open, onOpenChange, material }: { open: boolean; onOpenChange: (o: boolean) => void; material?: MaterialDto }) {
  const qc = useQueryClient();
  const editing = !!material;
  const [d, setD] = React.useState<Draft | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!open) return;
    setError(null);
    setD({
      sku: material?.sku ?? '',
      name: material?.name ?? '',
      category: material?.category ?? 'Bearings',
      description: material?.description ?? '',
      uom: material?.uom ?? 'PCS',
      trackingMode: material?.trackingMode ?? 'NONE',
      handlingRequirements: material?.handlingRequirements ?? [],
      safety: material ? formatQuantity(material.defaultSafetyStock, material.scale, { grouping: false }) : '0',
      target: material ? formatQuantity(material.defaultTargetStock, material.scale, { grouping: false }) : '0',
      freightFactor: material ? String(material.freightFactorBp / 10_000) : '1',
      specs: material?.specifications ?? [],
    });
  }, [open, material]);

  const save = useMutation({
    mutationFn: (body: unknown) => (editing ? api<MaterialDto>(`/materials/${material!.id}`, { method: 'PATCH', body }) : api<MaterialDto>('/materials', { method: 'POST', body })),
    onSuccess: (m) => {
      toast.success(editing ? `${m.sku} updated` : `${m.sku} created`);
      void qc.invalidateQueries({ queryKey: ['materials'] });
      void qc.invalidateQueries({ queryKey: ['material', m.id] });
      onOpenChange(false);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  if (!d) return null;
  const scale = material?.scale ?? DEFAULT_SCALE[d.uom];
  const submit = () => {
    setError(null);
    const s = parseQuantity(d.safety || '0', scale);
    const t = parseQuantity(d.target || '0', scale);
    if (!s.ok || !t.ok) return setError(!s.ok ? `Safety stock: ${s.error}` : `Target stock: ${(t as { error: string }).error}`);
    const factor = Number(d.freightFactor);
    if (!Number.isFinite(factor) || factor < 0.01 || factor > 100) return setError('Freight factor must be between 0.01 and 100');
    const common = {
      name: d.name,
      category: d.category,
      description: d.description || undefined,
      handlingRequirements: d.handlingRequirements,
      defaultSafetyStock: s.value,
      defaultTargetStock: t.value,
      freightFactorBp: Math.round(factor * 10_000),
      specifications: d.specs.filter((x) => x.key && x.value),
    };
    save.mutate(editing ? { ...common, expectedVersion: material!.version } : { ...common, sku: d.sku, uom: d.uom, trackingMode: d.trackingMode });
  };
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => (x ? { ...x, [k]: v } : x));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit ${material!.sku}` : 'New material'}</DialogTitle>
          <DialogDescription>SKU, unit of measure and lot tracking are fixed after creation because the ledger depends on them.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="SKU" htmlFor="m-sku" hint="3–40 chars, e.g. BRG-6205">
            <Input id="m-sku" value={d.sku} disabled={editing} onChange={(e) => set('sku', e.target.value.toUpperCase())} className="font-mono" />
          </Field>
          <Field label="Name" htmlFor="m-name">
            <Input id="m-name" value={d.name} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label="Category" htmlFor="m-cat">
            <Select value={d.category} onValueChange={(v) => set('category', v)}>
              <SelectTrigger id="m-cat">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MATERIAL_CATEGORIES.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Unit" htmlFor="m-uom">
              <Select value={d.uom} onValueChange={(v) => set('uom', v as Uom)} disabled={editing}>
                <SelectTrigger id="m-uom">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {UOMS.map((u) => (
                    <SelectItem key={u} value={u}>
                      {u} ({UOM_LABELS[u]})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Tracking" htmlFor="m-track">
              <Select value={d.trackingMode} onValueChange={(v) => set('trackingMode', v as 'NONE' | 'LOT')} disabled={editing}>
                <SelectTrigger id="m-track">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="NONE">Untracked</SelectItem>
                  <SelectItem value="LOT">Lot / batch</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>
          <Field label="Default safety stock" htmlFor="m-safety" hint={`Precision: ${scale} decimal place${scale === 1 ? '' : 's'}`}>
            <QuantityInput id="m-safety" value={d.safety} onChange={(v) => set('safety', v)} scale={scale} uom={d.uom} />
          </Field>
          <Field label="Default target stock" htmlFor="m-target">
            <QuantityInput id="m-target" value={d.target} onChange={(v) => set('target', v)} scale={scale} uom={d.uom} />
          </Field>
          <Field label="Freight factor" htmlFor="m-freight" hint="Multiplies route cost per unit (1 = standard)">
            <Input id="m-freight" inputMode="decimal" value={d.freightFactor} onChange={(e) => set('freightFactor', e.target.value)} className="font-mono" />
          </Field>
          <fieldset>
            <legend className="mb-2 text-[13px] font-medium">Handling requirements</legend>
            <div className="grid grid-cols-2 gap-2">
              {HANDLING_CAPABILITIES.map((c) => (
                <label key={c} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={d.handlingRequirements.includes(c)} onCheckedChange={(on) => set('handlingRequirements', on ? [...d.handlingRequirements, c] : d.handlingRequirements.filter((x) => x !== c))} />
                  {titleCase(c)}
                </label>
              ))}
            </div>
          </fieldset>
          <Field label="Description" htmlFor="m-desc" className="sm:col-span-2">
            <Textarea id="m-desc" rows={2} value={d.description} onChange={(e) => set('description', e.target.value)} />
          </Field>
          <div className="sm:col-span-2">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[13px] font-medium">Specifications</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => set('specs', [...d.specs, { key: '', value: '' }])} disabled={d.specs.length >= 20}>
                <Plus /> Add
              </Button>
            </div>
            <div className="space-y-2">
              {d.specs.map((s, i) => (
                <div key={i} className="flex gap-2">
                  <Input placeholder="Attribute" value={s.key} onChange={(e) => set('specs', d.specs.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} aria-label={`Specification ${i + 1} name`} />
                  <Input placeholder="Value" value={s.value} onChange={(e) => set('specs', d.specs.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} aria-label={`Specification ${i + 1} value`} />
                  <Button variant="ghost" size="icon" onClick={() => set('specs', d.specs.filter((_, j) => j !== i))} aria-label="Remove specification">
                    <Trash2 />
                  </Button>
                </div>
              ))}
            </div>
          </div>
        </div>
        {error && <Callout tone="danger" title="Not saved">{error}</Callout>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} loading={save.isPending}>
            {editing ? 'Save changes' : 'Create material'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MaterialSheet({ id, onClose, onEdit }: { id: string | null; onClose: () => void; onEdit: (m: MaterialDto) => void }) {
  const { can } = useAuth();
  const m = useMaterial(id ?? undefined);
  const stock = useQuery({ queryKey: ['inventory', 'material', id], queryFn: () => api<{ items: InventoryRowDto[] }>('/inventory', { query: { materialId: id!, limit: 200 } }).then((r) => r.items), enabled: !!id });
  return (
    <Dialog open={!!id} onOpenChange={(o) => !o && onClose()}>
      <SheetContent>
        <DialogTitle className="text-base font-semibold">{m.data ? m.data.sku : 'Material'}</DialogTitle>
        {!m.data ? (
          <LoadingRows />
        ) : (
          <div className="space-y-5">
            <div>
              <p className="text-sm">{m.data.name}</p>
              {m.data.description && <p className="mt-1 text-sm text-muted-foreground">{m.data.description}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" asChild>
                <Link href={`/traceability?materialId=${m.data.id}`}>
                  <FileSearch /> Traceability
                </Link>
              </Button>
              {can.admin && (
                <Button size="sm" variant="outline" onClick={() => onEdit(m.data!)}>
                  <Pencil /> Edit
                </Button>
              )}
            </div>
            <DefinitionList
              items={[
                { label: 'Category', value: m.data.category },
                { label: 'Unit', value: `${m.data.uom} · ${m.data.scale} decimal place${m.data.scale === 1 ? '' : 's'}` },
                { label: 'Tracking', value: m.data.trackingMode === 'LOT' ? 'Lot / batch' : 'Untracked' },
                { label: 'Handling', value: m.data.handlingRequirements.length ? m.data.handlingRequirements.map(titleCase).join(', ') : 'Standard' },
                { label: 'Default safety / target', value: <span><Qty value={m.data.defaultSafetyStock} scale={m.data.scale} /> / <Qty value={m.data.defaultTargetStock} scale={m.data.scale} uom={m.data.uom} /></span> },
                { label: 'Freight factor', value: (m.data.freightFactorBp / 10_000).toFixed(2) },
              ]}
            />
            {m.data.specifications.length > 0 && (
              <div>
                <h3 className="mb-2 text-sm font-semibold">Specifications</h3>
                <dl className="divide-y rounded-lg border text-sm">
                  {m.data.specifications.map((s) => (
                    <div key={s.key} className="flex justify-between gap-3 px-3 py-2">
                      <dt className="text-muted-foreground">{s.key}</dt>
                      <dd>{s.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
            {m.data.lots.length > 0 && (
              <div>
                <h3 className="mb-2 text-sm font-semibold">Lots</h3>
                <div className="flex flex-wrap gap-1.5">
                  {m.data.lots.map((l) => (
                    <Link key={l.lotNumber} href={`/traceability?materialId=${m.data!.id}&lotKey=${l.lotNumber}`} className="rounded-md border px-2 py-1 font-mono text-xs hover:bg-muted">
                      {l.lotNumber}
                    </Link>
                  ))}
                </div>
              </div>
            )}
            <div>
              <h3 className="mb-2 text-sm font-semibold">Network stock</h3>
              <div className="rounded-lg border">
                <DataTable
                  rows={stock.data}
                  loading={stock.isLoading}
                  rowKey={(r) => r.id}
                  dense
                  empty={<p className="py-6 text-center text-sm text-muted-foreground">Not stocked anywhere yet</p>}
                  columns={[
                    { key: 'w', header: 'Warehouse', cell: (r) => <span><Code>{r.warehouse.code}</Code>{r.lotKey !== 'UNTRACKED' && <span className="ml-1 font-mono text-[10.5px] text-muted-foreground">{r.lotKey}</span>}</span> },
                    { key: 'a', header: 'Available', align: 'right', cell: (r) => <Qty value={r.available} scale={r.material.scale} uom={r.material.uom} /> },
                    { key: 'h', header: 'Health', cell: (r) => <HealthBadge health={r.health} /> },
                  ]}
                />
              </div>
            </div>
          </div>
        )}
      </SheetContent>
    </Dialog>
  );
}

export default function MaterialsPage() {
  const { can } = useAuth();
  const [search, setSearch] = React.useState('');
  const q = useDebounced(search, 250);
  const [category, setCategory] = React.useState<string | undefined>();
  const [active, setActive] = React.useState<'true' | 'false' | 'all'>('true');
  const [dialog, setDialog] = React.useState<{ open: boolean; material?: MaterialDto }>({ open: false });
  const [sheetId, setSheetId] = React.useState<string | null>(null);
  const categories = useQuery({ queryKey: ['materials', 'categories'], queryFn: () => api<{ items: string[] }>('/materials/categories').then((r) => r.items) });
  const list = useInfiniteQuery({
    queryKey: ['materials', 'page', q, category, active],
    queryFn: ({ pageParam }) => api<{ items: MaterialDto[]; nextCursor: string | null }>('/materials', { query: { q, category, active, limit: 50, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (l) => l.nextCursor ?? undefined,
  });
  const rows = list.data?.pages.flatMap((p) => p.items);
  return (
    <>
      <PageHeader
        title="Materials"
        description="The material master: identity, unit precision, lot tracking, handling requirements and default stock policy."
        actions={can.admin && <Button onClick={() => setDialog({ open: true })}><Plus /> New material</Button>}
      />
      <Section>
        <div className="flex flex-col gap-2 border-b p-3 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search SKU, name or category" className="pl-8" aria-label="Search materials" />
          </div>
          <Select value={category ?? 'ALL'} onValueChange={(v) => setCategory(v === 'ALL' ? undefined : v)}>
            <SelectTrigger className="sm:w-44" aria-label="Category">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All categories</SelectItem>
              {(categories.data ?? []).map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={active} onValueChange={(v) => setActive(v as typeof active)}>
            <SelectTrigger className="sm:w-32" aria-label="Status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="true">Active</SelectItem>
              <SelectItem value="false">Inactive</SelectItem>
              <SelectItem value="all">All</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <DataTable
          caption="Materials"
          rows={rows}
          loading={list.isFetching && !list.isFetchingNextPage}
          error={list.error}
          onRetry={() => void list.refetch()}
          rowKey={(m) => m.id}
          onRowClick={(m) => setSheetId(m.id)}
          empty={<EmptyState icon={Package} title="No materials found" />}
          columns={[
            { key: 'sku', header: 'SKU', sortValue: (m) => m.sku, cell: (m) => <Code>{m.sku}</Code> },
            { key: 'name', header: 'Name', sortValue: (m) => m.name, cell: (m) => <span className="text-[13px]">{m.name}</span> },
            { key: 'cat', header: 'Category', hideBelow: 'md', sortValue: (m) => m.category, cell: (m) => <span className="text-xs">{m.category}</span> },
            { key: 'uom', header: 'Unit', cell: (m) => <span className="font-mono text-xs">{m.uom}</span> },
            { key: 'track', header: 'Tracking', hideBelow: 'lg', cell: (m) => (m.trackingMode === 'LOT' ? <Pill tone="info">Lot</Pill> : <span className="text-xs text-muted-foreground">—</span>) },
            { key: 'handling', header: 'Handling', hideBelow: 'lg', cell: (m) => <span className="flex flex-wrap gap-1">{m.handlingRequirements.map((h) => <Pill key={h} tone="warning">{titleCase(h)}</Pill>)}</span> },
            { key: 'levels', header: 'Default safety / target', hideBelow: 'md', align: 'right', cell: (m) => <span className="text-xs"><Qty value={m.defaultSafetyStock} scale={m.scale} /> / <Qty value={m.defaultTargetStock} scale={m.scale} /></span> },
            { key: 'status', header: 'Status', cell: (m) => <Pill tone={m.active ? 'success' : 'neutral'}>{m.active ? 'Active' : 'Inactive'}</Pill> },
          ]}
        />
        {list.hasNextPage && (
          <div className="border-t p-2.5 text-right">
            <Button variant="outline" size="sm" onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage}>
              Load more
            </Button>
          </div>
        )}
      </Section>
      <MaterialDialog open={dialog.open} material={dialog.material} onOpenChange={(o) => setDialog((d) => ({ ...d, open: o }))} />
      <MaterialSheet
        id={sheetId}
        onClose={() => setSheetId(null)}
        onEdit={(m) => {
          setSheetId(null);
          setDialog({ open: true, material: m });
        }}
      />
    </>
  );
}
