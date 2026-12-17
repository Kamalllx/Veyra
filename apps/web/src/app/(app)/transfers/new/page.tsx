'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Controller, useFieldArray, useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import { Info, Plus, Send, Trash2 } from 'lucide-react';
import { PRIORITIES, formatQuantity, parseQuantity, type InventoryRowDto, type MaterialDto, type Priority, type TransferDto } from '@veyra/contracts';
import { api, errorMessage, newIdempotencyKey, ApiError } from '@/lib/api';
import { titleCase } from '@/lib/utils';
import { useMaterial, useWarehouses } from '@/lib/queries';
import { Field, PageHeader, Section } from '@/components/app/page';
import { Callout, Qty } from '@/components/app/display';
import { MaterialCombobox, QuantityInput, WarehouseSelect } from '@/components/app/pickers';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/primitives';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/overlays';
import { useAuth } from '@/components/app/auth';

interface LineForm {
  material: MaterialDto | null;
  lotNumber: string;
  quantity: string;
}

interface FormValues {
  sourceWarehouseId: string;
  destinationWarehouseId: string;
  priority: Priority;
  neededBy: string;
  reason: string;
  notes: string;
  lines: LineForm[];
}

function LineAvailability({ sourceId, material, lotNumber, quantity }: { sourceId?: string; material: MaterialDto | null; lotNumber: string; quantity: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ['inventory', 'availability', sourceId, material?.id],
    queryFn: () => api<{ items: InventoryRowDto[] }>('/inventory', { query: { warehouseId: sourceId, materialId: material!.id, limit: 50 } }).then((r) => r.items),
    enabled: !!sourceId && !!material,
  });
  if (!sourceId || !material) return <span className="text-xs text-muted-foreground">Select source and material</span>;
  if (isLoading) return <span className="text-xs text-muted-foreground">Checking…</span>;
  const rows = (data ?? []).filter((r) => material.trackingMode !== 'LOT' || !lotNumber || r.lotKey === lotNumber);
  const available = rows.reduce((s, r) => s + r.available, 0);
  const parsed = quantity ? parseQuantity(quantity, material.scale) : null;
  const short = parsed?.ok && parsed.value > available;
  return (
    <span className={`text-xs ${short ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>
      <Qty value={available} scale={material.scale} uom={material.uom} className={short ? 'text-destructive' : ''} /> available{short ? ' — insufficient' : ''}
    </span>
  );
}

function LotSelect({ sourceId, material, value, onChange }: { sourceId?: string; material: MaterialDto | null; value: string; onChange: (v: string) => void }) {
  const { data } = useQuery({
    queryKey: ['inventory', 'lots', sourceId, material?.id],
    queryFn: () => api<{ items: InventoryRowDto[] }>('/inventory', { query: { warehouseId: sourceId, materialId: material!.id, limit: 50 } }).then((r) => r.items),
    enabled: !!sourceId && !!material && material.trackingMode === 'LOT',
  });
  if (!material || material.trackingMode !== 'LOT') return <span className="text-xs text-muted-foreground">Not lot-tracked</span>;
  return (
    <Select value={value || undefined} onValueChange={onChange}>
      <SelectTrigger aria-label="Lot" className="h-9">
        <SelectValue placeholder="Choose lot" />
      </SelectTrigger>
      <SelectContent>
        {(data ?? [])
          .filter((r) => r.available > 0)
          .map((r) => (
            <SelectItem key={r.lotKey} value={r.lotKey}>
              {r.lotKey} · {formatQuantity(r.available, material.scale)} {material.uom}
            </SelectItem>
          ))}
      </SelectContent>
    </Select>
  );
}

function NewTransferInner() {
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const { user, can } = useAuth();
  const warehouses = useWarehouses();
  const [idempotencyKey, setKey] = React.useState(newIdempotencyKey);
  const [serverError, setServerError] = React.useState<{ message: string; details?: unknown } | null>(null);
  const prefillMaterial = useMaterial(params.get('materialId') ?? undefined);

  const form = useForm<FormValues>({
    defaultValues: {
      sourceWarehouseId: params.get('source') ?? '',
      destinationWarehouseId: params.get('destination') ?? (user.role !== 'ADMIN' && user.warehouseIds.length === 1 ? user.warehouseIds[0]! : ''),
      priority: 'NORMAL',
      neededBy: '',
      reason: '',
      notes: '',
      lines: [{ material: null, lotNumber: '', quantity: params.get('quantity') ?? '' }],
    },
  });
  const lines = useFieldArray({ control: form.control, name: 'lines' });
  const source = useWatch({ control: form.control, name: 'sourceWarehouseId' });
  const destination = useWatch({ control: form.control, name: 'destinationWarehouseId' });
  const watchedLines = useWatch({ control: form.control, name: 'lines' });

  React.useEffect(() => {
    if (prefillMaterial.data && !form.getValues('lines.0.material')) form.setValue('lines.0.material', prefillMaterial.data);
  }, [prefillMaterial.data, form]);

  const create = useMutation({
    mutationFn: (body: unknown) => api<TransferDto>('/transfers', { method: 'POST', body, idempotencyKey }),
    onSuccess: (t) => {
      toast.success(`${t.number} requested`, { description: 'Waiting for source approval. No stock has been reserved yet.' });
      void qc.invalidateQueries({ queryKey: ['transfers'] });
      setKey(newIdempotencyKey());
      router.push(`/transfers/${t.id}`);
    },
    onError: (err) => setServerError({ message: errorMessage(err), details: err instanceof ApiError ? err.details : undefined }),
  });

  const onSubmit = form.handleSubmit((v) => {
    setServerError(null);
    let ok = true;
    const linesOut = v.lines.map((l, i) => {
      if (!l.material) {
        form.setError(`lines.${i}.material`, { message: 'Choose a material' });
        ok = false;
        return null;
      }
      const q = parseQuantity(l.quantity, l.material.scale);
      if (!q.ok || q.value <= 0) {
        form.setError(`lines.${i}.quantity`, { message: q.ok ? 'Must be greater than zero' : q.error });
        ok = false;
        return null;
      }
      if (l.material.trackingMode === 'LOT' && !l.lotNumber) {
        form.setError(`lines.${i}.lotNumber`, { message: 'Choose a lot' });
        ok = false;
      }
      return { materialId: l.material.id, quantity: q.value, ...(l.material.trackingMode === 'LOT' && l.lotNumber ? { lotNumber: l.lotNumber } : {}) };
    });
    if (!v.sourceWarehouseId) {
      form.setError('sourceWarehouseId', { message: 'Choose a source' });
      ok = false;
    }
    if (!v.destinationWarehouseId) {
      form.setError('destinationWarehouseId', { message: 'Choose a destination' });
      ok = false;
    }
    if (v.sourceWarehouseId && v.sourceWarehouseId === v.destinationWarehouseId) {
      form.setError('destinationWarehouseId', { message: 'Must differ from the source' });
      ok = false;
    }
    const keys = linesOut.filter(Boolean).map((l) => `${l!.materialId}:${l!.lotNumber ?? ''}`);
    if (new Set(keys).size !== keys.length) {
      setServerError({ message: 'The same material/lot appears on two lines — combine them into one line.' });
      ok = false;
    }
    if (!ok) return;
    create.mutate({
      sourceWarehouseId: v.sourceWarehouseId,
      destinationWarehouseId: v.destinationWarehouseId,
      priority: v.priority,
      ...(v.neededBy ? { neededBy: new Date(v.neededBy).toISOString() } : {}),
      ...(v.reason ? { reason: v.reason } : {}),
      ...(v.notes ? { notes: v.notes } : {}),
      lines: linesOut,
    });
  });

  const scoped = !source || !destination || can.admin || user.warehouseIds.includes(source) || user.warehouseIds.includes(destination);
  const srcWarehouse = warehouses.data?.find((w) => w.id === source);
  const dstWarehouse = warehouses.data?.find((w) => w.id === destination);

  if (!can.write) {
    return (
      <>
        <PageHeader title="New transfer request" crumbs={[{ label: 'Transfers', href: '/transfers' }, { label: 'New' }]} />
        <Callout tone="warning" title="Read-only role">Auditors can review transfers but cannot request them.</Callout>
      </>
    );
  }

  return (
    <form onSubmit={onSubmit} noValidate>
      <PageHeader
        title="New transfer request"
        description="Requesting does not move or reserve stock. The source manager approves (reserving stock atomically), then dispatch, receipt and completion follow."
        crumbs={[{ label: 'Transfers', href: '/transfers' }, { label: 'New request' }]}
        actions={
          <>
            <Button type="button" variant="outline" onClick={() => router.back()}>
              Cancel
            </Button>
            <Button type="submit" loading={create.isPending}>
              <Send /> Submit request
            </Button>
          </>
        }
      />
      {serverError && (
        <Callout tone="danger" title="The request was not created" className="mb-4">
          {serverError.message}
        </Callout>
      )}
      {!scoped && (
        <Callout tone="warning" className="mb-4" title="Outside your warehouse access">
          You can only request transfers into or out of warehouses you are assigned to. The server will reject this request.
        </Callout>
      )}
      <div className="grid gap-4 xl:grid-cols-3">
        <Section title="Route and priority" className="xl:col-span-1">
          <div className="grid gap-4 p-4">
            <Field label="Source warehouse" htmlFor="src" error={form.formState.errors.sourceWarehouseId?.message}>
              <Controller control={form.control} name="sourceWarehouseId" render={({ field }) => <WarehouseSelect id="src" value={field.value || undefined} onChange={(v) => field.onChange(v ?? '')} invalid={!!form.formState.errors.sourceWarehouseId} />} />
            </Field>
            <Field
              label="Destination warehouse"
              htmlFor="dst"
              error={form.formState.errors.destinationWarehouseId?.message}
              hint={dstWarehouse && dstWarehouse.capabilities.length ? `Rated for ${dstWarehouse.capabilities.join(', ').toLowerCase()}` : undefined}
            >
              <Controller
                control={form.control}
                name="destinationWarehouseId"
                render={({ field }) => <WarehouseSelect id="dst" value={field.value || undefined} onChange={(v) => field.onChange(v ?? '')} filter={(w) => w.id !== source} invalid={!!form.formState.errors.destinationWarehouseId} />}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Priority" htmlFor="priority">
                <Controller
                  control={form.control}
                  name="priority"
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger id="priority">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PRIORITIES.map((p) => (
                          <SelectItem key={p} value={p}>
                            {titleCase(p)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </Field>
              <Field label="Needed by" htmlFor="neededBy">
                <Input id="neededBy" type="datetime-local" {...form.register('neededBy')} />
              </Field>
            </div>
            <Field label="Reason" htmlFor="reason" hint="Shown to approvers and in the audit trail">
              <Input id="reason" maxLength={500} placeholder="e.g. Line 3 replenishment" {...form.register('reason')} />
            </Field>
            <Field label="Notes" htmlFor="notes">
              <Textarea id="notes" maxLength={2000} rows={3} {...form.register('notes')} />
            </Field>
          </div>
        </Section>
        <Section
          title="Lines"
          description={srcWarehouse ? `Availability shown at ${srcWarehouse.code} (on-hand minus reserved).` : 'Choose a source to see availability.'}
          className="xl:col-span-2"
          actions={
            <Button type="button" variant="outline" size="sm" onClick={() => lines.append({ material: null, lotNumber: '', quantity: '' })} disabled={lines.fields.length >= 50}>
              <Plus /> Add line
            </Button>
          }
        >
          <div className="divide-y">
            {lines.fields.map((f, i) => {
              const line = watchedLines[i];
              const errs = form.formState.errors.lines?.[i];
              return (
                <div key={f.id} className="grid gap-3 p-4 md:grid-cols-[1.6fr_0.9fr_0.9fr_auto] md:items-start">
                  <Field label={`Material · line ${i + 1}`} htmlFor={`m-${i}`} error={errs?.material?.message}>
                    <Controller
                      control={form.control}
                      name={`lines.${i}.material`}
                      render={({ field }) => (
                        <MaterialCombobox
                          id={`m-${i}`}
                          value={field.value}
                          onChange={(m) => {
                            field.onChange(m);
                            form.setValue(`lines.${i}.lotNumber`, '');
                            form.clearErrors(`lines.${i}.material`);
                          }}
                          invalid={!!errs?.material}
                        />
                      )}
                    />
                  </Field>
                  <Field label="Lot" htmlFor={`l-${i}`} error={errs?.lotNumber?.message}>
                    <Controller control={form.control} name={`lines.${i}.lotNumber`} render={({ field }) => <LotSelect sourceId={source || undefined} material={line?.material ?? null} value={field.value} onChange={field.onChange} />} />
                  </Field>
                  <Field label="Quantity" htmlFor={`q-${i}`} error={errs?.quantity?.message} hint={<LineAvailability sourceId={source || undefined} material={line?.material ?? null} lotNumber={line?.lotNumber ?? ''} quantity={line?.quantity ?? ''} />}>
                    <Controller
                      control={form.control}
                      name={`lines.${i}.quantity`}
                      render={({ field }) => <QuantityInput id={`q-${i}`} value={field.value} onChange={(v) => { field.onChange(v); form.clearErrors(`lines.${i}.quantity`); }} scale={line?.material?.scale ?? 0} uom={line?.material?.uom} invalid={!!errs?.quantity} />}
                    />
                  </Field>
                  <div className="md:pt-6">
                    <Button type="button" variant="ghost" size="icon" onClick={() => lines.remove(i)} disabled={lines.fields.length === 1} aria-label={`Remove line ${i + 1}`}>
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex items-start gap-2 border-t bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            Quantities are validated server-side in the material’s smallest unit; discrete units accept whole numbers only. Availability is re-checked atomically at approval.
          </div>
        </Section>
      </div>
    </form>
  );
}

export default function NewTransferPage() {
  return (
    <Suspense>
      <NewTransferInner />
    </Suspense>
  );
}
