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
  BookOpen,
  Bot,
  Boxes,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  FileSearch,
  FlaskConical,
  GitCompareArrows,
  Keyboard,
  LayoutDashboard,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Package,
  PanelLeft,
  Plus,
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/overlays';
import { SeverityBadge } from './display';
import { ThinkingOrb } from './thinking-orb';

// ------------------------------------------------------------------------------ navigation model

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** App-icon gradient (macOS System Settings style). */
  tint: string;
  match?: (p: string) => boolean;
  roles?: string[];
}

const T = {
  blue: 'linear-gradient(180deg,#4da3ff,#0a6cff)',
  indigo: 'linear-gradient(180deg,#7b79ff,#4b46d8)',
  orange: 'linear-gradient(180deg,#ffb340,#ff8a00)',
  red: 'linear-gradient(180deg,#ff6b6b,#e5342a)',
  teal: 'linear-gradient(180deg,#4fd1e8,#1a9cb8)',
  pink: 'linear-gradient(180deg,#ff6b9a,#e8336e)',
  green: 'linear-gradient(180deg,#4cd97b,#1e9e4a)',
  purple: 'linear-gradient(180deg,#cf7bff,#9b3fd6)',
  yellow: 'linear-gradient(180deg,#ffd44d,#f0a800)',
  ai: 'linear-gradient(135deg,#5e7bff 0%,#a855f7 55%,#ec4899 100%)',
  brown: 'linear-gradient(180deg,#c59a6d,#8f6a43)',
  cyan: 'linear-gradient(180deg,#5ac8fa,#1e8ed8)',
  gray: 'linear-gradient(180deg,#a7a7ad,#6e6e75)',
  slate: 'linear-gradient(180deg,#7d8da6,#4c5a72)',
};

const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: 'Overview',
    items: [{ href: '/dashboard', label: 'Control tower', icon: LayoutDashboard, tint: T.blue }],
  },
  {
    group: 'Operations',
    items: [
      {
        href: '/transfers',
        label: 'Transfers',
        icon: ArrowLeftRight,
        tint: T.indigo,
        match: (p) => p.startsWith('/transfers'),
      },
      { href: '/inventory', label: 'Inventory', icon: Boxes, tint: T.orange },
      { href: '/discrepancies', label: 'Discrepancies', icon: TriangleAlert, tint: T.red },
      { href: '/traceability', label: 'Traceability', icon: FileSearch, tint: T.teal },
    ],
  },
  {
    group: 'Intelligence',
    items: [
      {
        href: '/intelligence',
        label: 'Shortage radar',
        icon: Radar,
        tint: T.pink,
        match: (p) => p === '/intelligence',
      },
      {
        href: '/intelligence/rebalance',
        label: 'Rebalancer',
        icon: GitCompareArrows,
        tint: T.green,
      },
      { href: '/intelligence/simulate', label: 'What-if', icon: FlaskConical, tint: T.purple },
      {
        href: '/intelligence/proposals',
        label: 'Proposals',
        icon: ClipboardList,
        tint: T.yellow,
        match: (p) => p.startsWith('/intelligence/proposals'),
      },
      { href: '/copilot', label: 'Operations Copilot', icon: Bot, tint: T.ai },
    ],
  },
  {
    group: 'Master data',
    items: [
      {
        href: '/warehouses',
        label: 'Warehouses',
        icon: WarehouseIcon,
        tint: T.brown,
        match: (p) => p.startsWith('/warehouses'),
      },
      { href: '/materials', label: 'Materials', icon: Package, tint: T.cyan },
    ],
  },
  {
    group: 'Governance',
    items: [
      { href: '/analytics', label: 'Analytics', icon: BarChart3, tint: T.green },
      {
        href: '/audit',
        label: 'Audit log',
        icon: ScrollText,
        tint: T.gray,
        roles: ['ADMIN', 'AUDITOR', 'WAREHOUSE_MANAGER'],
      },
      {
        href: '/admin/users',
        label: 'Access',
        icon: Users,
        tint: T.slate,
        roles: ['ADMIN', 'AUDITOR'],
      },
      { href: '/settings', label: 'Settings', icon: Settings, tint: T.gray },
    ],
  },
];

const ALL_ITEMS = NAV.flatMap((g) => g.items);
const isActive = (i: NavItem, p: string) =>
  i.match ? i.match(p) : p === i.href || p.startsWith(`${i.href}/`);
const DOCK = [
  '/dashboard',
  '/transfers',
  '/inventory',
  '/intelligence',
  '/intelligence/rebalance',
  '/copilot',
  '/traceability',
  '/analytics',
];

export function AppIcon({
  icon: Icon,
  tint,
  className,
  iconClassName,
}: {
  icon: LucideIcon;
  tint: string;
  className?: string;
  iconClassName?: string;
}) {
  return (
    <span
      className={cn('app-icon flex shrink-0 items-center justify-center', className)}
      style={{ background: tint }}
      aria-hidden
    >
      <Icon
        className={cn(
          'relative z-[1] text-white drop-shadow-[0_1px_1px_rgb(0_0_0/0.25)]',
          iconClassName,
        )}
        strokeWidth={2.1}
      />
    </span>
  );
}

