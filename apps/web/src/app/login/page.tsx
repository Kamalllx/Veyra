'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Lock } from 'lucide-react';
import type { MeResponse } from '@veyra/contracts';
import { api, errorMessage, setCsrfToken } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/primitives';
import { Field } from '@/components/app/page';
import { Callout } from '@/components/app/display';
import { Logo } from '@/components/app/shell';

const schema = z.object({ email: z.email('Enter a valid email'), password: z.string().min(1, 'Enter your password') });

const DEMO = [
  { email: 'admin@veyra.demo', role: 'Operations admin', scope: 'All sites' },
  { email: 'pune.manager@veyra.demo', role: 'Warehouse manager', scope: 'Pune (PNQ-01)' },
  { email: 'blr.manager@veyra.demo', role: 'Warehouse manager', scope: 'Bengaluru (BLR-01)' },
  { email: 'pune.operator@veyra.demo', role: 'Operator', scope: 'Pune (PNQ-01)' },
  { email: 'auditor@veyra.demo', role: 'Auditor', scope: 'Read-only' },
];

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const [error, setError] = React.useState<string | null>(null);
  const form = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { email: '', password: '' } });

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      const me = await api<MeResponse>('/auth/login', { method: 'POST', body: values });
      setCsrfToken(me.csrfToken);
      qc.setQueryData(['me'], me);
      const next = params.get('next');
      router.replace(next && next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard');
    } catch (err) {
      setError(errorMessage(err));
    }
  });

  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-sidebar p-10 text-sidebar-foreground lg:flex">
        <Logo />
        <div className="relative z-10 max-w-md space-y-5">
          <h1 className="text-3xl leading-tight font-semibold tracking-tight text-white">Material operations with a ledger you can trust.</h1>
          <p className="text-[15px] leading-relaxed text-sidebar-foreground/85">
            Transfers reconcile atomically. Shortages surface before they stop a line. Rebalancing plans are computed, explained, and only ever executed by people.
          </p>
          <ul className="space-y-2 text-sm text-sidebar-foreground/80">
            {['Transactional reservations and completion', 'Deterministic optimiser with what-if simulation', 'Bounded AI copilot with human-confirmed proposals'].map((t) => (
              <li key={t} className="flex items-center gap-2">
                <span className="size-1.5 rounded-full bg-sidebar-primary" /> {t}
              </li>
            ))}
          </ul>
        </div>
        <svg className="pointer-events-none absolute right-0 bottom-0 w-[70%] opacity-[0.16]" viewBox="0 0 400 300" aria-hidden>
          {[
            [60, 220, 180, 120],
            [180, 120, 320, 170],
            [180, 120, 250, 40],
            [60, 220, 250, 260],
            [250, 260, 320, 170],
          ].map(([x1, y1, x2, y2], i) => (
            <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke="currentColor" strokeWidth="1.5" strokeDasharray="4 5" />
          ))}
          {[
            [60, 220],
            [180, 120],
            [320, 170],
            [250, 40],
            [250, 260],
          ].map(([x, y], i) => (
            <circle key={i} cx={x} cy={y} r={i === 1 ? 9 : 6} fill="currentColor" />
          ))}
        </svg>
        <p className="relative z-10 text-xs text-sidebar-muted">Independent demonstration product. All data shown is synthetic.</p>
      </section>
      <section className="flex items-center justify-center px-5 py-10">
        <div className="w-full max-w-sm space-y-6">
          <div className="lg:hidden">
            <div className="inline-block rounded-lg bg-sidebar px-3 py-2">
              <Logo />
            </div>
          </div>
          <div>
            <h2 className="text-xl font-semibold tracking-tight">Sign in</h2>
            <p className="mt-1 text-sm text-muted-foreground">Use your Veyra account to continue.</p>
          </div>
          {error && (
            <Callout tone="danger" icon={Lock} title="Sign-in failed">
              {error}
            </Callout>
          )}
          <form onSubmit={onSubmit} className="space-y-4" noValidate>
            <Field label="Email" htmlFor="email" error={form.formState.errors.email?.message}>
              <Input id="email" type="email" autoComplete="username" autoFocus aria-invalid={!!form.formState.errors.email} {...form.register('email')} />
            </Field>
            <Field label="Password" htmlFor="password" error={form.formState.errors.password?.message}>
              <Input id="password" type="password" autoComplete="current-password" aria-invalid={!!form.formState.errors.password} {...form.register('password')} />
            </Field>
            <Button type="submit" className="w-full" loading={form.formState.isSubmitting}>
              Sign in <ArrowRight />
            </Button>
          </form>
          <div className="rounded-lg border bg-card p-3">
            <p className="mb-2 text-xs font-medium text-muted-foreground">Demo accounts (synthetic data · password in README)</p>
            <ul className="space-y-1">
              {DEMO.map((d) => (
                <li key={d.email}>
                  <button
                    type="button"
                    onClick={() => form.setValue('email', d.email, { shouldValidate: true })}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 outline-none"
                  >
                    <span className="font-mono">{d.email}</span>
                    <span className="text-muted-foreground">{d.scope}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
