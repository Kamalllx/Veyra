'use client';

import * as React from 'react';
import { Command } from 'cmdk';
import { Check, ChevronsUpDown, Search } from 'lucide-react';
import { UOM_LABELS, parseQuantity, type MaterialDto, type Uom, type WarehouseDto } from '@veyra/contracts';
import { cn } from '@/lib/utils';
import { useMaterials, useWarehouses } from '@/lib/queries';
import { Input, Popover, PopoverContent, PopoverTrigger } from '@/components/ui/primitives';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/overlays';

export function WarehouseSelect({
  value,
  onChange,
  placeholder = 'Select warehouse',
  filter,
  includeAll,
  id,
  invalid,
  disabled,
  className,
}: {
  value: string | undefined;
  onChange: (id: string | undefined) => void;
  placeholder?: string;
  filter?: (w: WarehouseDto) => boolean;
  includeAll?: string;
  id?: string;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const { data } = useWarehouses();
  const list = (data ?? []).filter((w) => !filter || filter(w));
  return (
    <Select value={value ?? (includeAll ? '__all' : undefined)} onValueChange={(v) => onChange(v === '__all' ? undefined : v)} disabled={disabled}>
      <SelectTrigger id={id} aria-invalid={invalid} className={className}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {includeAll && <SelectItem value="__all">{includeAll}</SelectItem>}
        {list.map((w) => (
          <SelectItem key={w.id} value={w.id}>
            <span className="font-mono text-[12.5px]">{w.code}</span> <span className="text-muted-foreground">· {w.name}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function MaterialCombobox({
  value,
  onChange,
  id,
  invalid,
  placeholder = 'Search SKU or name…',
  className,
}: {
  value: MaterialDto | null;
  onChange: (m: MaterialDto | null) => void;
  id?: string;
  invalid?: boolean;
  placeholder?: string;
  className?: string;
}) {
  const listId = React.useId();
  const [open, setOpen] = React.useState(false);
  const [q, setQ] = React.useState('');
  const [debounced, setDebounced] = React.useState('');
  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 200);
    return () => clearTimeout(t);
  }, [q]);
  const { data, isFetching } = useMaterials(debounced || undefined, { limit: 30 });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-invalid={invalid}
          className={cn(
            'flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-card px-3 text-left text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 aria-invalid:border-destructive',
            className,
          )}
        >
          {value ? (
            <span className="truncate">
              <span className="font-mono text-[12.5px]">{value.sku}</span> <span className="text-muted-foreground">{value.name}</span>
            </span>
          ) : (
            <span className="text-muted-foreground/80">{placeholder}</span>
          )}
          <ChevronsUpDown className="size-4 shrink-0 opacity-50" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(28rem,calc(100vw-2rem))] p-0" align="start">
        <Command shouldFilter={false} label="Materials">
          <div className="flex items-center gap-2 border-b px-3">
            <Search className="size-4 text-muted-foreground" aria-hidden />
            <Command.Input value={q} onValueChange={setQ} placeholder="Type to search…" className="h-10 flex-1 bg-transparent text-sm outline-none" />
          </div>
          <Command.List id={listId} className="max-h-72 overflow-y-auto p-1">
            <Command.Empty className="py-6 text-center text-sm text-muted-foreground">{isFetching ? 'Searching…' : 'No materials found'}</Command.Empty>
            {(data?.items ?? []).map((m) => (
              <Command.Item
                key={m.id}
                value={m.id}
                onSelect={() => {
                  onChange(m);
                  setOpen(false);
                }}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm data-[selected=true]:bg-muted"
              >
                <Check className={cn('size-4', value?.id === m.id ? 'opacity-100' : 'opacity-0')} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="font-mono text-[12.5px]">{m.sku}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {m.name} · {m.category} · {UOM_LABELS[m.uom]}
                    {m.trackingMode === 'LOT' ? ' · lot-tracked' : ''}
                  </span>
                </span>
              </Command.Item>
            ))}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Text input that accepts human decimals ("12.5") and validates them against the unit's scale. */
export function QuantityInput({
  value,
  onChange,
  scale,
  uom,
  id,
  invalid,
  placeholder = '0',
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  scale: number;
  uom?: Uom;
  id?: string;
  invalid?: boolean;
  placeholder?: string;
  className?: string;
}) {
  const parsed = value ? parseQuantity(value, scale) : null;
  const bad = invalid || (parsed !== null && !parsed.ok);
  return (
    <div className={cn('relative', className)}>
      <Input
        id={id}
        inputMode={scale > 0 ? 'decimal' : 'numeric'}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^\d.]/g, ''))}
        placeholder={placeholder}
        aria-invalid={bad}
        className="pr-14 font-mono tabular"
        title={parsed && !parsed.ok ? parsed.error : undefined}
      />
      {uom && <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">{UOM_LABELS[uom]}</span>}
    </div>
  );
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = React.useState(value);
  React.useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
