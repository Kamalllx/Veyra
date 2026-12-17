import type { HandlingCapability, Objective, WarehouseRef } from '@veyra/contracts';

/** Snapshot of one warehouse's position for a single material (and lot), taken at plan time. */
export interface NodeStock {
  ref: WarehouseRef;
  active: boolean;
  capabilities: readonly HandlingCapability[];
  onHand: number;
  reserved: number;
  safetyStock: number;
  targetStock: number;
  /** Confirmed inbound transfers (APPROVED/DISPATCHED/RECEIVED) with ETA in hours from now. */
  inbound: readonly { transferId: string; quantity: number; etaHours: number }[];
  inventoryVersion: number | null;
}

/** Configured route assumption between two warehouses. Synthetic — not a carrier quotation. */
export interface Lane {
  sourceId: string;
  destinationId: string;
  costPerUnitPaise: number;
  leadTimeHours: number;
  capabilities: readonly HandlingCapability[];
  maxUnitsPerTransfer?: number | undefined;
  active: boolean;
}

export interface MaterialSpec {
  id: string;
  scale: number;
  handlingRequirements: readonly HandlingCapability[];
  freightFactorBp: number;
}

export interface PlanningPolicy {
  donorFloorOfTargetBp: number;
  balancedLeadTimeWeightPaise: number;
  excessMultiplierBp: number;
  projectionHorizonHours: number;
}

export interface PlanLeg {
  sourceId: string;
  destinationId: string;
  quantity: number;
  costPaise: number;
  leadTimeHours: number;
}

export interface CandidateEvaluation {
  warehouse: WarehouseRef;
  available: number;
  floor: number;
  surplus: number;
  eligible: boolean;
  rejectionReasons: string[];
  lane: Lane | null;
  allocated: number;
}

export interface DestinationOutcome {
  warehouse: WarehouseRef;
  projected: number;
  safetyStock: number;
  targetStock: number;
  requested: number;
  allocated: number;
  unmet: number;
}

export interface PlanResult {
  algorithm: 'GREEDY_SINGLE_DESTINATION' | 'MIN_COST_FLOW';
  optimality: 'OPTIMAL_FOR_COST_MODEL' | 'HEURISTIC';
  objective: Objective;
  legs: PlanLeg[];
  candidates: CandidateEvaluation[];
  destinations: DestinationOutcome[];
  totals: { requested: number; allocated: number; unmet: number; costPaise: number; maxLeadTimeHours: number };
  constraints: string[];
  assumptions: string[];
}
