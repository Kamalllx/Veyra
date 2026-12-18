'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, Copy, KeyRound } from 'lucide-react';
import { ROLE_LABELS, type MeResponse, type Role } from '@veyra/contracts';
import { api, errorMessage, setCsrfToken } from '@/lib/api';
import { Spinner } from '@/components/ui/button';
import { LogoGlyph, useClock } from '@/components/app/shell';
import { cn } from '@/lib/utils';

const schema = z.object({ email: z.email('Enter a valid email'), password: z.string().min(1, 'Enter your password') });

interface DemoAccount {
  email: string;
  name: string;
  role: Role;
  scope: string;
}
interface DemoAccess {
  enabled: boolean;
  password?: string;
  accounts: DemoAccount[];
}

const ROLE_TINT: Record<string, string> = {
  ADMIN: 'linear-gradient(180deg,#4da3ff,#0a6cff)',
  WAREHOUSE_MANAGER: 'linear-gradient(180deg,#4cd97b,#1e9e4a)',
  OPERATOR: 'linear-gradient(180deg,#cf7bff,#9b3fd6)',
  AUDITOR: 'linear-gradient(180deg,#a7a7ad,#6e6e75)',
};
const MANAGER_TINTS = ['linear-gradient(180deg,#4cd97b,#1e9e4a)', 'linear-gradient(180deg,#ffb340,#ff8a00)', 'linear-gradient(180deg,#4fd1e8,#1a9cb8)', 'linear-gradient(180deg,#ff6b9a,#e8336e)', 'linear-gradient(180deg,#c59a6d,#8f6a43)', 'linear-gradient(180deg,#7b79ff,#4b46d8)'];

const tintFor = (a: DemoAccount, i: number, accounts: DemoAccount[]) => {
  if (a.role !== 'WAREHOUSE_MANAGER') return ROLE_TINT[a.role] ?? ROLE_TINT.AUDITOR!;
  const idx = accounts.filter((x) => x.role === 'WAREHOUSE_MANAGER').indexOf(a);
  return MANAGER_TINTS[(idx >= 0 ? idx : i) % MANAGER_TINTS.length]!;
};

const initials = (n: string) =>
  n
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2);

