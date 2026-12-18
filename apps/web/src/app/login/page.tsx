'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import type { MeResponse } from '@veyra/contracts';
import { api, errorMessage, setCsrfToken } from '@/lib/api';
import { Spinner } from '@/components/ui/button';
import { LogoGlyph, useClock } from '@/components/app/shell';
import { cn } from '@/lib/utils';

const schema = z.object({ email: z.email('Enter a valid email'), password: z.string().min(1, 'Enter your password') });

const DEMO = [
  { email: 'admin@veyra.demo', name: 'Aarav Mehta', role: 'Operations admin', tint: 'linear-gradient(180deg,#4da3ff,#0a6cff)' },
  { email: 'pune.manager@veyra.demo', name: 'Vikram Kulkarni', role: 'Manager · Pune', tint: 'linear-gradient(180deg,#4cd97b,#1e9e4a)' },
  { email: 'blr.manager@veyra.demo', name: 'Anika Rao', role: 'Manager · Bengaluru', tint: 'linear-gradient(180deg,#ffb340,#ff8a00)' },
  { email: 'pune.operator@veyra.demo', name: 'Rohan Deshpande', role: 'Operator · Pune', tint: 'linear-gradient(180deg,#cf7bff,#9b3fd6)' },
  { email: 'auditor@veyra.demo', name: 'Kavya Iyer', role: 'Auditor', tint: 'linear-gradient(180deg,#a7a7ad,#6e6e75)' },
];

const initials = (n: string) =>
  n
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2);

