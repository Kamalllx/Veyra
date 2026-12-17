'use client';

import * as React from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { MeResponse, Role, SessionUser, FeatureFlags } from '@veyra/contracts';
import { api, onUnauthenticated, setCsrfToken } from '@/lib/api';

interface AuthContextValue {
  user: SessionUser;
  features: FeatureFlags;
  logout: () => Promise<void>;
  can: {
    admin: boolean;
    write: boolean;
    manage: (warehouseId: string) => boolean;
    scoped: (warehouseId: string) => boolean;
  };
  hasRole: (...roles: Role[]) => boolean;
}

const AuthContext = React.createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = React.useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthGate>');
  return ctx;
}

/** Loads the session, provides the CSRF token to the API client and redirects to /login when signed out. */
export function AuthGate({ children, fallback }: { children: React.ReactNode; fallback: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api<MeResponse>('/auth/me'),
    staleTime: 5 * 60_000,
    retry: false,
  });

  React.useEffect(() => {
    if (me.data) setCsrfToken(me.data.csrfToken);
  }, [me.data]);

  React.useEffect(
    () =>
      onUnauthenticated(() => {
        setCsrfToken(null);
        qc.clear();
        router.replace(`/login?next=${encodeURIComponent(pathname)}`);
      }),
    [qc, router, pathname],
  );

  React.useEffect(() => {
    if (me.isError) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [me.isError, router, pathname]);

  const value = React.useMemo<AuthContextValue | null>(() => {
    if (!me.data) return null;
    const user = me.data.user;
    const isAdmin = user.role === 'ADMIN';
    return {
      user,
      features: me.data.features,
      logout: async () => {
        await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
        setCsrfToken(null);
        qc.clear();
        router.replace('/login');
      },
      can: {
        admin: isAdmin,
        write: user.role !== 'AUDITOR',
        manage: (w) => isAdmin || (user.role === 'WAREHOUSE_MANAGER' && user.warehouseIds.includes(w)),
        scoped: (w) => isAdmin || user.role === 'AUDITOR' || user.warehouseIds.includes(w),
      },
      hasRole: (...roles) => roles.includes(user.role),
    };
  }, [me.data, qc, router]);

  if (!value) return <>{fallback}</>;
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
