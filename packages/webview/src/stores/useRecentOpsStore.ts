import { create } from 'zustand';
import type { ModuleRoute } from './useAppStore';

/** A recent operation displayed in the sidebar and status footer. */
export interface RecentOp {
  /** Unique identifier for the operation. */
  id: string;
  /** Module that produced the operation: the page a click on it opens. */
  type: ModuleRoute;
  /** What it does, for a run whose module does not say it (`runAct`). */
  action?: string;
  /** The org it writes to or reads, by its id in the registry. */
  orgId?: string;
  /** Short human-readable label. */
  label: string;
  /**
   * Current execution status: `partial` is a run that ended with part of its
   * work not done, `cancelled` a run the user or a caller stopped.
   */
  status: 'success' | 'partial' | 'running' | 'failed' | 'cancelled';
  /** Unix-ms timestamp of last status change. */
  timestamp: number;
  /** Optional record count. */
  recordCount?: number;
  /** Optional target org alias. */
  targetOrg?: string;
}

/** State and actions for recent operations tracking. */
interface RecentOpsState {
  /** The list of recent operations, newest first, capped at 10. */
  ops: RecentOp[];
  /** Add a new operation (prepend, cap at 10). */
  addOp: (op: RecentOp) => void;
  /** Partially update an existing operation by id. */
  updateOp: (id: string, updates: Partial<RecentOp>) => void;
  /** Clear all operations. */
  clearOps: () => void;
}

/** Zustand store for tracking recent operations across modules. */
export const useRecentOpsStore = create<RecentOpsState>((set) => ({
  ops: [],
  addOp: (op) => set((s) => ({ ops: [op, ...s.ops].slice(0, 10) })),
  updateOp: (id, updates) =>
    set((s) => ({
      ops: s.ops.map((o) => (o.id === id ? { ...o, ...updates } : o)),
    })),
  clearOps: () => set({ ops: [] }),
}));
