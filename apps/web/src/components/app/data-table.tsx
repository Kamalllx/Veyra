'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { EmptyState, ErrorState, LoadingRows } from './display';

export interface Column<T> {
  key: string;
  header: React.ReactNode;
  cell: (row: T) => React.ReactNode;
  className?: string;
  headerClassName?: string;
  align?: 'left' | 'right' | 'center';
  /** Client-side sort accessor (for small, fully-loaded datasets). */
  sortValue?: (row: T) => string | number | null | undefined;
  /** Server-side sort field; when set, clicking the header calls onSortChange. */
  sortField?: string;
  hideBelow?: 'sm' | 'md' | 'lg' | '2xl';
}

const HIDE = { sm: 'hidden sm:table-cell', md: 'hidden md:table-cell', lg: 'hidden lg:table-cell', '2xl': 'hidden 2xl:table-cell' };

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  loading,
  error,
  onRetry,
  onRowClick,
  rowHref,
  empty,
  sort,
  onSortChange,
  dense,
  className,
  caption,
}: {
  columns: Column<T>[];
  rows: T[] | undefined;
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  onRowClick?: (row: T) => void;
  rowHref?: (row: T) => string;
  empty?: React.ReactNode;
  sort?: { field: string; order: 'asc' | 'desc' };
  onSortChange?: (s: { field: string; order: 'asc' | 'desc' }) => void;
  dense?: boolean;
  className?: string;
  caption?: string;
}) {
  const router = useRouter();
  const [localSort, setLocalSort] = React.useState<{ key: string; order: 'asc' | 'desc' } | null>(null);

  const sorted = React.useMemo(() => {
    if (!rows || !localSort) return rows;
    const col = columns.find((c) => c.key === localSort.key);
    if (!col?.sortValue) return rows;
    const dir = localSort.order === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = col.sortValue!(a);
      const vb = col.sortValue!(b);
      if (va === vb) return 0;
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      return va < vb ? -dir : dir;
    });
  }, [rows, localSort, columns]);

  if (error) return <ErrorState error={error} onRetry={onRetry} />;
  if (loading && !rows) return <LoadingRows />;
  if (!sorted || sorted.length === 0) return <>{empty ?? <EmptyState title="Nothing here yet" />}</>;

  const headerSort = (c: Column<T>) => {
    if (c.sortField && onSortChange) {
      const active = sort?.field === c.sortField;
      return { active, order: active ? sort!.order : undefined, toggle: () => onSortChange({ field: c.sortField!, order: active && sort!.order === 'desc' ? 'asc' : 'desc' }) };
    }
    if (c.sortValue) {
      const active = localSort?.key === c.key;
      return { active, order: active ? localSort!.order : undefined, toggle: () => setLocalSort({ key: c.key, order: active && localSort!.order === 'asc' ? 'desc' : 'asc' }) };
    }
    return null;
  };

  return (
    <div className={cn('relative w-full overflow-x-auto', className)}>
      <table className="w-full caption-bottom border-collapse text-sm">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead className="sticky top-0 z-[1] bg-card/85 backdrop-blur-xl">
          <tr className="border-b border-foreground/[0.08]">
            {columns.map((c) => {
              const s = headerSort(c);
              const Icon = s?.order === 'asc' ? ArrowUp : s?.order === 'desc' ? ArrowDown : ArrowUpDown;
              return (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={s?.active ? (s.order === 'asc' ? 'ascending' : 'descending') : undefined}
                  className={cn(
                    'h-9 px-3 text-left align-middle text-xs font-medium text-muted-foreground whitespace-nowrap',
                    c.align === 'right' && 'text-right',
                    c.align === 'center' && 'text-center',
                    c.hideBelow && HIDE[c.hideBelow],
                    c.headerClassName,
                  )}
                >
                  {s ? (
                    <button type="button" onClick={s.toggle} className={cn('inline-flex items-center gap-1 rounded outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40', s.active && 'text-foreground')}>
                      {c.header}
                      <Icon className={cn('size-3', !s.active && 'opacity-40')} aria-hidden />
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className={cn(loading && 'opacity-60 transition-opacity')}>
          {sorted.map((row) => {
            const href = rowHref?.(row);
            const clickable = !!(onRowClick || href);
            return (
              <tr
                key={rowKey(row)}
                className={cn('border-0 transition-colors duration-150 even:bg-[var(--row-stripe)]', clickable && 'cursor-pointer hover:bg-primary/[0.07] focus-within:bg-primary/[0.07] active:bg-primary/[0.12]')}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('a,button,input,[role=menuitem]')) return;
                  if (onRowClick) onRowClick(row);
                  else if (href) router.push(href);
                }}
              >
                {columns.map((c, i) => (
                  <td
                    key={c.key}
                    className={cn(
                      'px-3 align-middle',
                      dense ? 'py-1.5' : 'py-2.5',
                      c.align === 'right' && 'text-right',
                      c.align === 'center' && 'text-center',
                      c.hideBelow && HIDE[c.hideBelow],
                      c.className,
                    )}
                  >
                    {i === 0 && href ? (
                      <Link href={href} className="outline-none focus-visible:underline">
                        {c.cell(row)}
                      </Link>
                    ) : (
                      c.cell(row)
                    )}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
