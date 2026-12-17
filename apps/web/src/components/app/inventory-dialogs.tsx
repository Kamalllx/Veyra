'use client';

import * as React from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, ShieldAlert } from 'lucide-react';
import { ADJUSTMENT_LABELS, ADJUSTMENT_TYPES, formatQuantity, parseQuantity, type AdjustmentType, type InventoryRowDto, type MaterialDto, type MovementDto } from '@veyra/contracts';
import { api, errorMessage, newIdempotencyKey } from '@/lib/api';
import { dateTime, titleCase } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/primitives';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SheetContent } from '@/components/ui/overlays';
import { Dialog as SheetRoot } from '@/components/ui/overlays';
import { DialogTitle as SheetTitle } from '@/components/ui/overlays';
import { Field, DefinitionList } from './page';
import { Callout, Code, HealthBadge, LoadingRows, Qty, StockBar } from './display';
import { MaterialCombobox, QuantityInput, WarehouseSelect } from './pickers';
import { DataTable } from './data-table';
import { useAuth } from './auth';

const HINT: Record<AdjustmentType, string> = {
  OPENING_BALANCE: 'Initial stock for a position that has never held stock.',
  GOODS_RECEIPT: 'Stock received from a supplier or production. Adds to on-hand.',
  GOODS_ISSUE: 'Stock issued to production or a customer. Cannot reduce below reserved stock.',
  DAMAGE_WRITE_OFF: 'Damaged or scrapped stock removed from book inventory.',
  CYCLE_COUNT: 'Enter the physically counted quantity; the difference is posted as a correction.',
  CORRECTION: 'Signed correction of book stock (operations admin only).',
};