function Logo({ className, size = 'md' }: { className?: string; size?: 'md' | 'lg' }) {
  return (
    <div className={cn('flex items-center gap-2.5', className)}>
      <LogoGlyph className={size === 'lg' ? 'size-12' : 'size-7'} />
      <div className="leading-none">
        <div
          className={cn('font-semibold tracking-tight', size === 'lg' ? 'text-2xl' : 'text-[15px]')}
        >
          Veyra
        </div>
        <div className="mt-1 text-[10.5px] tracking-wide text-muted-foreground">
          Every movement. Accounted for.
        </div>
      </div>
    </div>
  );
}

export function LogoGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      className={cn('shrink-0 drop-shadow-[0_1px_2px_rgb(0_0_0/0.25)]', className)}
      aria-hidden
    >
      <defs>
        <linearGradient id="veyra-g" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#4da3ff" />
          <stop offset="1" stopColor="#4b46d8" />
        </linearGradient>
        <linearGradient id="veyra-sheen" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.35" />
          <stop offset="0.55" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="7.2" fill="url(#veyra-g)" />
      <rect width="32" height="32" rx="7.2" fill="url(#veyra-sheen)" />
      <path
        d="M8.5 10 L16 23 L23.5 10"
        fill="none"
        stroke="white"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="16" cy="10" r="2.1" fill="white" />
    </svg>
  );
}

// ------------------------------------------------------------------------------ shared hooks

function useApprovalsCount(): number {
  const { user } = useAuth();
  return (
    useQuery({
      queryKey: ['ai-actions', 'inbox'],
      queryFn: () =>
        api<{ items: { id: string }[] }>('/ai/actions', { query: { box: 'inbox' } }).then(
          (r) => r.items,
        ),
      refetchInterval: 30_000,
      enabled: user.role !== 'AUDITOR',
    }).data?.length ?? 0
  );
}

const subscribeMinute = (cb: () => void) => {
  const id = setInterval(cb, 15_000);
  return () => clearInterval(id);
};
const clockText = () =>
  new Date()
    .toLocaleString('en-IN', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
    })
    .replace(',', '');

/** Client-only clock (no hydration mismatch: the server snapshot is empty). */
export function useClock(format: () => string = clockText): string {
  return React.useSyncExternalStore(subscribeMinute, format, () => '');
}

function readPref(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}
function writePref(key: string, value: boolean) {
  try {
    window.localStorage.setItem(key, value ? '1' : '0');
  } catch {
    /* storage unavailable — preference lasts for this session only */
  }
}

// ------------------------------------------------------------------------------ sidebar

