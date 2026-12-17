'use client';

import { useQuery } from '@tanstack/react-query';
import type { AlertDto, MaterialDto, PolicyDto, RouteDto, WarehouseDto } from '@veyra/contracts';
import { api } from './api';

export function useWarehouses(status: 'ACTIVE' | 'ARCHIVED' | 'ALL' = 'ACTIVE') {
  return useQuery({
    queryKey: ['warehouses', status],
    queryFn: () => api<{ items: WarehouseDto[] }>('/warehouses', { query: { status } }).then((r) => r.items),
    staleTime: 60_000,
  });
}

export function useMaterials(q?: string, opts: { active?: 'true' | 'false' | 'all'; limit?: number } = {}) {
  return useQuery({
    queryKey: ['materials', q ?? '', opts.active ?? 'true', opts.limit ?? 50],
    queryFn: () => api<{ items: MaterialDto[]; nextCursor: string | null }>('/materials', { query: { q, active: opts.active ?? 'true', limit: opts.limit ?? 50 } }),
    staleTime: 60_000,
    placeholderData: (prev) => prev,
  });
}

export function useMaterial(id: string | undefined) {
  return useQuery({
    queryKey: ['material', id],
    queryFn: () => api<MaterialDto & { lots: { lotNumber: string; createdAt: string }[] }>(`/materials/${id}`),
    enabled: !!id,
    staleTime: 60_000,
  });
}

export function useRoutes() {
  return useQuery({ queryKey: ['routes'], queryFn: () => api<{ items: RouteDto[] }>('/routes').then((r) => r.items), staleTime: 60_000 });
}

export function usePolicy() {
  return useQuery({ queryKey: ['policy'], queryFn: () => api<PolicyDto>('/policy'), staleTime: 60_000 });
}

export function useActiveAlerts() {
  return useQuery({
    queryKey: ['alerts', 'ACTIVE'],
    queryFn: () => api<{ items: AlertDto[]; counts: Record<string, number>; total: number }>('/alerts', { query: { state: 'ACTIVE', limit: 200 } }),
    refetchInterval: 60_000,
  });
}
