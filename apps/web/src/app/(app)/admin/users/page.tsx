'use client';

import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Pencil, Plus, Users } from 'lucide-react';
import { ROLES, ROLE_LABELS, type Role, type UserDto } from '@veyra/contracts';
import { api, errorMessage } from '@/lib/api';
import { relativeTime } from '@/lib/utils';
import { useWarehouses } from '@/lib/queries';
import { Field, PageHeader, Section } from '@/components/app/page';
import { Callout, Code, EmptyState, Pill } from '@/components/app/display';
import { DataTable } from '@/components/app/data-table';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Switch } from '@/components/ui/primitives';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/overlays';
import { useAuth } from '@/components/app/auth';

const ROLE_HELP: Record<Role, string> = {
  ADMIN: 'All warehouses; configuration, corrections, variance acceptance, access management.',
  WAREHOUSE_MANAGER: 'Approve/dispatch at assigned sources, receive/complete at assigned destinations, adjust stock at assigned sites.',
  OPERATOR: 'Request transfers and record receipts for assigned sites.',
  AUDITOR: 'Read-only across the organisation, including audit and ledger.',
};

function UserDialog({ user, onClose }: { user: UserDto | 'new'; onClose: () => void }) {
  const qc = useQueryClient();
  const warehouses = useWarehouses('ALL');
  const isNew = user === 'new';
  const [email, setEmail] = React.useState('');
  const [name, setName] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [role, setRole] = React.useState<Role>(isNew ? 'OPERATOR' : user.role);
  const [sites, setSites] = React.useState<string[]>(isNew ? [] : user.warehouseIds);
  const [active, setActive] = React.useState(isNew ? true : user.active);
  const [error, setError] = React.useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      isNew
        ? api<UserDto>('/users', { method: 'POST', body: { email, name, role, warehouseIds: sites, password } })
        : api<UserDto>(`/users/${user.id}/access`, { method: 'PUT', body: { role, warehouseIds: sites, active, expectedVersion: user.version } }),
    onSuccess: (u) => {
      toast.success(isNew ? `${u.email} created` : `Access updated for ${u.name}`);
      void qc.invalidateQueries({ queryKey: ['users'] });
      onClose();
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const needsSites = role === 'WAREHOUSE_MANAGER' || role === 'OPERATOR';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{isNew ? 'Invite user' : `Access for ${user.name}`}</DialogTitle>
          <DialogDescription>Role and warehouse scope are enforced by the server on every request, including copilot tools.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          {isNew && (
            <>
              <Field label="Name" htmlFor="u-name">
                <Input id="u-name" value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label="Email" htmlFor="u-email">
                <Input id="u-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Field label="Initial password" htmlFor="u-pw" hint="12+ chars with upper, lower and a digit" className="sm:col-span-2">
                <Input id="u-pw" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </Field>
            </>
          )}
          <Field label="Role" htmlFor="u-role" hint={ROLE_HELP[role]} className="sm:col-span-2">
            <Select value={role} onValueChange={(v) => setRole(v as Role)}>
              <SelectTrigger id="u-role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.map((r) => (
                  <SelectItem key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {needsSites && (
            <fieldset className="sm:col-span-2">
              <legend className="mb-2 text-[13px] font-medium">Warehouse access</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {(warehouses.data ?? []).map((w) => (
                  <label key={w.id} className="flex items-center gap-2 rounded-md border px-2.5 py-2 text-sm">
                    <Checkbox checked={sites.includes(w.id)} onCheckedChange={(on) => setSites((s) => (on ? [...s, w.id] : s.filter((x) => x !== w.id)))} />
                    <Code>{w.code}</Code> <span className="truncate text-muted-foreground">{w.name}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {!isNew && (
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <Switch checked={active} onCheckedChange={setActive} /> Account active (deactivating revokes all sessions)
            </label>
          )}
        </div>
        {needsSites && sites.length === 0 && <Callout tone="warning">Without warehouse access this user can only view network availability.</Callout>}
        {error && <Callout tone="danger" title="Not saved">{error}</Callout>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            {isNew ? 'Create user' : 'Save access'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function UsersPage() {
  const { can } = useAuth();
  const [editing, setEditing] = React.useState<UserDto | 'new' | null>(null);
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<{ items: UserDto[] }>('/users').then((r) => r.items) });
  const warehouses = useWarehouses('ALL');
  const code = (id: string) => warehouses.data?.find((w) => w.id === id)?.code ?? '…';
  return (
    <>
      <PageHeader
        title="Users & warehouse access"
        description="Role-based access with warehouse scoping. Source managers approve and dispatch; destination managers receive and complete."
        actions={can.admin && <Button onClick={() => setEditing('new')}><Plus /> Invite user</Button>}
      />
      <Section>
        <DataTable
          rows={users.data}
          loading={users.isLoading}
          error={users.error}
          onRetry={() => void users.refetch()}
          rowKey={(u) => u.id}
          empty={<EmptyState icon={Users} title="No users" />}
          columns={[
            { key: 'n', header: 'Name', sortValue: (u) => u.name, cell: (u) => <span><span className="font-medium">{u.name}</span><div className="text-xs text-muted-foreground">{u.email}</div></span> },
            { key: 'r', header: 'Role', sortValue: (u) => u.role, cell: (u) => <Pill tone={u.role === 'ADMIN' ? 'primary' : 'neutral'}>{ROLE_LABELS[u.role]}</Pill> },
            { key: 'w', header: 'Warehouses', cell: (u) => (u.role === 'ADMIN' || u.role === 'AUDITOR' ? <span className="text-xs text-muted-foreground">All (organisation-wide)</span> : <span className="flex flex-wrap gap-1">{u.warehouseIds.map((w) => <Code key={w} className="rounded bg-muted px-1">{code(w)}</Code>)}</span>) },
            { key: 's', header: 'Status', cell: (u) => <Pill tone={u.active ? 'success' : 'neutral'}>{u.active ? 'Active' : 'Inactive'}</Pill> },
            { key: 'l', header: 'Last sign-in', hideBelow: 'md', cell: (u) => <span className="text-xs text-muted-foreground">{relativeTime(u.lastLoginAt)}</span> },
            { key: 'a', header: <span className="sr-only">Edit</span>, align: 'right', cell: (u) => can.admin && <Button variant="ghost" size="sm" onClick={() => setEditing(u)}><Pencil /> Edit</Button> },
          ]}
        />
      </Section>
      {editing && <UserDialog user={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