const dateText = () => new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
const timeText = () => new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: false });

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = React.useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1400);
        });
      }}
      className="flex size-6 shrink-0 items-center justify-center rounded-md text-white/70 outline-none hover:bg-white/15 hover:text-white focus-visible:ring-2 focus-visible:ring-white/60"
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  );
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const [error, setError] = React.useState<string | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const date = useClock(dateText);
  const time = useClock(timeText);
  const demo = useQuery({ queryKey: ['demo-access'], queryFn: () => api<DemoAccess>('/auth/demo-access'), staleTime: Infinity, retry: false });
  const accounts = demo.data?.enabled ? demo.data.accounts : [];
  const demoPassword = demo.data?.enabled ? demo.data.password : undefined;
  const form = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { email: '', password: '' } });
  const email = useWatch({ control: form.control, name: 'email' });
  const password = useWatch({ control: form.control, name: 'password' });
  const selectedIndex = accounts.findIndex((d) => d.email === email);
  const selected = selectedIndex >= 0 ? accounts[selectedIndex] : undefined;
  const loaded = !!selected && !!demoPassword && password === demoPassword;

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

  const load = (a: DemoAccount) => {
    setError(null);
    form.setValue('email', a.email, { shouldValidate: true });
    if (demoPassword) form.setValue('password', demoPassword, { shouldValidate: true });
  };
  const signInAs = (a: DemoAccount) => {
    load(a);
    void onSubmit();
  };

  const fieldError = form.formState.errors.email?.message ?? form.formState.errors.password?.message;
  const primary = accounts.find((a) => a.role === 'ADMIN') ?? accounts[0];

  return (
    <div className="dark relative flex min-h-dvh flex-col items-center overflow-x-hidden px-5 pb-10 text-white">
      <div className="mac-wallpaper fixed inset-0 -z-10 scale-110 blur-[2px]" aria-hidden />
      <div className="fixed inset-0 -z-10 bg-black/25" aria-hidden />

      <header className="mt-[5vh] flex flex-col items-center text-center animate-rise-in">
        <p className="text-[18px] font-semibold text-white/85" suppressHydrationWarning>
          {date || ' '}
        </p>
        <p className="text-[72px] leading-none font-bold tracking-[-0.04em] text-white/90 tabular-nums sm:text-[92px]" suppressHydrationWarning>
          {time || ' '}
        </p>
      </header>

      <main className="mt-8 flex w-full max-w-2xl flex-col items-center gap-5 sm:mt-auto">
        <div className="flex flex-col items-center gap-3 animate-rise-in [animation-delay:120ms]">
          {selected ? (
            <span className="flex size-[72px] items-center justify-center rounded-full text-[24px] font-semibold shadow-[0_8px_30px_rgb(0_0_0/0.35),inset_0_1px_0_rgb(255_255_255/0.35)]" style={{ background: tintFor(selected, selectedIndex, accounts) }}>
              {initials(selected.name)}
            </span>
          ) : (
            <LogoGlyph className="size-[72px]" />
          )}
          <div className="text-center">
            <h1 className="text-[20px] font-semibold tracking-tight">{selected?.name ?? 'Veyra'}</h1>
            <p className="text-[12.5px] text-white/65">{selected ? `${ROLE_LABELS[selected.role]} · ${selected.scope}` : 'Every movement. Accounted for.'}</p>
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

        {accounts.length > 0 && demoPassword && (
          <section aria-labelledby="evaluator-access" className="w-full animate-rise-in rounded-[22px] bg-white/[0.11] p-4 shadow-[inset_0_0.5px_0_rgb(255_255_255/0.25),0_20px_50px_-20px_rgb(0_0_0/0.6)] backdrop-blur-2xl [animation-delay:280ms] sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-[9px] bg-[linear-gradient(180deg,#ffd44d,#f0a800)] text-[#3a2600] shadow-[inset_0_1px_0_rgb(255_255_255/0.5)]">
                  <KeyRound className="size-4" strokeWidth={2.4} />
                </span>
                <div>
                  <h2 id="evaluator-access" className="flex items-center gap-2 text-[15px] font-semibold">
                    Evaluator access
                    <span className="rounded-full bg-white/18 px-2 py-0.5 text-[10.5px] font-semibold tracking-wide uppercase">Demo · synthetic data</span>
                  </h2>
                  <p className="mt-0.5 text-[12.5px] text-white/70">Pick a role — its credentials load into the form. Each role sees different permissions and warehouses.</p>
                </div>
              </div>
              {primary && (
                <button
                  type="button"
                  onClick={() => signInAs(primary)}
                  disabled={form.formState.isSubmitting}
                  className="flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-[13px] font-semibold text-[#0a0a0f] shadow-[0_4px_14px_rgb(0_0_0/0.3)] transition-transform outline-none hover:scale-[1.03] focus-visible:ring-2 focus-visible:ring-white/70 active:scale-95 disabled:opacity-70"
                >
                  Sign in as {ROLE_LABELS[primary.role]} <ArrowRight className="size-4" strokeWidth={2.6} />
                </button>
              )}
            </div>

            <ul className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {accounts.map((a, i) => {
                const active = selected?.email === a.email;
                return (
                  <li key={a.email}>
                    <button
                      type="button"
                      onClick={() => load(a)}
                      onDoubleClick={() => signInAs(a)}
                      aria-pressed={active}
                      title={`Load ${a.email} (double-click to sign in)`}
                      className={cn(
                        'group flex w-full items-center gap-2.5 rounded-[14px] px-2.5 py-2 text-left transition-[background-color,box-shadow] outline-none hover:bg-white/12 focus-visible:ring-2 focus-visible:ring-white/60',
                        active && 'bg-white/18 shadow-[inset_0_0_0_1.5px_rgb(255_255_255/0.75)]',
                      )}
                    >
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-full text-[12.5px] font-semibold shadow-[0_3px_10px_rgb(0_0_0/0.3),inset_0_1px_0_rgb(255_255_255/0.35)] transition-transform duration-300 ease-[var(--ease-spring)] group-hover:scale-110" style={{ background: tintFor(a, i, accounts) }}>
                        {active ? <Check className="size-4" strokeWidth={3} /> : initials(a.name)}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-[12.5px] font-semibold">{ROLE_LABELS[a.role]}</span>
                        <span className="block truncate text-[11.5px] text-white/65">{a.scope}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>

            <div className={cn('mt-4 grid gap-2 rounded-[14px] bg-black/20 p-3 text-[12.5px] transition-opacity sm:grid-cols-[1fr_1fr_auto] sm:items-center', !selected && 'opacity-80')}>
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="text-white/55">Email</span>
                <span className="truncate font-mono">{selected?.email ?? 'choose a role above'}</span>
                {selected && <CopyButton value={selected.email} label="email" />}
              </div>
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="text-white/55">Password</span>
                <span className="truncate font-mono">{demoPassword}</span>
                <CopyButton value={demoPassword} label="password" />
              </div>
              {selected && (
                <button
                  type="button"
                  onClick={() => void onSubmit()}
                  disabled={form.formState.isSubmitting}
                  className="flex h-8 items-center justify-center gap-1.5 rounded-full bg-primary px-3.5 text-[12.5px] font-semibold text-white shadow-[inset_0_0.5px_0_rgb(255_255_255/0.35)] outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-white/70 active:scale-95 disabled:opacity-70"
                >
                  {loaded ? 'Credentials loaded — continue' : 'Continue'} <ArrowRight className="size-3.5" strokeWidth={2.6} />
                </button>
              )}
            </div>
          </section>
        )}
      </main>

      <footer className="mt-6 text-center text-[11px] text-white/45">Veyra · Independent demonstration product · All data shown is synthetic</footer>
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