export function AdjustmentDialog({ open, onOpenChange, preset }: { open: boolean; onOpenChange: (o: boolean) => void; preset?: { warehouseId?: string; material?: MaterialDto | null; lotKey?: string } }) {
  const qc = useQueryClient();
  const { can, user } = useAuth();
  const [warehouseId, setWarehouseId] = React.useState<string | undefined>(preset?.warehouseId);
  const [material, setMaterial] = React.useState<MaterialDto | null>(preset?.material ?? null);
  const [type, setType] = React.useState<AdjustmentType>('GOODS_RECEIPT');
  const [quantity, setQuantity] = React.useState('');
  const [direction, setDirection] = React.useState<'+' | '-'>('+');
  const [lot, setLot] = React.useState(preset?.lotKey && preset.lotKey !== 'UNTRACKED' ? preset.lotKey : '');
  const [reason, setReason] = React.useState('');
  const [reference, setReference] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [key, setKey] = React.useState(newIdempotencyKey);

  React.useEffect(() => {
    if (open) {
      setWarehouseId(preset?.warehouseId);
      setMaterial(preset?.material ?? null);
      setLot(preset?.lotKey && preset.lotKey !== 'UNTRACKED' ? preset.lotKey : '');
      setQuantity('');
      setReason('');
      setReference('');
      setError(null);
      setKey(newIdempotencyKey());
    }
  }, [open, preset?.warehouseId, preset?.material, preset?.lotKey]);

  const allowedTypes = ADJUSTMENT_TYPES.filter((t) => t !== 'CORRECTION' || can.admin);
  const run = useMutation({
    mutationFn: (body: unknown) => api<{ inventory: InventoryRowDto; movement: MovementDto }>('/inventory/adjustments', { method: 'POST', body, idempotencyKey: key }),
    onSuccess: (r) => {
      toast.success(`${ADJUSTMENT_LABELS[type]} posted`, { description: `${r.inventory.warehouse.code} · ${r.inventory.material.sku}: on-hand now ${formatQuantity(r.inventory.onHand, r.inventory.material.scale)} ${r.inventory.material.uom}` });
      void qc.invalidateQueries({ queryKey: ['inventory'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      onOpenChange(false);
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const submit = () => {
    setError(null);
    if (!warehouseId || !material) return setError('Choose a warehouse and a material.');
    if (!can.admin && !can.manage(warehouseId)) return setError('You can only adjust stock at warehouses you manage.');
    const q = parseQuantity(quantity || '', material.scale);
    if (!q.ok) return setError(q.error);
    if (type !== 'CYCLE_COUNT' && q.value === 0) return setError('Quantity must be greater than zero.');
    if (reason.trim().length < 3) return setError('A reason is required for every adjustment.');
    if (material.trackingMode === 'LOT' && !lot.trim()) return setError(`${material.sku} is lot-tracked — enter a lot number.`);
    run.mutate({
      warehouseId,
      materialId: material.id,
      type,
      ...(type === 'CORRECTION' ? { delta: direction === '-' ? -q.value : q.value } : { quantity: q.value }),
      reason: reason.trim(),
      ...(reference ? { reference } : {}),
      ...(material.trackingMode === 'LOT' ? { lotNumber: lot.trim().toUpperCase() } : {}),
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Stock adjustment</DialogTitle>
          <DialogDescription>A controlled, audited command — never a direct edit of on-hand stock. Every adjustment posts an immutable ledger movement.</DialogDescription>
        </DialogHeader>
        {!can.admin && user.role !== 'WAREHOUSE_MANAGER' && <Callout tone="warning" icon={ShieldAlert} title="Not permitted">Only warehouse managers and operations admins can adjust stock.</Callout>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Warehouse" htmlFor="adj-w">
            <WarehouseSelect id="adj-w" value={warehouseId} onChange={setWarehouseId} filter={(w) => can.admin || can.manage(w.id)} />
          </Field>
          <Field label="Material" htmlFor="adj-m">
            <MaterialCombobox id="adj-m" value={material} onChange={setMaterial} />
          </Field>
          <Field label="Type" htmlFor="adj-t" hint={HINT[type]}>
            <Select value={type} onValueChange={(v) => setType(v as AdjustmentType)}>
              <SelectTrigger id="adj-t">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {allowedTypes.map((t) => (
                  <SelectItem key={t} value={t}>
                    {ADJUSTMENT_LABELS[t]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label={type === 'CYCLE_COUNT' ? 'Counted quantity' : 'Quantity'} htmlFor="adj-q">
            <div className="flex gap-2">
              {type === 'CORRECTION' && (
                <Select value={direction} onValueChange={(v) => setDirection(v as '+' | '-')}>
                  <SelectTrigger className="w-20" aria-label="Direction">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="+">+ Add</SelectItem>
                    <SelectItem value="-">− Remove</SelectItem>
                  </SelectContent>
                </Select>
              )}
              <QuantityInput id="adj-q" value={quantity} onChange={setQuantity} scale={material?.scale ?? 0} uom={material?.uom} className="flex-1" />
            </div>
          </Field>
          {material?.trackingMode === 'LOT' && (
            <Field label="Lot number" htmlFor="adj-lot" hint="Existing lot or a new heat/batch number">
              <Input id="adj-lot" value={lot} onChange={(e) => setLot(e.target.value)} maxLength={40} className="font-mono uppercase" />
            </Field>
          )}
          <Field label="Reference" htmlFor="adj-ref" hint="GRN, issue slip or count sheet number">
            <Input id="adj-ref" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} />
          </Field>
          <Field label="Reason" htmlFor="adj-reason" className="sm:col-span-2">
            <Textarea id="adj-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={2} />
          </Field>
        </div>
        {error && <Callout tone="danger" title="Not posted">{error}</Callout>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} loading={run.isPending}>
            Post adjustment
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PolicyDialog({ row, onOpenChange }: { row: InventoryRowDto | null; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [safety, setSafety] = React.useState('');
  const [target, setTarget] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (row) {
      setSafety(formatQuantity(row.safetyStock, row.material.scale, { grouping: false }));
      setTarget(formatQuantity(row.targetStock, row.material.scale, { grouping: false }));
      setError(null);
    }
  }, [row]);
  const run = useMutation({
    mutationFn: (body: unknown) => api<InventoryRowDto>(`/inventory/${row!.id}/policy`, { method: 'PUT', body }),
    onSuccess: () => {
      toast.success('Stock levels updated');
      void qc.invalidateQueries({ queryKey: ['inventory'] });
      onOpenChange(false);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  if (!row) return null;
  const submit = () => {
    const s = parseQuantity(safety || '0', row.material.scale);
    const t = parseQuantity(target || '0', row.material.scale);
    if (!s.ok || !t.ok) return setError(!s.ok ? s.error : (t as { error: string }).error);
    if (t.value < s.value) return setError('Target must be at least the safety stock.');
    run.mutate({ safetyStock: s.value, targetStock: t.value, expectedVersion: row.version });
  };
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Stock levels</DialogTitle>
          <DialogDescription>
            <Code>{row.warehouse.code}</Code> · <Code>{row.material.sku}</Code>
            {row.lotKey !== 'UNTRACKED' ? ` · lot ${row.lotKey}` : ''}. Drives shortage alerts and donor floors for rebalancing.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Safety stock" htmlFor="pol-s">
            <QuantityInput id="pol-s" value={safety} onChange={setSafety} scale={row.material.scale} uom={row.material.uom} />
          </Field>
          <Field label="Target stock" htmlFor="pol-t">
            <QuantityInput id="pol-t" value={target} onChange={setTarget} scale={row.material.scale} uom={row.material.uom} />
          </Field>
        </div>
        {error && <Callout tone="danger">{error}</Callout>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} loading={run.isPending}>
            Save levels
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PositionDrawer({ id, onOpenChange }: { id: string | null; onOpenChange: (o: boolean) => void }) {
  const { data, isLoading } = useQuery({
    queryKey: ['inventory', 'position', id],
    queryFn: () =>
      api<{ position: InventoryRowDto; movements: MovementDto[]; reconciliation: { ledgerOnHand: number; ledgerReserved: number; consistent: boolean; movements: number } | null; ledgerVisible: boolean }>(`/inventory/${id}`),
    enabled: !!id,
  });
  const p = data?.position;
  return (
    <SheetRoot open={!!id} onOpenChange={onOpenChange}>
      <SheetContent className="sm:max-w-2xl">
        <SheetTitle className="text-base font-semibold">{p ? `${p.material.sku} at ${p.warehouse.code}` : 'Stock position'}</SheetTitle>
        {isLoading || !p ? (
          <LoadingRows />
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              {p.material.name}
              {p.lotKey !== 'UNTRACKED' && <span>· lot <Code>{p.lotKey}</Code></span>}
              <HealthBadge health={p.health} />
            </div>
            <StockBar onHand={p.onHand} reserved={p.reserved} safety={p.safetyStock} target={p.targetStock} className="h-3" />
            <DefinitionList
              items={[
                { label: 'On hand (book)', value: <Qty value={p.onHand} scale={p.material.scale} uom={p.material.uom} /> },
                { label: 'Reserved for approved transfers', value: <Qty value={p.reserved} scale={p.material.scale} uom={p.material.uom} /> },
                { label: 'Available', value: <Qty value={p.available} scale={p.material.scale} uom={p.material.uom} className="font-semibold" /> },
                { label: 'Incoming (approved → received)', value: <Qty value={p.incoming} scale={p.material.scale} uom={p.material.uom} /> },
                { label: 'Dispatched, not yet reconciled', value: <Qty value={p.outgoingInTransit} scale={p.material.scale} uom={p.material.uom} /> },
                { label: 'Received, awaiting completion', value: <Qty value={p.pendingReceipt} scale={p.material.scale} uom={p.material.uom} /> },
                { label: 'Physical estimate', value: <Qty value={p.physicalEstimate} scale={p.material.scale} uom={p.material.uom} /> },
                { label: 'Safety / target', value: <span><Qty value={p.safetyStock} scale={p.material.scale} /> / <Qty value={p.targetStock} scale={p.material.scale} uom={p.material.uom} /></span> },
              ]}
            />
            {data.reconciliation && (
              <Callout tone={data.reconciliation.consistent ? 'success' : 'danger'} icon={data.reconciliation.consistent ? CheckCircle2 : ShieldAlert} title={data.reconciliation.consistent ? 'Ledger reconciles with book balance' : 'Ledger does not reconcile'}>
                Replaying {data.reconciliation.movements} movement(s) gives on-hand {formatQuantity(data.reconciliation.ledgerOnHand, p.material.scale)} and reserved {formatQuantity(data.reconciliation.ledgerReserved, p.material.scale)}.
              </Callout>
            )}
            {data.ledgerVisible ? (
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-sm font-semibold">Recent ledger movements</h3>
                  <Link href={`/traceability?materialId=${p.material.id}&warehouseId=${p.warehouse.id}`} className="text-xs text-primary hover:underline">
                    Full traceability
                  </Link>
                </div>
                <div className="rounded-lg border">
                  <DataTable
                    rows={data.movements}
                    rowKey={(m) => m.id}
                    dense
                    empty={<p className="py-6 text-center text-sm text-muted-foreground">No movements</p>}
                    columns={[
                      { key: 'type', header: 'Movement', cell: (m) => <span className="text-xs">{m.adjustmentType ? ADJUSTMENT_LABELS[m.adjustmentType] : titleCase(m.type)}{m.transferNumber && <> · <Link className="font-mono hover:underline" href={`/transfers/${m.transferId}`}>{m.transferNumber}</Link></>}</span> },
                      { key: 'delta', header: 'Δ', align: 'right', cell: (m) => <Qty value={m.delta || m.reservedDelta} scale={m.material.scale} signed className={(m.delta || 0) < 0 ? 'text-destructive' : ''} /> },
                      { key: 'after', header: 'After', align: 'right', cell: (m) => <Qty value={m.onHandAfter} scale={m.material.scale} /> },
                      { key: 'at', header: 'At', align: 'right', cell: (m) => <span className="text-xs text-muted-foreground">{dateTime(m.createdAt)}</span> },
                    ]}
                  />
                </div>
              </div>
            ) : (
              <Callout title="Ledger restricted">Movement history for this warehouse is visible to its managers, auditors and admins. Network availability above is shared so transfers can be planned.</Callout>
            )}
          </div>
        )}
      </SheetContent>
    </SheetRoot>
  );
}
