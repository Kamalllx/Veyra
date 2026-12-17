'use client';

import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, ArrowDownToLine, Ban, CheckCircle2, PackageCheck, Scale, Truck, XCircle, type LucideIcon } from 'lucide-react';
import { formatQuantity, parseQuantity, type ActionDescriptor, type TransferAction, type TransferDto } from '@veyra/contracts';
import { api, ApiError, errorMessage, newIdempotencyKey } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/primitives';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/overlays';
import { Field } from './page';
import { Callout, Code, Qty } from './display';
import { QuantityInput } from './pickers';
import { useAuth } from './auth';

const ICONS: Record<TransferAction, LucideIcon> = {
  approve: CheckCircle2,
  reject: XCircle,
  cancel: Ban,
  dispatch: Truck,
  receive: ArrowDownToLine,
  resolve: Scale,
  complete: PackageCheck,
};

interface LineCount {
  lineId: string;
  received: string;
  damaged: string;
  note: string;
}

export function TransferActions({ transfer }: { transfer: TransferDto }) {
  const [open, setOpen] = React.useState<ActionDescriptor | null>(null);
  if (transfer.allowedActions.length === 0) return null;
  const primary = transfer.allowedActions.filter((a) => a.tone === 'primary');
  const others = transfer.allowedActions.filter((a) => a.tone !== 'primary');
  return (
    <>
      {[...others, ...primary].map((a) => {
        const Icon = ICONS[a.action];
        return (
          <Button key={a.action} variant={a.tone === 'primary' ? 'default' : a.tone === 'danger' ? 'outline' : 'secondary'} className={a.tone === 'danger' ? 'text-destructive hover:text-destructive' : undefined} onClick={() => setOpen(a)}>
            <Icon /> {a.label}
          </Button>
        );
      })}
      {open && <ActionDialog transfer={transfer} descriptor={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function ActionDialog({ transfer, descriptor, onClose }: { transfer: TransferDto; descriptor: ActionDescriptor; onClose: () => void }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const action = descriptor.action;
  const [key] = React.useState(newIdempotencyKey);
  const [reason, setReason] = React.useState('');
  const [comment, setComment] = React.useState('');
  const [carrier, setCarrier] = React.useState('');
  const [tracking, setTracking] = React.useState('');
  const [vehicle, setVehicle] = React.useState('');
  const [resolution, setResolution] = React.useState<'RECOUNT' | 'ACCEPT_VARIANCE'>('RECOUNT');
  const [error, setError] = React.useState<string | null>(null);
  const [counts, setCounts] = React.useState<LineCount[]>(() =>
    transfer.lines.map((l) => {
      const scale = l.material.scale;
      const base = action === 'resolve' ? (l.dispatchedQuantity ?? l.quantity) : (l.dispatchedQuantity ?? l.quantity);
      return { lineId: l.lineId, received: formatQuantity(base, scale, { grouping: false }), damaged: '0', note: '' };
    }),
  );

  const run = useMutation({
    mutationFn: (body: Record<string, unknown>) => api<TransferDto>(`/transfers/${transfer.id}/actions/${action}`, { method: 'POST', body, idempotencyKey: key }),
    onSuccess: (t) => {
      toast.success(`${descriptor.label} — ${t.number} is now ${t.status.toLowerCase()}`);
      qc.setQueryData(['transfer', transfer.id], t);
      void qc.invalidateQueries({ queryKey: ['transfer', transfer.id] });
      void qc.invalidateQueries({ queryKey: ['transfers'] });
      void qc.invalidateQueries({ queryKey: ['inventory'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      onClose();
    },
    onError: (err) => {
      setError(errorMessage(err));
      if (err instanceof ApiError && (err.code === 'VERSION_CONFLICT' || err.code === 'INVALID_TRANSITION')) {
        void qc.invalidateQueries({ queryKey: ['transfer', transfer.id] });
      }
    },
  });

  const submit = () => {
    setError(null);
    const body: Record<string, unknown> = { expectedVersion: transfer.version };
    if (descriptor.requiresReason) {
      if (reason.trim().length < 3) return setError('Please give a reason (at least 3 characters).');
      body.reason = reason.trim();
    }
    if (comment.trim() && ['approve', 'dispatch', 'receive', 'complete'].includes(action)) body.comment = comment.trim();
    if (action === 'dispatch') Object.assign(body, carrier && { carrier }, tracking && { trackingReference: tracking }, vehicle && { vehicleNumber: vehicle });
    if (action === 'receive' || (action === 'resolve' && resolution === 'RECOUNT')) {
      const lines = [];
      for (const c of counts) {
        const l = transfer.lines.find((x) => x.lineId === c.lineId)!;
        const r = parseQuantity(c.received || '0', l.material.scale);
        const d = parseQuantity(c.damaged || '0', l.material.scale);
        if (!r.ok || !d.ok) return setError(`Line ${l.lineId}: ${!r.ok ? r.error : (d as { error: string }).error}`);
        if (d.value > r.value) return setError(`Line ${l.lineId}: damaged cannot exceed received`);
        lines.push({ lineId: c.lineId, receivedQuantity: r.value, damagedQuantity: d.value, ...(c.note ? { note: c.note } : {}) });
      }
      body.lines = lines;
    }
    if (action === 'resolve') body.resolution = resolution;
    run.mutate(body);
  };

  const mismatch =
    action === 'receive' &&
    counts.some((c) => {
      const l = transfer.lines.find((x) => x.lineId === c.lineId)!;
      const r = parseQuantity(c.received || '0', l.material.scale);
      const d = parseQuantity(c.damaged || '0', l.material.scale);
      return !r.ok || !d.ok || r.value !== (l.dispatchedQuantity ?? l.quantity) || d.value > 0;
    });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size={action === 'receive' || action === 'resolve' || action === 'complete' ? 'lg' : 'md'}>
        <DialogHeader>
          <DialogTitle>
            {descriptor.label} · <span className="font-mono">{transfer.number}</span>
          </DialogTitle>
          <DialogDescription>{descriptor.description}</DialogDescription>
        </DialogHeader>
        <Callout tone={descriptor.tone === 'danger' ? 'warning' : 'info'} title="Stock effect">
          {descriptor.stockEffect}
        </Callout>

        {action === 'complete' && (
          <div className="overflow-hidden rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-muted/60 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">Material</th>
                  <th className="px-3 py-2 text-right font-medium">Debit {transfer.source.code}</th>
                  <th className="px-3 py-2 text-right font-medium">Credit {transfer.destination.code}</th>
                  <th className="px-3 py-2 text-right font-medium">Written off</th>
                </tr>
              </thead>
              <tbody>
                {transfer.lines.map((l) => {
                  const dispatched = l.dispatchedQuantity ?? l.quantity;
                  const accepted = l.acceptedQuantity ?? dispatched;
                  return (
                    <tr key={l.lineId} className="border-t">
                      <td className="px-3 py-2">
                        <Code>{l.material.sku}</Code>
                      </td>
                      <td className="px-3 py-2 text-right text-destructive">
                        <Qty value={-dispatched} scale={l.material.scale} uom={l.material.uom} />
                      </td>
                      <td className="px-3 py-2 text-right text-success">
                        <Qty value={accepted} scale={l.material.scale} uom={l.material.uom} signed />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Qty value={dispatched - accepted} scale={l.material.scale} uom={l.material.uom} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {action === 'dispatch' && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Carrier" htmlFor="carrier">
              <Input id="carrier" value={carrier} onChange={(e) => setCarrier(e.target.value)} maxLength={80} placeholder="e.g. VRL Logistics" />
            </Field>
            <Field label="LR / tracking ref" htmlFor="tracking">
              <Input id="tracking" value={tracking} onChange={(e) => setTracking(e.target.value)} maxLength={80} />
            </Field>
            <Field label="Vehicle" htmlFor="vehicle">
              <Input id="vehicle" value={vehicle} onChange={(e) => setVehicle(e.target.value)} maxLength={20} placeholder="KA01AB1234" />
            </Field>
          </div>
        )}

        {action === 'resolve' && (
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-[13px] font-medium">Resolution</legend>
            {(
              [
                ['RECOUNT', 'Verified recount', 'Corrected counts must equal what was dispatched, with no damage.'],
                ['ACCEPT_VARIANCE', 'Accept variance (admin)', 'Destination is credited with good units only; the shortfall is written off as transit loss at completion.'],
              ] as const
            ).map(([value, label, hint]) => (
              <label key={value} className={`flex cursor-pointer gap-3 rounded-lg border p-3 has-[:checked]:border-primary has-[:checked]:bg-accent/40 ${value === 'ACCEPT_VARIANCE' && !can.admin ? 'cursor-not-allowed opacity-50' : ''}`}>
                <input type="radio" name="resolution" value={value} checked={resolution === value} disabled={value === 'ACCEPT_VARIANCE' && !can.admin} onChange={() => setResolution(value)} className="mt-1 accent-[var(--primary)]" />
                <span>
                  <span className="block text-sm font-medium">{label}</span>
                  <span className="block text-xs text-muted-foreground">{hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}

        {(action === 'receive' || (action === 'resolve' && resolution === 'RECOUNT')) && (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="bg-muted/60 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">Line</th>
                  <th className="px-3 py-2 text-right font-medium">Dispatched</th>
                  <th className="px-3 py-2 text-left font-medium">Received (total)</th>
                  <th className="px-3 py-2 text-left font-medium">Of which damaged</th>
                  {action === 'receive' && <th className="px-3 py-2 text-left font-medium">Note</th>}
                </tr>
              </thead>
              <tbody>
                {counts.map((c, i) => {
                  const l = transfer.lines.find((x) => x.lineId === c.lineId)!;
                  return (
                    <tr key={c.lineId} className="border-t align-top">
                      <td className="px-3 py-2">
                        <Code>{l.material.sku}</Code>
                        {l.lotKey !== 'UNTRACKED' && <div className="text-xs text-muted-foreground">Lot {l.lotKey}</div>}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Qty value={l.dispatchedQuantity ?? l.quantity} scale={l.material.scale} uom={l.material.uom} />
                      </td>
                      <td className="px-3 py-2">
                        <QuantityInput value={c.received} onChange={(v) => setCounts((s) => s.map((x, j) => (j === i ? { ...x, received: v } : x)))} scale={l.material.scale} uom={l.material.uom} className="w-36" />
                      </td>
                      <td className="px-3 py-2">
                        <QuantityInput value={c.damaged} onChange={(v) => setCounts((s) => s.map((x, j) => (j === i ? { ...x, damaged: v } : x)))} scale={l.material.scale} uom={l.material.uom} className="w-32" />
                      </td>
                      {action === 'receive' && (
                        <td className="px-3 py-2">
                          <Input value={c.note} onChange={(e) => setCounts((s) => s.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} maxLength={300} placeholder="Optional" className="w-40" />
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {mismatch && (
          <Callout tone="warning" icon={AlertTriangle} title="This receipt will open a discrepancy">
            Counts differ from dispatch or include damage. The transfer will move to DISCREPANCY and stock stays reserved at {transfer.source.code} until it is resolved.
          </Callout>
        )}

        {descriptor.requiresReason && (
          <Field label="Reason" htmlFor="reason" hint="Recorded in the audit trail">
            <Textarea id="reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} autoFocus />
          </Field>
        )}
        {['approve', 'dispatch', 'receive', 'complete'].includes(action) && (
          <Field label="Comment (optional)" htmlFor="comment">
            <Input id="comment" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} />
          </Field>
        )}
        {error && (
          <Callout tone="danger" title="Not applied">
            {error}
          </Callout>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button variant={descriptor.tone === 'danger' ? 'destructive' : 'default'} onClick={submit} loading={run.isPending}>
            {descriptor.label}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