function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const { user } = useAuth();
  const approvals = useApprovalsCount();
  return (
    <nav aria-label="Main" className="flex-1 space-y-4 overflow-y-auto px-2.5 pt-1 pb-4">
      {NAV.map((g) => {
        const items = g.items.filter((i) => !i.roles || i.roles.includes(user.role));
        if (!items.length) return null;
        return (
          <div key={g.group}>
            <div className="px-2 pb-1 text-[11px] font-semibold text-sidebar-muted">{g.group}</div>
            <ul className="space-y-px">
              {items.map((i) => {
                const active = isActive(i, pathname);
                return (
                  <li key={i.href}>
                    <Link
                      href={i.href}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'group flex h-[30px] items-center gap-2 rounded-[7px] px-1.5 text-[13px] text-sidebar-foreground transition-colors duration-150 outline-none hover:bg-sidebar-accent/70 focus-visible:ring-2 focus-visible:ring-primary/50 active:bg-sidebar-accent',
                        active && 'bg-sidebar-accent font-medium',
                      )}
                    >
                      <AppIcon
                        icon={i.icon}
                        tint={i.tint}
                        className="size-[22px] rounded-[6px]"
                        iconClassName="size-[13px]"
                      />
                      <span className="truncate">{i.label}</span>
                      {i.href === '/copilot' && approvals > 0 && (
                        <span
                          className="ml-auto flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-destructive px-1 text-[10.5px] font-semibold text-white"
                          title={`${approvals} action(s) awaiting your approval`}
                        >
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
    <div className="px-4 py-3 text-[11px] text-sidebar-muted">
      <div className="flex items-center gap-1.5">
        <ShieldCheck className="size-3.5" aria-hidden />
        {ROLE_LABELS[user.role]}
        {user.warehouseIds.length > 0 &&
          ` · ${user.warehouseIds.length} site${user.warehouseIds.length > 1 ? 's' : ''}`}
      </div>
      <div className="mt-0.5">Synthetic demo data</div>
    </div>
  );
}

/** Close · minimise · zoom. Glyphs appear on hover of the group, as on macOS. */
function TrafficLights({
  onClose,
  onMinimize,
  onZoom,
  zoomed,
}: {
  onClose: () => void;
  onMinimize: () => void;
  onZoom: () => void;
  zoomed: boolean;
}) {
  const btn =
    'flex size-3 items-center justify-center rounded-full shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.18)] outline-none focus-visible:ring-2 focus-visible:ring-primary/60';
  return (
    <div className="group/tl flex items-center gap-2" role="toolbar" aria-label="Window controls">
      <button
        type="button"
        onClick={onClose}
        className={cn(btn, 'bg-[#ff5f57]')}
        aria-label="Close — back to Control tower"
        title="Back to Control tower"
      >
        <X
          className="size-2 text-[#4d0000] opacity-0 group-hover/tl:opacity-100"
          strokeWidth={3.5}
        />
      </button>
      <button
        type="button"
        onClick={onMinimize}
        className={cn(btn, 'bg-[#febc2e]')}
        aria-label="Minimise sidebar"
        title="Toggle sidebar"
      >
        <span className="h-[1.5px] w-[7px] rounded bg-[#5a3a00] opacity-0 group-hover/tl:opacity-100" />
      </button>
      <button
        type="button"
        onClick={onZoom}
        className={cn(btn, 'bg-[#28c840]')}
        aria-label={zoomed ? 'Exit full window' : 'Zoom to full window'}
        title={zoomed ? 'Exit full window' : 'Full window'}
      >
        <svg
          viewBox="0 0 8 8"
          className="size-[7px] opacity-0 group-hover/tl:opacity-100"
          aria-hidden
        >
          <path d="M1 3.6V1h2.6zM7 4.4V7H4.4z" fill="#0b4d14" />
        </svg>
      </button>
    </div>
  );
}

// ------------------------------------------------------------------------------ menu bar

function LiveIndicator() {
  const { status } = useLive();
  const label =
    status === 'live'
      ? 'Live updates on'
      : status === 'polling'
        ? 'Live updates unavailable — refreshing periodically'
        : 'Connecting to live updates';
  return (
    <Tooltip content={label} side="bottom">
      <span
        className="hidden h-6 items-center gap-1.5 rounded-[5px] px-1.5 text-[12px] sm:inline-flex"
        aria-label={label}
      >
        <span
          className={cn(
            'relative flex size-[7px]',
            status === 'live'
              ? 'text-success'
              : status === 'polling'
                ? 'text-warning'
                : 'text-muted-foreground',
          )}
        >
          {status === 'live' && (
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-current opacity-60" />
          )}
          <span className="relative inline-flex size-[7px] rounded-full bg-current" />
        </span>
        {status === 'live' ? 'Live' : status === 'polling' ? 'Polling' : '…'}
      </span>
    </Tooltip>
  );
}

function Notifications({ compact = false }: { compact?: boolean }) {
  const alerts = useActiveAlerts();
  const { recent } = useLive();
  const top = (alerts.data?.items ?? [])
    .filter((a) => a.severity === 'CRITICAL' || a.severity === 'HIGH')
    .slice(0, 6);
  const count = (alerts.data?.counts?.CRITICAL ?? 0) + (alerts.data?.counts?.HIGH ?? 0);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Notifications${count ? `, ${count} high-priority alerts` : ''}`}
          className={cn(
            'relative flex items-center justify-center rounded-[5px] outline-none hover:bg-foreground/[0.08] focus-visible:ring-2 focus-visible:ring-primary/50 data-[state=open]:bg-foreground/[0.1]',
            compact ? 'size-8' : 'h-6 w-7',
          )}
        >
          <Bell className="size-[15px]" />
          {count > 0 && (
            <span className="absolute top-0 right-0 flex h-[13px] min-w-[13px] items-center justify-center rounded-full bg-destructive px-[3px] text-[9px] leading-none font-semibold text-white">
              {count > 99 ? '99+' : count}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[23rem] rounded-2xl p-0">
        <div className="flex items-center justify-between px-4 pt-3.5 pb-2">
          <span className="text-[13px] font-semibold">Needs attention</span>
          <Link
            href="/intelligence"
            className="text-[12px] font-medium text-primary hover:underline"
          >
            Open radar
          </Link>
        </div>
        <ul className="max-h-80 space-y-1.5 overflow-y-auto px-2.5 pb-2.5">
          {top.length === 0 && (
            <li className="px-3 py-6 text-center text-sm text-muted-foreground">
              No high-priority alerts
            </li>
          )}
          {top.map((a) => (
            <li key={a.id}>
              <Link
                href={a.transferId ? `/transfers/${a.transferId}` : `/intelligence?alert=${a.id}`}
                className="block rounded-xl bg-card/70 px-3 py-2.5 shadow-card transition-colors hover:bg-card"
              >
                <div className="flex items-start gap-2.5">
                  <AppIcon
                    icon={Radar}
                    tint={T.pink}
                    className="mt-0.5 size-7 rounded-[7px]"
                    iconClassName="size-4"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-[12.5px] leading-snug font-semibold">{a.title}</p>
                      <SeverityBadge severity={a.severity} />
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[12px] text-muted-foreground">
                      {a.message}
                    </p>
                  </div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
        {recent.length > 0 && (
          <div className="border-t border-foreground/[0.08]">
            <div className="px-4 pt-2.5 pb-1 text-[11px] font-semibold text-muted-foreground">
              Recent activity
            </div>
            <ul className="max-h-40 overflow-y-auto pb-2">
              {recent.slice(0, 8).map((e) => (
                <li
                  key={e.eventId}
                  className="flex items-center justify-between gap-2 px-4 py-1 text-xs"
                >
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

function Avatar({ name, className }: { name: string; className?: string }) {
  const initials = name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return (
    <span
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full bg-[linear-gradient(180deg,#a1a1aa,#71717a)] font-semibold text-white shadow-[inset_0_0.5px_0_rgb(255_255_255/0.4)]',
        className,
      )}
      aria-hidden
    >
      {initials}
    </span>
  );
}

function AboutDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" className="justify-items-center text-center">
        <LogoGlyph className="mt-2 size-20" />
        <DialogHeader className="items-center pr-0">
          <DialogTitle className="text-xl">Veyra</DialogTitle>
          <DialogDescription>Intelligent Material Operations Platform</DialogDescription>
        </DialogHeader>
        <p className="text-[12.5px] text-muted-foreground">Every movement. Accounted for.</p>
        <p className="text-[11.5px] text-muted-foreground">
          Independent demonstration product. All data shown is synthetic.
        </p>
      </DialogContent>
    </Dialog>
  );
}

function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const rows: [string, string][] = [
    ['Spotlight search', 'Ctrl / ⌘  K'],
    ['Toggle sidebar', 'Ctrl / ⌘  \\'],
    ['New transfer request', 'Ctrl / ⌘  Shift  N'],
    ['Close dialogs and menus', 'Esc'],
  ];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
        </DialogHeader>
        <dl className="divide-y divide-foreground/[0.06] rounded-xl bg-muted/60 px-3">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between py-2 text-[13px]">
              <dt>{k}</dt>
              <dd>
                <Kbd>{v}</Kbd>
              </dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}

function MenuBarMenu({
  label,
  children,
  bold,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  bold?: boolean;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        className={cn(
          'flex h-6 items-center rounded-[5px] px-2 text-[13px] outline-none hover:bg-foreground/[0.08] focus-visible:bg-foreground/[0.1] data-[state=open]:bg-foreground/[0.12]',
          bold && 'font-semibold',
        )}
      >
        {label}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={4} className="min-w-56">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MenuBar({
  onSpotlight,
  onToggleSidebar,
  onToggleZoom,
  zoomed,
  sidebarVisible,
}: {
  onSpotlight: () => void;
  onToggleSidebar: () => void;
  onToggleZoom: () => void;
  zoomed: boolean;
  sidebarVisible: boolean;
}) {
  const router = useRouter();
  const { user, logout } = useAuth();
  const { theme, setTheme } = useTheme();
  const clock = useClock();
  const [about, setAbout] = React.useState(false);
  const [shortcuts, setShortcuts] = React.useState(false);
  const items = ALL_ITEMS.filter((i) => !i.roles || i.roles.includes(user.role));
  return (
    <header className="material-menubar hairline-b fixed inset-x-0 top-0 z-40 hidden h-7 items-center gap-0.5 px-2.5 text-foreground lg:flex">
      <MenuBarMenu label={<LogoGlyph className="size-4" />}>
        <DropdownMenuItem onSelect={() => setAbout(true)}>About Veyra</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => router.push('/settings')}>
          <Settings /> Settings…
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void logout()}>
          <LogOut /> Sign out {user.name}…
        </DropdownMenuItem>
      </MenuBarMenu>
      <MenuBarMenu label="Veyra" bold>
        <DropdownMenuItem onSelect={() => router.push('/transfers/new')}>
          <Plus /> New transfer request <DropdownMenuShortcut>⇧⌘N</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => router.push('/copilot')}>
          <Bot /> Ask Operations Copilot
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onSpotlight}>
          <Search /> Search <DropdownMenuShortcut>⌘K</DropdownMenuShortcut>
        </DropdownMenuItem>
      </MenuBarMenu>
      <MenuBarMenu label="Go">
        {NAV.map((g, gi) => {
          const visible = items.filter((i) => g.items.includes(i));
          if (!visible.length) return null;
          return (
            <React.Fragment key={g.group}>
              {gi > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel>{g.group}</DropdownMenuLabel>
              {visible.map((i) => (
                <DropdownMenuItem key={i.href} onSelect={() => router.push(i.href)}>
                  <i.icon /> {i.label}
                </DropdownMenuItem>
              ))}
            </React.Fragment>
          );
        })}
      </MenuBarMenu>
      <MenuBarMenu label="View">
        <DropdownMenuItem onSelect={onToggleSidebar}>
          <PanelLeft /> {sidebarVisible ? 'Hide sidebar' : 'Show sidebar'}{' '}
          <DropdownMenuShortcut>⌘\</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onToggleZoom}>
          <Monitor /> {zoomed ? 'Exit full window' : 'Enter full window'}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Appearance</DropdownMenuLabel>
        {(
          [
            ['light', 'Light', Sun],
            ['dark', 'Dark', Moon],
            ['system', 'Match system', Monitor],
          ] as const
        ).map(([value, label, Icon]) => (
          <DropdownMenuItem key={value} onSelect={() => setTheme(value)}>
            <Icon /> {label}
            {theme === value && <DropdownMenuShortcut>✓</DropdownMenuShortcut>}
          </DropdownMenuItem>
        ))}
      </MenuBarMenu>
      <MenuBarMenu label="Help">
        <DropdownMenuItem onSelect={() => setShortcuts(true)}>
          <Keyboard /> Keyboard shortcuts
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => window.open('/api/docs', '_blank', 'noopener')}>
          <BookOpen /> API reference
        </DropdownMenuItem>
      </MenuBarMenu>

      <div className="ml-auto flex items-center gap-0.5">
        <LiveIndicator />
        <button
          type="button"
          onClick={onSpotlight}
          className="flex h-6 w-7 items-center justify-center rounded-[5px] outline-none hover:bg-foreground/[0.08] focus-visible:ring-2 focus-visible:ring-primary/50"
          aria-label="Spotlight search"
        >
          <Search className="size-[14px]" strokeWidth={2.4} />
        </button>
        <Notifications />
        <span className="px-2 text-[13px] tabular-nums" suppressHydrationWarning>
          {clock}
        </span>
        <AccountMenu />
      </div>
      <AboutDialog open={about} onOpenChange={setAbout} />
      <ShortcutsDialog open={shortcuts} onOpenChange={setShortcuts} />
    </header>
  );
}

function AccountMenu({ size = 'sm' }: { size?: 'sm' | 'md' }) {
  const { user, logout } = useAuth();
  const { theme, setTheme } = useTheme();
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        className="flex items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        aria-label="Account menu"
      >
        <Avatar
          name={user.name}
          className={size === 'sm' ? 'size-[20px] text-[8.5px]' : 'size-8 text-[11px]'}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-64">
        <div className="flex items-center gap-2.5 px-2 py-2">
          <Avatar name={user.name} className="size-9 text-[12px]" />
          <div className="min-w-0 leading-tight">
            <div className="truncate text-[13px] font-semibold">{user.name}</div>
            <div className="truncate text-[11.5px] text-muted-foreground">{user.email}</div>
            <div className="text-[11.5px] text-muted-foreground">{ROLE_LABELS[user.role]}</div>
          </div>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          {theme === 'dark' ? <Sun /> : <Moon />}{' '}
          {theme === 'dark' ? 'Light appearance' : 'Dark appearance'}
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

// ------------------------------------------------------------------------------ Spotlight

function Spotlight({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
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
  const items = ALL_ITEMS.filter((i) => !i.roles || i.roles.includes(user.role));
  // Results are filtered here (shouldFilter=false), so selection is controlled: it follows the
  // user's arrow keys while that item is still listed and otherwise defaults to the first result.
  const [selected, setSelected] = React.useState('');
  const tItems = q.length >= 2 ? (transfers.data?.items ?? []) : [];
  const mItems = q.length >= 2 ? (materials.data?.items ?? []) : [];
  const wItems = (warehouses.data ?? [])
    .filter(
      (w) => !q || `${w.code} ${w.name} ${w.address.city}`.toLowerCase().includes(q.toLowerCase()),
    )
    .slice(0, 6);
  const pItems = [
    {
      href: '/transfers/new',
      label: 'New transfer request',
      icon: Plus,
      tint: T.indigo,
    } as NavItem,
    ...items,
  ].filter((i) => !q || i.label.toLowerCase().includes(q.toLowerCase()));
  const canAsk = q.trim().length >= 3 && user.role !== 'AUDITOR';
  const values = [
    ...tItems.map((t) => `t-${t.id}`),
    ...mItems.map((m) => `m-${m.id}`),
    ...wItems.map((w) => `w-${w.id}`),
    ...pItems.map((i) => `p-${i.href}`),
    ...(canAsk ? ['ask-copilot'] : []),
  ];
  const active = values.includes(selected) ? selected : (values[0] ?? '');
  const row =
    'flex h-9 cursor-default items-center gap-2.5 rounded-[8px] px-2.5 text-[13.5px] text-foreground data-[selected=true]:bg-primary data-[selected=true]:text-primary-foreground [&[data-selected=true]_.sub]:text-primary-foreground/75';
  const heading =
    'px-2.5 pt-2 pb-1 text-[11.5px] font-semibold text-muted-foreground [&_[cmdk-group-heading]]:pb-1';
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        hideClose
        className="top-[14%] max-w-[680px] translate-y-0 gap-0 overflow-hidden rounded-[18px] bg-[var(--material-thick)] p-0 backdrop-blur-[40px] backdrop-saturate-[1.8] sm:max-w-[680px]"
      >
        <DialogTitle className="sr-only">Spotlight search</DialogTitle>
        <Command
          shouldFilter={false}
          value={active}
          onValueChange={setSelected}
          className="flex flex-col"
          label="Spotlight search"
          loop
        >
          <div className="flex items-center gap-3 px-4">
            <Search className="size-[22px] text-muted-foreground" strokeWidth={2.2} aria-hidden />
            <Command.Input
              value={q}
              onValueChange={setQ}
              placeholder="Spotlight Search"
              className="h-14 flex-1 bg-transparent text-[21px] font-light tracking-[-0.01em] outline-none placeholder:text-muted-foreground/70"
            />
            <Kbd>esc</Kbd>
          </div>
          <Command.List className="max-h-[56vh] overflow-y-auto border-t border-foreground/[0.08] p-2 empty:hidden">
            <Command.Empty className="py-8 text-center text-[13px] text-muted-foreground">
              No results for “{q}”
            </Command.Empty>
            {tItems.length > 0 && (
              <Command.Group heading="Transfers" className={heading}>
                {tItems.map((t) => (
                  <Command.Item
                    key={t.id}
                    value={`t-${t.id}`}
                    onSelect={() => go(`/transfers/${t.id}`)}
                    className={row}
                  >
                    <AppIcon
                      icon={ArrowLeftRight}
                      tint={T.indigo}
                      className="size-6 rounded-[6px]"
                      iconClassName="size-3.5"
                    />
                    <span className="font-mono text-[13px]">{t.number}</span>
                    <span className="sub ml-auto text-[12px] text-muted-foreground">
                      {t.source.code} → {t.destination.code} · {t.status.toLowerCase()}
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
            {mItems.length > 0 && (
              <Command.Group heading="Materials" className={heading}>
                {mItems.map((m) => (
                  <Command.Item
                    key={m.id}
                    value={`m-${m.id}`}
                    onSelect={() => go(`/traceability?materialId=${m.id}`)}
                    className={row}
                  >
                    <AppIcon
                      icon={Package}
                      tint={T.cyan}
                      className="size-6 rounded-[6px]"
                      iconClassName="size-3.5"
                    />
                    <span className="font-mono text-[13px]">{m.sku}</span>
                    <span className="sub truncate text-muted-foreground">{m.name}</span>
                    <span className="sub ml-auto text-[12px] text-muted-foreground">Trace</span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
            {wItems.length > 0 && (
              <Command.Group heading="Warehouses" className={heading}>
                {wItems.map((w) => (
                  <Command.Item
                    key={w.id}
                    value={`w-${w.id}`}
                    onSelect={() => go(`/warehouses/${w.id}`)}
                    className={row}
                  >
                    <AppIcon
                      icon={WarehouseIcon}
                      tint={T.brown}
                      className="size-6 rounded-[6px]"
                      iconClassName="size-3.5"
                    />
                    <span className="font-mono text-[13px]">{w.code}</span>{' '}
                    <span className="truncate">{w.name}</span>
                    <span className="sub ml-auto text-[12px] text-muted-foreground">
                      {w.address.city}
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
            {pItems.length > 0 && (
              <Command.Group heading="Go to" className={heading}>
                {pItems.map((i) => (
                  <Command.Item
                    key={i.href}
                    value={`p-${i.href}`}
                    onSelect={() => go(i.href)}
                    className={row}
                  >
                    <AppIcon
                      icon={i.icon}
                      tint={i.tint}
                      className="size-6 rounded-[6px]"
                      iconClassName="size-3.5"
                    />
                    {i.label}
                  </Command.Item>
                ))}
              </Command.Group>
            )}
            {canAsk && (
              <Command.Group heading="Operations Copilot" className={heading}>
                <Command.Item value="ask-copilot" onSelect={() => go(`/copilot?prompt=${encodeURIComponent(q.trim())}`)} className={row}>
                  <ThinkingOrb state="breathing" size={24} />
                  <span className="truncate">
                    Ask Copilot: <span className="font-medium">“{q.trim()}”</span>
                  </span>
                </Command.Item>
              </Command.Group>
            )}
          </Command.List>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------------------ Dock

/** Dock with cursor-proximity magnification (pure DOM updates on rAF — no React re-renders). */
function Dock({ hidden }: { hidden: boolean }) {
  const pathname = usePathname();
  const { user } = useAuth();
  const approvals = useApprovalsCount();
  const ref = React.useRef<HTMLDivElement>(null);
  const frame = React.useRef(0);
  const BASE = 46;
  const MAX = 74;
  const RANGE = 150;
  const items = DOCK.map((h) => ALL_ITEMS.find((i) => i.href === h)!).filter(
    (i) => !i.roles || i.roles.includes(user.role),
  );

  const magnify = (clientX: number | null) => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const icons = ref.current?.querySelectorAll<HTMLElement>('[data-dock-icon]');
      icons?.forEach((el) => {
        let size = BASE;
        if (clientX !== null) {
          const r = el.getBoundingClientRect();
          const d = Math.abs(clientX - (r.left + r.width / 2));
          const t = Math.max(0, 1 - d / RANGE);
          size = BASE + (MAX - BASE) * (1 - Math.cos(t * Math.PI)) * 0.5;
        }
        el.style.width = `${size}px`;
        el.style.height = `${size}px`;
      });
    });
  };
  const bounce = (e: React.MouseEvent<HTMLAnchorElement>) => {
    const icon = e.currentTarget.querySelector<HTMLElement>('[data-dock-bounce]');
    if (!icon || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    icon.style.animation = 'none';
    void icon.offsetWidth;
    icon.style.animation = 'dock-bounce 700ms cubic-bezier(0.3, 0.7, 0.4, 1)';
  };

  return (
    <div
      className={cn(
        'fixed inset-x-0 bottom-2 z-30 hidden justify-center transition-[transform,opacity] duration-500 ease-[var(--ease-out-quint)] lg:flex',
        hidden && 'pointer-events-none translate-y-[120%] opacity-0',
      )}
    >
      <nav
        ref={ref}
        aria-label="Dock"
        onMouseMove={(e) => magnify(e.clientX)}
        onMouseLeave={() => magnify(null)}
        className="material-regular material-edge flex items-end gap-1.5 rounded-[22px] px-2 pt-2 pb-[7px]"
      >
        {items.map((i) => {
          const active = isActive(i, pathname);
          return (
            <React.Fragment key={i.href}>
              <Link
                href={i.href}
                onClick={bounce}
                aria-label={i.label}
                aria-current={active ? 'page' : undefined}
                className="group relative flex flex-col items-center outline-none"
              >
                <span className="pointer-events-none absolute -top-9 rounded-[6px] bg-[var(--material-thick)] px-2 py-0.5 text-[12px] whitespace-nowrap opacity-0 shadow-[0_0_0_0.5px_var(--material-border),0_4px_12px_rgb(0_0_0/0.15)] backdrop-blur-xl transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100">
                  {i.label}
                </span>
                <span
                  data-dock-icon
                  className="relative block size-[46px] transition-[width,height] duration-150 ease-out"
                >
                  <span data-dock-bounce className="block size-full">
                    <AppIcon
                      icon={i.icon}
                      tint={i.tint}
                      className="size-full rounded-[22.5%] group-focus-visible:ring-2 group-focus-visible:ring-primary"
                      iconClassName="size-[48%]"
                    />
                  </span>
                  {i.href === '/copilot' && approvals > 0 && (
                    <span className="absolute -top-1 -right-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-destructive px-1 text-[10.5px] font-semibold text-white shadow">
                      {approvals}
                    </span>
                  )}
                </span>
                <span
                  className={cn(
                    'mt-[3px] size-1 rounded-full bg-foreground/70 transition-opacity',
                    active ? 'opacity-100' : 'opacity-0',
                  )}
                />
              </Link>
            </React.Fragment>
          );
        })}
        <span className="mx-1 h-11 w-px self-center bg-foreground/15" aria-hidden />
        <Link
          href="/transfers/new"
          onClick={bounce}
          aria-label="New transfer request"
          className="group relative flex flex-col items-center outline-none"
        >
          <span className="pointer-events-none absolute -top-9 rounded-[6px] bg-[var(--material-thick)] px-2 py-0.5 text-[12px] whitespace-nowrap opacity-0 shadow-[0_0_0_0.5px_var(--material-border),0_4px_12px_rgb(0_0_0/0.15)] backdrop-blur-xl transition-opacity group-hover:opacity-100">
            New transfer
          </span>
          <span
            data-dock-icon
            className="relative block size-[46px] transition-[width,height] duration-150 ease-out"
          >
            <span data-dock-bounce className="block size-full">
              <AppIcon
                icon={Plus}
                tint={T.gray}
                className="size-full rounded-[22.5%]"
                iconClassName="size-[50%]"
              />
            </span>
          </span>
          <span className="mt-[3px] size-1 rounded-full opacity-0" />
        </Link>
      </nav>
    </div>
  );
}

// ------------------------------------------------------------------------------ navigation feedback

/** Safari-style progress bar: starts when an internal link is clicked, completes on route change. */
function NavigationProgress() {
  const pathname = usePathname();
  const bar = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const el = bar.current;
    if (!el) return;
    el.style.transition = 'transform 260ms var(--ease-out-quint), opacity 400ms ease 200ms';
    el.style.transform = 'scaleX(1)';
    el.style.opacity = '0';
  }, [pathname]);
  React.useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement | null)?.closest('a');
      if (
        !a ||
        e.defaultPrevented ||
        e.button !== 0 ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        a.target === '_blank'
      )
        return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname)
        return;
      const el = bar.current;
      if (!el) return;
      el.style.transition = 'none';
      el.style.transform = 'scaleX(0)';
      el.style.opacity = '1';
      void el.offsetWidth;
      el.style.transition = 'transform 8s cubic-bezier(0.1, 0.8, 0.2, 1)';
      el.style.transform = 'scaleX(0.85)';
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);
  return (
    <div
      ref={bar}
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 z-20 h-[2.5px] origin-left bg-[linear-gradient(90deg,var(--primary),#5ac8fa)] opacity-0"
      style={{ transform: 'scaleX(0)' }}
    />
  );
}

function useTitle(pathname: string): NavItem | undefined {
  if (pathname === '/transfers/new')
    return { href: pathname, label: 'New transfer', icon: Plus, tint: T.indigo };
  return ALL_ITEMS.find((i) => isActive(i, pathname));
}

// ------------------------------------------------------------------------------ shell

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [sidebarHidden, setSidebarHidden] = React.useState(() => readPref('veyra.sidebarHidden'));
  const [zoomed, setZoomed] = React.useState(() => readPref('veyra.zoomed'));
  const scroller = React.useRef<HTMLDivElement>(null);
  const toolbar = React.useRef<HTMLDivElement>(null);
  const current = useTitle(pathname);

  const toggleSidebar = React.useCallback(() => {
    setSidebarHidden((h) => {
      writePref('veyra.sidebarHidden', !h);
      return !h;
    });
  }, []);
  const toggleZoom = () => {
    setZoomed((z) => {
      writePref('veyra.zoomed', !z);
      return !z;
    });
  };

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      } else if (mod && e.key === '\\') {
        e.preventDefault();
        toggleSidebar();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        router.push('/transfers/new');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [router, toggleSidebar]);

  // New page: start at the top of the window's scroll view.
  React.useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
    toolbar.current?.removeAttribute('data-scrolled');
  }, [pathname]);

  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (e.currentTarget.scrollTop > 4) toolbar.current?.setAttribute('data-scrolled', '');
    else toolbar.current?.removeAttribute('data-scrolled');
  };

  const lights = (
    <TrafficLights
      onClose={() => router.push('/dashboard')}
      onMinimize={toggleSidebar}
      onZoom={toggleZoom}
      zoomed={zoomed}
    />
  );

  return (
    <div className="mac-wallpaper min-h-dvh lg:h-dvh lg:overflow-hidden">
      <a
        href="#main"
        className="sr-only z-[70] rounded-md bg-card px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <MenuBar
        onSpotlight={() => setPaletteOpen(true)}
        onToggleSidebar={toggleSidebar}
        onToggleZoom={toggleZoom}
        zoomed={zoomed}
        sidebarVisible={!sidebarHidden}
      />

      {/* Mobile: compact bar + slide-over sidebar */}
      <header className="material-menubar hairline-b sticky top-0 z-30 flex h-12 items-center gap-1 px-2 lg:hidden">
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setMobileOpen(true)}
          aria-label="Open navigation"
        >
          <Menu />
        </Button>
        {current && (
          <AppIcon
            icon={current.icon}
            tint={current.tint}
            className="size-6 rounded-[6px]"
            iconClassName="size-3.5"
          />
        )}
        <span className="truncate text-[15px] font-semibold">{current?.label ?? 'Veyra'}</span>
        <div className="ml-auto flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setPaletteOpen(true)}
            aria-label="Search"
          >
            <Search />
          </Button>
          <Notifications compact />
          <span className="px-1">
            <AccountMenu size="md" />
          </span>
        </div>
      </header>
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation"
        >
          <div
            className="absolute inset-0 bg-black/30 animate-in fade-in-0"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="material-sidebar material-edge absolute inset-y-2 left-2 flex w-72 flex-col rounded-2xl animate-in duration-300 ease-[var(--ease-out-quint)] slide-in-from-left-full">
            <div className="flex items-center justify-between px-4 pt-4 pb-3">
              <Logo />
              <button
                onClick={() => setMobileOpen(false)}
                className="flex size-7 items-center justify-center rounded-full bg-foreground/[0.07]"
                aria-label="Close navigation"
              >
                <X className="size-4" />
              </button>
            </div>
            <SidebarNav onNavigate={() => setMobileOpen(false)} />
            <SidebarFooter />
          </aside>
        </div>
      )}

      {/* Desktop: the application window */}
      <div
        className={cn(
          'transition-[inset,border-radius] duration-500 ease-[var(--ease-out-quint)] lg:fixed lg:z-10',
          zoomed
            ? 'lg:inset-x-0 lg:top-7 lg:bottom-0'
            : 'lg:top-[38px] lg:right-3 lg:bottom-[84px] lg:left-3 xl:right-5 xl:left-5',
        )}
      >
        <div
          className={cn(
            'flex h-full overflow-hidden bg-background lg:shadow-window',
            zoomed ? 'lg:rounded-none' : 'lg:rounded-[12px]',
          )}
        >
          <aside
            className={cn(
              'material-sidebar relative hidden shrink-0 flex-col overflow-hidden border-r border-sidebar-border transition-[width,opacity] duration-400 ease-[var(--ease-out-quint)] lg:flex',
              sidebarHidden ? 'w-0 border-r-0 opacity-0' : 'w-[236px] opacity-100',
            )}
            aria-hidden={sidebarHidden || undefined}
          >
            <div className="flex h-[52px] shrink-0 items-center px-[18px]">{lights}</div>
            <div className="w-[236px] flex-1 overflow-hidden">
              <div className="flex h-full flex-col">
                <SidebarNav />
                <SidebarFooter />
              </div>
            </div>
          </aside>

          <div className="relative flex min-w-0 flex-1 flex-col">
            <div
              ref={toolbar}
              className="group/tb relative z-10 hidden h-[52px] shrink-0 items-center gap-2 px-4 transition-[box-shadow,background-color] duration-200 data-[scrolled]:bg-[var(--material-regular)] data-[scrolled]:shadow-[inset_0_-0.5px_0_var(--sidebar-border)] data-[scrolled]:backdrop-blur-xl lg:flex"
            >
              {sidebarHidden && <div className="mr-2">{lights}</div>}
              <Tooltip content={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'} side="bottom">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={toggleSidebar}
                  aria-label={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'}
                >
                  <PanelLeft />
                </Button>
              </Tooltip>
              <div className="flex items-center">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => router.back()}
                  aria-label="Back"
                >
                  <ChevronLeft className="size-[18px]" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => router.forward()}
                  aria-label="Forward"
                >
                  <ChevronRight className="size-[18px]" />
                </Button>
              </div>
              <div
                key={pathname}
                className="flex min-w-0 animate-in items-center gap-2 duration-300 fade-in-0 slide-in-from-left-1"
              >
                {current && (
                  <AppIcon
                    icon={current.icon}
                    tint={current.tint}
                    className="size-[22px] rounded-[6px]"
                    iconClassName="size-[13px]"
                  />
                )}
                <span className="truncate text-[14px] font-semibold">
                  {current?.label ?? 'Veyra'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                className="ml-auto flex h-[30px] w-64 items-center gap-1.5 rounded-[8px] bg-foreground/[0.055] px-2.5 text-[13px] text-muted-foreground transition-colors outline-none hover:bg-foreground/[0.08] focus-visible:ring-[3px] focus-visible:ring-primary/35 xl:w-72"
              >
                <Search className="size-[14px]" aria-hidden />
                <span className="flex-1 truncate text-left">Search</span>
                <Kbd>⌘K</Kbd>
              </button>
            </div>
            <NavigationProgress />
            <div
              ref={scroller}
              onScroll={onScroll}
              id="main"
              tabIndex={-1}
              className="relative flex-1 outline-none lg:overflow-y-auto"
            >
              <div
                key={pathname}
                className="mx-auto w-full max-w-[1480px] animate-page-in px-3 pt-4 pb-10 sm:px-6 lg:px-7 lg:pt-1"
              >
                {children}
              </div>
            </div>
          </div>
        </div>
      </div>

      <Dock hidden={zoomed} />
      <Spotlight open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  );
}

export { Logo };