const dateText = () => new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
const timeText = () => new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: false });

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const [error, setError] = React.useState<string | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const date = useClock(dateText);
  const time = useClock(timeText);
  const form = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { email: '', password: '' } });
  const email = useWatch({ control: form.control, name: 'email' });
  const selected = DEMO.find((d) => d.email === email);

  const onSubmit = form.handleSubmit(
    async (values) => {
      setError(null);
      try {
        const me = await api<MeResponse>('/auth/login', { method: 'POST', body: values });
        setCsrfToken(me.csrfToken);
        qc.setQueryData(['me'], me);
        const next = params.get('next');
        router.replace(next && next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard');
      } catch (err) {
        setError(errorMessage(err));
        setAttempt((a) => a + 1); // re-keys the field group → macOS "wrong password" shake
        form.setValue('password', '');
      }
    },
    () => setAttempt((a) => a + 1),
  );

  const fieldError = form.formState.errors.email?.message ?? form.formState.errors.password?.message;

  return (
    <div className="dark relative flex min-h-dvh flex-col items-center overflow-hidden px-5 text-white">
      <div className="mac-wallpaper absolute inset-0 -z-10 scale-110 blur-[2px]" aria-hidden />
      <div className="absolute inset-0 -z-10 bg-black/25" aria-hidden />

      <header className="mt-[8vh] flex flex-col items-center text-center animate-rise-in">
        <p className="text-[19px] font-semibold text-white/85" suppressHydrationWarning>
          {date || ' '}
        </p>
        <p className="text-[86px] leading-none font-bold tracking-[-0.04em] text-white/90 tabular-nums sm:text-[104px]" suppressHydrationWarning>
          {time || ' '}
        </p>
      </header>

      <main className="mt-auto mb-[9vh] flex w-full max-w-md flex-col items-center gap-6">
        <div className="flex flex-col items-center gap-3 animate-rise-in [animation-delay:120ms]">
          {selected ? (
            <span className="flex size-20 items-center justify-center rounded-full text-[26px] font-semibold shadow-[0_8px_30px_rgb(0_0_0/0.35),inset_0_1px_0_rgb(255_255_255/0.35)]" style={{ background: selected.tint }}>
              {initials(selected.name)}
            </span>
          ) : (
            <LogoGlyph className="size-20" />
          )}
          <div className="text-center">
            <h1 className="text-[20px] font-semibold tracking-tight">{selected?.name ?? 'Veyra'}</h1>
            <p className="text-[12.5px] text-white/65">{selected?.role ?? 'Every movement. Accounted for.'}</p>
          </div>
        </div>

        <form onSubmit={onSubmit} noValidate className="flex w-full max-w-[300px] flex-col items-stretch gap-2.5 animate-rise-in [animation-delay:200ms]">
          <div key={attempt} className={cn('flex flex-col gap-2', attempt > 0 && 'animate-[login-shake_480ms_cubic-bezier(.36,.07,.19,.97)]')}>
            <label htmlFor="email" className="sr-only">
              Email
            </label>
            <input
              id="email"
              type="email"
              autoComplete="username"
              placeholder="Email"
              aria-invalid={!!form.formState.errors.email}
              className="h-9 rounded-full bg-white/18 px-4 text-[13.5px] text-white shadow-[inset_0_0.5px_0_rgb(255_255_255/0.25)] backdrop-blur-xl outline-none placeholder:text-white/55 focus:bg-white/24 focus:ring-2 focus:ring-white/40"
              {...form.register('email')}
            />
            <div className="relative">
              <label htmlFor="password" className="sr-only">
                Password
              </label>
              <input
                id="password"
                type="password"
                autoComplete="current-password"
                autoFocus
                placeholder="Enter Password"
                aria-invalid={!!form.formState.errors.password}
                className="h-9 w-full rounded-full bg-white/18 pr-11 pl-4 text-[13.5px] text-white shadow-[inset_0_0.5px_0_rgb(255_255_255/0.25)] backdrop-blur-xl outline-none placeholder:text-white/55 focus:bg-white/24 focus:ring-2 focus:ring-white/40"
                {...form.register('password')}
              />
              <button
                type="submit"
                aria-label="Sign in"
                disabled={form.formState.isSubmitting}
                className="absolute top-1/2 right-1 flex size-7 -translate-y-1/2 items-center justify-center rounded-full bg-white/25 text-white transition-[background-color,transform] outline-none hover:bg-white/35 focus-visible:ring-2 focus-visible:ring-white/60 active:scale-90 disabled:opacity-70"
              >
                {form.formState.isSubmitting ? <Spinner className="size-3.5" label="Signing in" /> : <ArrowRight className="size-4" strokeWidth={2.6} />}
              </button>
            </div>
          </div>
          <p role="alert" aria-live="polite" className={cn('min-h-5 text-center text-[12.5px] text-white/85 transition-opacity', error || fieldError ? 'opacity-100' : 'opacity-0')}>
            {error ?? fieldError ?? ' '}
          </p>
        </form>

        <div className="w-full animate-rise-in [animation-delay:280ms]">
          <p className="mb-2.5 text-center text-[11.5px] text-white/60">Demo accounts · synthetic data · password in the README</p>
          <ul className="flex flex-wrap justify-center gap-3">
            {DEMO.map((d) => (
              <li key={d.email}>
                <button
                  type="button"
                  onClick={() => {
                    form.setValue('email', d.email, { shouldValidate: true });
                    document.getElementById('password')?.focus();
                  }}
                  aria-pressed={selected?.email === d.email}
                  title={`${d.name} — ${d.email}`}
                  className="group flex w-16 flex-col items-center gap-1 rounded-xl p-1 outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                >
                  <span
                    className={cn(
                      'flex size-11 items-center justify-center rounded-full text-[14px] font-semibold shadow-[0_4px_14px_rgb(0_0_0/0.3),inset_0_1px_0_rgb(255_255_255/0.35)] transition-transform duration-300 ease-[var(--ease-spring)] group-hover:scale-110 group-active:scale-95',
                      selected?.email === d.email && 'ring-2 ring-white/90 ring-offset-2 ring-offset-transparent',
                    )}
                    style={{ background: d.tint }}
                  >
                    {initials(d.name)}
                  </span>
                  <span className="w-full truncate text-center text-[11px] text-white/80">{d.name.split(' ')[0]}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </main>

      <footer className="absolute bottom-3 text-[11px] text-white/45">Veyra · Independent demonstration product · All data shown is synthetic</footer>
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
