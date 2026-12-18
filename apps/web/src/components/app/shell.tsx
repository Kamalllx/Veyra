'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { Command } from 'cmdk';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  Bell,
  Bot,
  Boxes,
  ClipboardList,
  FileSearch,
  FlaskConical,
  GitCompareArrows,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Package,
  Radar,
  ScrollText,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  TriangleAlert,
  Users,
  Warehouse as WarehouseIcon,
  X,
  type LucideIcon,
} from 'lucide-react';
import { ROLE_LABELS, type TransferSummaryDto } from '@veyra/contracts';
import { cn, relativeTime } from '@/lib/utils';
import { api } from '@/lib/api';
import { useAuth } from './auth';
import { useLive } from '@/hooks/use-live-events';
import { useActiveAlerts, useMaterials, useWarehouses } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Kbd, Popover, PopoverContent, PopoverTrigger, Tooltip } from '@/components/ui/primitives';
import { Dialog, DialogContent, DialogTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/overlays';
import { SeverityBadge } from './display';

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  match?: (p: string) => boolean;
  roles?: string[];
}

const NAV: { group: string; items: NavItem[] }[] = [
  { group: 'Overview', items: [{ href: '/dashboard', label: 'Control tower', icon: LayoutDashboard }] },
  {
    group: 'Operations',
    items: [
      { href: '/transfers', label: 'Transfers', icon: ArrowLeftRight, match: (p) => p.startsWith('/transfers') },
      { href: '/inventory', label: 'Inventory', icon: Boxes },
      { href: '/discrepancies', label: 'Discrepancies', icon: TriangleAlert },
      { href: '/traceability', label: 'Traceability', icon: FileSearch },
    ],
  },
  {
    group: 'Intelligence',
    items: [
      { href: '/intelligence', label: 'Shortage radar', icon: Radar, match: (p) => p === '/intelligence' },
      { href: '/intelligence/rebalance', label: 'Rebalancer', icon: GitCompareArrows },
      { href: '/intelligence/simulate', label: 'What-if', icon: FlaskConical },
      { href: '/intelligence/proposals', label: 'Proposals', icon: ClipboardList, match: (p) => p.startsWith('/intelligence/proposals') },
      { href: '/copilot', label: 'Operations Copilot', icon: Bot },
    ],
  },
  {
    group: 'Master data',
    items: [
      { href: '/warehouses', label: 'Warehouses', icon: WarehouseIcon, match: (p) => p.startsWith('/warehouses') },
      { href: '/materials', label: 'Materials', icon: Package },
    ],
  },
  {
    group: 'Governance',
    items: [
      { href: '/analytics', label: 'Analytics', icon: BarChart3 },
      { href: '/audit', label: 'Audit log', icon: ScrollText, roles: ['ADMIN', 'AUDITOR', 'WAREHOUSE_MANAGER'] },
      { href: '/admin/users', label: 'Access', icon: Users, roles: ['ADMIN', 'AUDITOR'] },
      { href: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];

function Logo({ className }: { className?: string }) {
  return (
    <div className={cn('flex items-center gap-2.5', className)}>
      <svg viewBox="0 0 32 32" className="size-7" aria-hidden>
        <rect width="32" height="32" rx="7" className="fill-sidebar-primary" />
        <path d="M8 9.5 L16 23 L24 9.5" fill="none" stroke="oklch(0.2 0.035 262)" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="16" cy="9.5" r="2.1" fill="oklch(0.2 0.035 262)" />
      </svg>
      <div className="leading-none">
        <div className="text-[15px] font-semibold tracking-tight text-white">Veyra</div>
        <div className="mt-0.5 text-[10px] tracking-wide text-sidebar-muted">Every movement. Accounted for.</div>
      </div>
    </div>
  );
}

function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const { user } = useAuth();
  const approvals = useQuery({
    queryKey: ['ai-actions', 'inbox'],
    queryFn: () => api<{ items: { id: string }[] }>('/ai/actions', { query: { box: 'inbox' } }).then((r) => r.items),
    refetchInterval: 30_000,
    enabled: user.role !== 'AUDITOR',
  }).data?.length;
  return (
    <nav aria-label="Main" className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
      {NAV.map((g) => {
        const items = g.items.filter((i) => !i.roles || i.roles.includes(user.role));
        if (!items.length) return null;
        return (
          <div key={g.group}>
            <div className="px-2 pb-1.5 text-[10.5px] font-semibold tracking-[0.08em] text-sidebar-muted uppercase">{g.group}</div>
            <ul className="space-y-0.5">
              {items.map((i) => {
                const active = i.match ? i.match(pathname) : pathname === i.href || pathname.startsWith(`${i.href}/`);
                return (
                  <li key={i.href}>
                    <Link
                      href={i.href}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'group flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13.5px] text-sidebar-foreground transition-colors outline-none hover:bg-sidebar-accent hover:text-white focus-visible:ring-2 focus-visible:ring-sidebar-primary/60',
                        active && 'bg-sidebar-accent font-medium text-white',
                      )}
                    >
                      <i.icon className={cn('size-4 shrink-0 text-sidebar-muted group-hover:text-sidebar-foreground', active && 'text-sidebar-primary')} aria-hidden />
                      {i.label}
                      {i.href === '/copilot' && !!approvals && (
                        <span className="ml-auto rounded-full bg-warning px-1.5 text-[10px] leading-4 font-semibold text-white" title={`${approvals} action(s) awaiting your approval`}>
                          {approvals}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

function SidebarFooter() {
  const { user } = useAuth();
  return (
    <div className="border-t border-sidebar-border px-4 py-3 text-[11px] text-sidebar-muted">
      <div className="flex items-center gap-1.5">
        <ShieldCheck className="size-3.5" aria-hidden />
        {ROLE_LABELS[user.role]}
        {user.warehouseIds.length > 0 && ` · ${user.warehouseIds.length} site${user.warehouseIds.length > 1 ? 's' : ''}`}
      </div>
      <div className="mt-1">Synthetic demo data</div>
    </div>
  );
}

function LiveIndicator() {
  const { status } = useLive();
  const label = status === 'live' ? 'Live updates on' : status === 'polling' ? 'Live updates unavailable — refreshing periodically' : 'Connecting to live updates';
  return (
    <Tooltip content={label}>
      <span className="hidden items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground sm:inline-flex" aria-label={label}>
        <span className={cn('relative flex size-2', status === 'live' ? 'text-success' : status === 'polling' ? 'text-warning' : 'text-muted-foreground')}>
          {status === 'live' && <span className="absolute inline-flex size-full animate-ping rounded-full bg-current opacity-50" />}
          <span className="relative inline-flex size-2 rounded-full bg-current" />
        </span>
        {status === 'live' ? 'Live' : status === 'polling' ? 'Polling' : '…'}
      </span>
    </Tooltip>
  );
}

function Notifications() {
  const alerts = useActiveAlerts();
  const { recent } = useLive();
  const top = (alerts.data?.items ?? []).filter((a) => a.severity === 'CRITICAL' || a.severity === 'HIGH').slice(0, 6);
  const count = (alerts.data?.counts?.CRITICAL ?? 0) + (alerts.data?.counts?.HIGH ?? 0);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Notifications${count ? `, ${count} high-priority alerts` : ''}`} className="relative">
          <Bell />
          {count > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 font-mono text-[10px] font-semibold text-white">
              {count > 99 ? '99+' : count}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[22rem] p-0">
        <div className="flex items-center justify-between border-b px-3 py-2.5">
          <span className="text-sm font-semibold">Needs attention</span>
          <Link href="/intelligence" className="text-xs text-primary hover:underline">
            Open radar
          </Link>
        </div>
        <ul className="max-h-72 divide-y overflow-y-auto">
          {top.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted-foreground">No high-priority alerts</li>}
          {top.map((a) => (
            <li key={a.id}>
              <Link href={a.transferId ? `/transfers/${a.transferId}` : `/intelligence?alert=${a.id}`} className="block px-3 py-2.5 hover:bg-muted/60">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-[13px] leading-snug font-medium">{a.title}</p>
                  <SeverityBadge severity={a.severity} />
                </div>
                <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{a.message}</p>
              </Link>
            </li>
          ))}
        </ul>
        {recent.length > 0 && (
          <div className="border-t">
            <div className="px-3 pt-2.5 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Recent activity</div>
            <ul className="max-h-40 overflow-y-auto pb-2">
              {recent.slice(0, 8).map((e) => (
                <li key={e.eventId} className="flex items-center justify-between gap-2 px-3 py-1 text-xs">
                  <span className="flex items-center gap-1.5">
                    <Activity className="size-3 text-primary" aria-hidden />
                    {e.type.replace(/([a-z])([A-Z])/g, '$1 $2')}
                  </span>
                  <span className="text-muted-foreground">{relativeTime(e.occurredAt)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const [q, setQ] = React.useState('');
  const { user } = useAuth();
  const warehouses = useWarehouses();
  const materials = useMaterials(q.length >= 2 ? q : undefined, { limit: 8 });
  const transfers = useQuery({
    queryKey: ['transfers', 'palette', q],
    queryFn: () => api<{ items: TransferSummaryDto[] }>('/transfers', { query: { q, limit: 6 } }),
    enabled: open && q.length >= 2,
  });
  const go = (href: string) => {
    onOpenChange(false);
    setQ('');
    router.push(href);
  };
  const items = NAV.flatMap((g) => g.items).filter((i) => !i.roles || i.roles.includes(user.role));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" className="overflow-hidden p-0">
        <DialogTitle className="sr-only">Search Veyra</DialogTitle>
        <Command shouldFilter={false} className="flex flex-col" label="Command palette">
          <div className="flex items-center gap-2 border-b px-3">
            <Search className="size-4 text-muted-foreground" aria-hidden />
            <Command.Input value={q} onValueChange={setQ} placeholder="Search transfers, materials, warehouses or pages…" className="h-11 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
          </div>
          <Command.List className="max-h-[60vh] overflow-y-auto p-2">
            <Command.Empty className="py-6 text-center text-sm text-muted-foreground">No results</Command.Empty>
            {(transfers.data?.items.length ?? 0) > 0 && (
              <Command.Group heading="Transfers" className="text-xs text-muted-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
                {transfers.data!.items.map((t) => (
                  <Command.Item key={t.id} value={`t-${t.id}`} onSelect={() => go(`/transfers/${t.id}`)} className="flex cursor-pointer items-center justify-between rounded-md px-2 py-2 text-sm text-foreground data-[selected=true]:bg-muted">
                    <span className="font-mono text-[13px]">{t.number}</span>
                    <span className="text-xs text-muted-foreground">
                      {t.source.code} → {t.destination.code} · {t.status.toLowerCase()}
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
            {q.length >= 2 && (materials.data?.items.length ?? 0) > 0 && (
              <Command.Group heading="Materials" className="text-xs text-muted-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
                {materials.data!.items.map((m) => (
                  <Command.Item key={m.id} value={`m-${m.id}`} onSelect={() => go(`/traceability?materialId=${m.id}`)} className="flex cursor-pointer items-center justify-between rounded-md px-2 py-2 text-sm text-foreground data-[selected=true]:bg-muted">
                    <span>
                      <span className="font-mono text-[13px]">{m.sku}</span> <span className="text-muted-foreground">{m.name}</span>
                    </span>
                    <span className="text-xs text-muted-foreground">Trace</span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
            <Command.Group heading="Warehouses" className="text-xs text-muted-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
              {(warehouses.data ?? [])
                .filter((w) => !q || `${w.code} ${w.name} ${w.address.city}`.toLowerCase().includes(q.toLowerCase()))
                .slice(0, 6)
                .map((w) => (
                  <Command.Item key={w.id} value={`w-${w.id}`} onSelect={() => go(`/warehouses/${w.id}`)} className="flex cursor-pointer items-center justify-between rounded-md px-2 py-2 text-sm text-foreground data-[selected=true]:bg-muted">
                    <span>
                      <span className="font-mono text-[13px]">{w.code}</span> {w.name}
                    </span>
                    <span className="text-xs text-muted-foreground">{w.address.city}</span>
                  </Command.Item>
                ))}
            </Command.Group>
            <Command.Group heading="Go to" className="text-xs text-muted-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
              {[{ href: '/transfers/new', label: 'New transfer request', icon: ArrowLeftRight }, ...items]
                .filter((i) => !q || i.label.toLowerCase().includes(q.toLowerCase()))
                .map((i) => (
                  <Command.Item key={i.href} value={`p-${i.href}`} onSelect={() => go(i.href)} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm text-foreground data-[selected=true]:bg-muted">
                    <i.icon className="size-4 text-muted-foreground" aria-hidden />
                    {i.label}
                  </Command.Item>
                ))}
            </Command.Group>
          </Command.List>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

function UserMenu() {
  const { user, logout } = useAuth();
  const { theme, setTheme } = useTheme();
  const initials = user.name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button className="flex items-center gap-2 rounded-md py-1 pr-1 pl-1 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40" aria-label="Account menu">
          <span className="flex size-7 items-center justify-center rounded-full bg-primary/15 text-[11px] font-semibold text-primary">{initials}</span>
          <span className="hidden text-left leading-tight md:block">
            <span className="block text-[13px] font-medium">{user.name}</span>
            <span className="block text-[11px] text-muted-foreground">{ROLE_LABELS[user.role]}</span>
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-56">
        <DropdownMenuLabel>{user.email}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          {theme === 'dark' ? <Sun /> : <Moon />} {theme === 'dark' ? 'Light theme' : 'Dark theme'}
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/settings">
            <Settings /> Settings
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void logout()}>
          <LogOut /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  const [mobileOpen, setMobileOpen] = React.useState(false);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="flex min-h-dvh">
      <a href="#main" className="sr-only z-50 rounded-md bg-card px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2">
        Skip to content
      </a>
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col bg-sidebar lg:flex">
        <div className="px-4 pt-4 pb-2">
          <Link href="/dashboard" aria-label="Veyra home">
            <Logo />
          </Link>
        </div>
        <SidebarNav />
        <SidebarFooter />
      </aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <div className="absolute inset-0 bg-slate-950/50" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-64 flex-col bg-sidebar animate-in slide-in-from-left">
            <div className="flex items-center justify-between px-4 pt-4 pb-2">
              <Logo />
              <button onClick={() => setMobileOpen(false)} className="rounded p-1 text-sidebar-foreground" aria-label="Close navigation">
                <X className="size-5" />
              </button>
            </div>
            <SidebarNav onNavigate={() => setMobileOpen(false)} />
            <SidebarFooter />
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur sm:px-5">
          <Button variant="ghost" size="icon-sm" className="lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open navigation">
            <Menu />
          </Button>
          <button
            onClick={() => setPaletteOpen(true)}
            className="flex h-8 w-full max-w-md items-center gap-2 rounded-md border bg-card px-2.5 text-sm text-muted-foreground shadow-xs outline-none hover:border-input focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <Search className="size-4" aria-hidden />
            <span className="flex-1 truncate text-left">Search or jump to…</span>
            <Kbd>Ctrl K</Kbd>
          </button>
          <div className="ml-auto flex items-center gap-1">
            <LiveIndicator />
            <Notifications />
            <UserMenu />
          </div>
        </header>
        <main id="main" className="mx-auto w-full max-w-[1440px] flex-1 px-3 py-5 sm:px-6 sm:py-6">
          {children}
        </main>
      </div>
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  );
}

export { Logo };
