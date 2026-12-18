'use client';

import * as React from 'react';
import { ReactFlow, Background, Controls, Handle, Position, MarkerType, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useQuery } from '@tanstack/react-query';
import { formatQuantity, type NetworkGraphDto } from '@veyra/contracts';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { ErrorState, LoadingRows } from './display';
import { Switch } from '@/components/ui/primitives';

type NodeData = NetworkGraphDto['nodes'][number] & { scale: number; uom: string };

const HEALTH_RING: Record<string, string> = {
  OUT: 'ring-destructive',
  CRITICAL: 'ring-destructive',
  LOW: 'ring-warning',
  HEALTHY: 'ring-success',
  EXCESS: 'ring-info',
  UNPLANNED: 'ring-border',
};

function WarehouseNode({ data }: NodeProps<Node<NodeData>>) {
  const health = data.stock?.health;
  return (
    <div
      className={cn(
        'material-thick min-w-[124px] rounded-[12px] px-3 py-2 text-left shadow-[0_0_0_0.5px_var(--material-border),0_6px_18px_-6px_rgb(0_0_0/0.25)] ring-2 ring-offset-2 ring-offset-transparent transition-transform duration-300 ease-[var(--ease-out-quint)] hover:-translate-y-0.5',
        health ? HEALTH_RING[health] : 'ring-transparent',
        data.status === 'ARCHIVED' && 'opacity-50',
      )}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-muted-foreground/40" />
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-muted-foreground/40" />
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] font-semibold tracking-tight">{data.code}</span>
        {data.openAlerts > 0 && <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[9.5px] font-semibold text-white">{data.openAlerts}</span>}
      </div>
      <div className="text-[10.5px] text-muted-foreground">{data.city}</div>
      {data.stock && (
        <div className="mt-1 text-[11.5px] font-medium tabular">
          {formatQuantity(data.stock.available, data.scale)} <span className="text-muted-foreground">/ {formatQuantity(data.stock.targetStock, data.scale)}</span>
        </div>
      )}
    </div>
  );
}

const nodeTypes = { warehouse: WarehouseNode };

export function NetworkMap({ materialId, height = 380 }: { materialId?: string; height?: number }) {
  const [showRoutes, setShowRoutes] = React.useState(false);
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ['network', materialId ?? 'all'],
    queryFn: () => api<NetworkGraphDto>('/intelligence/network', { query: { materialId } }),
    refetchInterval: 60_000,
  });

  const { nodes, edges } = React.useMemo(() => {
    if (!data) return { nodes: [], edges: [] };
    const geo = data.nodes.filter((n) => n.geo);
    const lats = geo.map((n) => n.geo!.lat);
    const lngs = geo.map((n) => n.geo!.lng);
    const [minLat, maxLat, minLng, maxLng] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
    const W = 760;
    const H = 420;
    const scale = data.material?.scale ?? 0;
    const uom = data.material?.uom ?? '';
    const nodes: Node<NodeData>[] = data.nodes.map((n, i) => ({
      id: n.id,
      type: 'warehouse',
      position: n.geo
        ? { x: ((n.geo.lng - minLng) / Math.max(1e-6, maxLng - minLng)) * W, y: ((maxLat - n.geo.lat) / Math.max(1e-6, maxLat - minLat)) * H }
        : { x: (i % 4) * 190, y: H + 80 },
      data: { ...n, scale, uom },
      draggable: true,
    }));
    // Separate sites that are geographically close (e.g. Pune and Bhiwandi) so cards never overlap.
    const BOX_W = 150;
    const BOX_H = 84;
    for (let iter = 0; iter < 60; iter++) {
      let moved = false;
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i]!.position;
          const b = nodes[j]!.position;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          if (Math.abs(dx) < BOX_W && Math.abs(dy) < BOX_H) {
            const pushY = (BOX_H - Math.abs(dy)) / 2 + 1;
            const pushX = (BOX_W - Math.abs(dx)) / 2 + 1;
            if (pushY < pushX) {
              const dir = dy >= 0 ? 1 : -1;
              a.y -= dir * pushY;
              b.y += dir * pushY;
            } else {
              const dir = dx >= 0 ? 1 : -1;
              a.x -= dir * pushX;
              b.x += dir * pushX;
            }
            moved = true;
          }
        }
      }
      if (!moved) break;
    }
    const edges: Edge[] = data.edges
      .filter((e) => e.kind !== 'ROUTE' || showRoutes)
      .map((e) => {
        const style =
          e.kind === 'IN_TRANSIT'
            ? { stroke: 'var(--transit)', strokeWidth: 2 }
            : e.kind === 'RECOMMENDED'
              ? { stroke: 'var(--primary)', strokeWidth: 2.25, strokeDasharray: '6 4' }
              : { stroke: 'var(--border)', strokeWidth: 1 };
        const label =
          e.kind === 'ROUTE'
            ? undefined
            : e.quantity !== undefined
              ? `${formatQuantity(e.quantity, scale)} ${uom}`
              : e.label;
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          animated: e.kind === 'IN_TRANSIT',
          style,
          label,
          labelStyle: { fontSize: 10, fontFamily: 'var(--font-mono)', fill: 'var(--foreground)' },
          labelBgStyle: { fill: 'var(--card)' },
          labelBgPadding: [4, 2] as [number, number],
          markerEnd: e.kind === 'ROUTE' ? undefined : { type: MarkerType.ArrowClosed, color: e.kind === 'IN_TRANSIT' ? 'var(--transit)' : 'var(--primary)' },
        };
      });
    return { nodes, edges };
  }, [data, showRoutes]);

  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (isLoading) return <LoadingRows rows={5} />;
  const transit = data?.edges.filter((e) => e.kind === 'IN_TRANSIT').length ?? 0;
  const recommended = data?.edges.filter((e) => e.kind === 'RECOMMENDED').length ?? 0;

  return (
    <div className="relative">
      <div style={{ height }} className="w-full" role="img" aria-label={`Warehouse network with ${nodes.length} sites, ${transit} active flows and ${recommended} recommended paths`}>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.15 }} minZoom={0.3} maxZoom={2} proOptions={{ hideAttribution: true }} nodesConnectable={false}>
          <Background gap={22} size={1} color="var(--border)" />
          <Controls showInteractive={false} position="bottom-right" />
        </ReactFlow>
      </div>
      <div className="pointer-events-none absolute bottom-2 left-2 flex flex-wrap gap-2 text-[11px]">
        <span className="material-thick material-edge pointer-events-auto flex items-center gap-3 rounded-full px-3 py-1.5">
          <span className="flex items-center gap-1">
            <span className="h-0.5 w-4 bg-transit" /> In flight ({transit})
          </span>
          {materialId && (
            <span className="flex items-center gap-1">
              <span className="h-0.5 w-4 border-t-2 border-dashed border-primary" /> Recommended ({recommended})
            </span>
          )}
          <label className="flex items-center gap-1.5">
            <Switch checked={showRoutes} onCheckedChange={setShowRoutes} aria-label="Show configured routes" className="scale-75" /> Routes
          </label>
        </span>
      </div>
    </div>
  );
}
