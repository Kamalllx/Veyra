'use client';

import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { HANDLING_CAPABILITIES, WAREHOUSE_TYPES, warehouseCodeSchema, type WarehouseDto } from '@veyra/contracts';
import { api, errorMessage } from '@/lib/api';
import { titleCase } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Textarea } from '@/components/ui/primitives';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/overlays';
import { Field } from './page';
import { Callout } from './display';

const formSchema = z.object({
  code: warehouseCodeSchema,
  name: z.string().trim().min(3, 'At least 3 characters').max(120),
  type: z.enum(WAREHOUSE_TYPES),
  line1: z.string().max(160),
  city: z.string().trim().min(2, 'Required').max(80),
  state: z.string().trim().min(2, 'Required').max(80),
  country: z.string().trim().min(2).max(80),
  postalCode: z.string().trim().regex(/^([A-Z0-9 -]{3,10})?$/i, 'Invalid postal code'),
  lat: z.string().regex(/^(-?\d{1,2}(\.\d+)?)?$/, 'Latitude like 18.52'),
  lng: z.string().regex(/^(-?\d{1,3}(\.\d+)?)?$/, 'Longitude like 73.85'),
  capabilities: z.array(z.enum(HANDLING_CAPABILITIES)),
  contactName: z.string().max(120),
  contactEmail: z.union([z.email('Invalid email'), z.literal('')]),
  notes: z.string().max(1000),
});
type FormValues = z.infer<typeof formSchema>;

export function WarehouseDialog({ open, onOpenChange, warehouse }: { open: boolean; onOpenChange: (o: boolean) => void; warehouse?: WarehouseDto }) {
  const qc = useQueryClient();
  const [error, setError] = React.useState<string | null>(null);
  const editing = !!warehouse;
  // Mounted only while open, so default values are computed once per opening.
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      code: warehouse?.code ?? '',
      name: warehouse?.name ?? '',
      type: warehouse?.type ?? 'REGIONAL',
      line1: warehouse?.address.line1 ?? '',
      city: warehouse?.address.city ?? '',
      state: warehouse?.address.state ?? '',
      country: warehouse?.address.country ?? 'India',
      postalCode: warehouse?.address.postalCode ?? '',
      lat: warehouse?.geo ? String(warehouse.geo.lat) : '',
      lng: warehouse?.geo ? String(warehouse.geo.lng) : '',
      capabilities: warehouse?.capabilities ?? [],
      contactName: warehouse?.contactName ?? '',
      contactEmail: warehouse?.contactEmail ?? '',
      notes: warehouse?.notes ?? '',
    },
  });

  const save = useMutation({
    mutationFn: (v: FormValues) => {
      const body = {
        name: v.name,
        type: v.type,
        address: { line1: v.line1, city: v.city, state: v.state, country: v.country, postalCode: v.postalCode || undefined },
        ...(v.lat && v.lng ? { geo: { lat: Number(v.lat), lng: Number(v.lng) } } : {}),
        capabilities: v.capabilities,
        contactName: v.contactName || undefined,
        contactEmail: v.contactEmail || '',
        notes: v.notes || undefined,
      };
      return editing
        ? api<WarehouseDto>(`/warehouses/${warehouse!.id}`, { method: 'PATCH', body: { ...body, expectedVersion: warehouse!.version } })
        : api<WarehouseDto>('/warehouses', { method: 'POST', body: { ...body, code: v.code } });
    },
    onSuccess: (w) => {
      toast.success(editing ? `${w.code} updated` : `${w.code} created`);
      void qc.invalidateQueries({ queryKey: ['warehouses'] });
      void qc.invalidateQueries({ queryKey: ['warehouse', w.id] });
      onOpenChange(false);
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const errs = form.formState.errors;
  const caps = useWatch({ control: form.control, name: 'capabilities' }) ?? [];
  const type = useWatch({ control: form.control, name: 'type' });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit ${warehouse!.code}` : 'New warehouse'}</DialogTitle>
          <DialogDescription>Warehouse codes are permanent identifiers used on transfers and in the ledger.</DialogDescription>
        </DialogHeader>
        <form id="warehouse-form" onSubmit={form.handleSubmit((v) => save.mutate(v))} className="grid gap-4 sm:grid-cols-2" noValidate>
          <Field label="Code" htmlFor="w-code" error={errs.code?.message} hint={editing ? 'Codes cannot change' : 'e.g. HYD-02'}>
            <Input id="w-code" disabled={editing} className="font-mono uppercase" aria-invalid={!!errs.code} {...form.register('code')} />
          </Field>
          <Field label="Name" htmlFor="w-name" error={errs.name?.message}>
            <Input id="w-name" aria-invalid={!!errs.name} {...form.register('name')} />
          </Field>
          <Field label="Type" htmlFor="w-type">
            <Select value={type} onValueChange={(v) => form.setValue('type', v as FormValues['type'])}>
              <SelectTrigger id="w-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {WAREHOUSE_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {titleCase(t)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Address" htmlFor="w-line1">
            <Input id="w-line1" {...form.register('line1')} />
          </Field>
          <Field label="City" htmlFor="w-city" error={errs.city?.message}>
            <Input id="w-city" aria-invalid={!!errs.city} {...form.register('city')} />
          </Field>
          <Field label="State" htmlFor="w-state" error={errs.state?.message}>
            <Input id="w-state" aria-invalid={!!errs.state} {...form.register('state')} />
          </Field>
          <Field label="Postal code" htmlFor="w-pin" error={errs.postalCode?.message}>
            <Input id="w-pin" {...form.register('postalCode')} />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Latitude" htmlFor="w-lat" error={errs.lat?.message}>
              <Input id="w-lat" inputMode="decimal" {...form.register('lat')} />
            </Field>
            <Field label="Longitude" htmlFor="w-lng" error={errs.lng?.message}>
              <Input id="w-lng" inputMode="decimal" {...form.register('lng')} />
            </Field>
          </div>
          <fieldset className="sm:col-span-2">
            <legend className="mb-2 text-[13px] font-medium">Handling capabilities</legend>
            <div className="flex flex-wrap gap-4">
              {HANDLING_CAPABILITIES.map((c) => (
                <label key={c} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={caps.includes(c)} onCheckedChange={(on) => form.setValue('capabilities', on ? [...caps, c] : caps.filter((x) => x !== c))} />
                  {titleCase(c)}
                </label>
              ))}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">Materials with handling requirements can only be transferred to rated sites.</p>
          </fieldset>
          <Field label="Contact name" htmlFor="w-cn">
            <Input id="w-cn" {...form.register('contactName')} />
          </Field>
          <Field label="Contact email" htmlFor="w-ce" error={errs.contactEmail?.message}>
            <Input id="w-ce" type="email" {...form.register('contactEmail')} />
          </Field>
          <Field label="Notes" htmlFor="w-notes" className="sm:col-span-2">
            <Textarea id="w-notes" rows={2} {...form.register('notes')} />
          </Field>
        </form>
        {error && <Callout tone="danger" title="Not saved">{error}</Callout>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="warehouse-form" loading={save.isPending}>
            {editing ? 'Save changes' : 'Create warehouse'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
