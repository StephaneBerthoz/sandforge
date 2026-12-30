import { create } from 'zustand';
import type { UIConflict, ConflictStrategy, FieldResolution } from '@sandforge/shared';
import { sendBridgeMessage } from '../bridge/sendBridgeMessage';

/** Maximum number of conflicts stored before FIFO eviction. */
const MAX_CONFLICTS = 500;

/** State shape for the conflict resolution store. */
export interface ConflictStoreState {
  /** All tracked conflicts. */
  conflicts: UIConflict[];
  /** Currently selected conflict ID for detail view. */
  selectedConflictId: string | null;
  /** Object API name filter (null = show all). */
  filterObject: string | null;
  /** Conflict type filter (null = show all). */
  filterType: string | null;
}

/** Actions available on the conflict store. */
export interface ConflictStoreActions {
  /** Add a conflict the host holds for a decision, or holds again: in place of the one listed under its id. */
  addConflict: (conflict: UIConflict) => void;
  /** Add the conflicts a status names, deduplicating by id: one decided here stays decided. */
  addConflicts: (conflicts: UIConflict[]) => void;
  /** Select a conflict by id for detail view. */
  selectConflict: (id: string | null) => void;
  /** Set the object API name filter. */
  setFilterObject: (objectApiName: string | null) => void;
  /** Set the conflict type filter. */
  setFilterType: (type: string | null) => void;
  /** Resolve a single conflict and send message to extension. */
  resolveConflict: (
    id: string,
    resolution: ConflictStrategy,
    fieldResolutions?: Record<string, FieldResolution>,
  ) => void;
  /** Resolve all unresolved conflicts with source_wins strategy. */
  resolveAllSource: () => void;
  /** Resolve all unresolved conflicts with target_wins strategy. */
  resolveAllTarget: () => void;
  /** Remove all resolved conflicts from the array. */
  clearResolved: () => void;
  /** Mark a conflict undecided again: the host could not apply the decision. */
  reopenConflict: (id: string) => void;
  /** Note that the decision on a conflict was settled without a write, as the host said. */
  settledUnwritten: (id: string) => void;
}

/**
 * The decisions sent and not yet answered, by the id of their message: one
 * the host drops answers `bridge:error` under that id, and its changes are
 * undecided again. Shown decided, they were dropped in silence.
 */
const unanswered = new Map<string, string[]>();

/** Most decisions kept waiting for an answer; the oldest go first. */
const MAX_UNANSWERED = 1_000;

function awaitAnswer(messageId: string, conflictIds: string[]): void {
  unanswered.set(messageId, conflictIds);
  if (unanswered.size > MAX_UNANSWERED) {
    const oldest = unanswered.keys().next().value;
    if (oldest !== undefined) unanswered.delete(oldest);
  }
}

/** Send a resolve-conflict message to the extension. */
function sendResolveMessage(
  conflictId: string,
  resolution: ConflictStrategy,
  fieldResolutions?: Record<string, FieldResolution>,
): void {
  const id = sendBridgeMessage('realtime:resolve-conflict', {
    conflictId,
    resolution,
    fieldResolutions,
  });
  awaitAnswer(id, [conflictId]);
}

/** Send one decision on several conflicts, in one message whatever their number. */
function sendResolveManyMessage(conflictIds: string[], resolution: ConflictStrategy): void {
  if (conflictIds.length === 0) return;
  const id = sendBridgeMessage('realtime:resolve-conflicts', { conflictIds, resolution });
  awaitAnswer(id, conflictIds);
}

/** The host answered a decision's message: it reached the session. */
export function decisionAnswered(messageId: string): void {
  unanswered.delete(messageId);
}

/** The host dropped a decision's message: its conflicts are undecided again. */
export function decisionDropped(messageId: string): void {
  const ids = unanswered.get(messageId);
  if (!ids) return;
  unanswered.delete(messageId);
  for (const id of ids) useConflictStore.getState().reopenConflict(id);
}

/**
 * Insert conflicts into array with deduplication and FIFO eviction at MAX_CONFLICTS.
 *
 * One listed already is taken as the host says it now: held again, its record
 * edited in the target since it was shown, it is to be decided on what the
 * target holds.
 *
 * @param undecided - Whether the host says those incoming are to be decided,
 *   those decided here included. A status it sent as a decision was on its way
 *   says nothing of that one.
 */
function insertConflicts(
  existing: UIConflict[],
  incoming: UIConflict[],
  undecided: boolean,
): UIConflict[] {
  const now = new Map(incoming.map((conflict) => [conflict.id, conflict]));
  const listed = new Set(existing.map((c) => c.id));
  const merged = [
    ...existing.map((c) => (undecided || !c.resolved ? (now.get(c.id) ?? c) : c)),
    ...[...now.values()].filter((c) => !listed.has(c.id)),
  ];

  // FIFO eviction: keep the most recent MAX_CONFLICTS
  if (merged.length > MAX_CONFLICTS) {
    return merged.slice(merged.length - MAX_CONFLICTS);
  }
  return merged;
}

/** Zustand store for managing conflict resolution state in the WebView. */
export const useConflictStore = create<ConflictStoreState & ConflictStoreActions>((set, get) => ({
  conflicts: [],
  selectedConflictId: null,
  filterObject: null,
  filterType: null,

  addConflict(conflict: UIConflict): void {
    set({ conflicts: insertConflicts(get().conflicts, [conflict], true) });
  },

  addConflicts(conflicts: UIConflict[]): void {
    set({ conflicts: insertConflicts(get().conflicts, conflicts, false) });
  },

  selectConflict(id: string | null): void {
    set({ selectedConflictId: id });
  },

  setFilterObject(objectApiName: string | null): void {
    set({ filterObject: objectApiName });
  },

  setFilterType(type: string | null): void {
    set({ filterType: type });
  },

  resolveConflict(
    id: string,
    resolution: ConflictStrategy,
    fieldResolutions?: Record<string, FieldResolution>,
  ): void {
    set({
      conflicts: get().conflicts.map((c) =>
        c.id === id ? { ...c, resolved: true, resolution, fieldResolutions } : c,
      ),
    });
    sendResolveMessage(id, resolution, fieldResolutions);
  },

  resolveAllSource(): void {
    const unresolved = get().conflicts.filter((c) => !c.resolved);
    set({
      conflicts: get().conflicts.map((c) =>
        c.resolved ? c : { ...c, resolved: true, resolution: 'source_wins' as ConflictStrategy },
      ),
    });
    sendResolveManyMessage(
      unresolved.map((conflict) => conflict.id),
      'source_wins',
    );
  },

  resolveAllTarget(): void {
    const unresolved = get().conflicts.filter((c) => !c.resolved);
    set({
      conflicts: get().conflicts.map((c) =>
        c.resolved ? c : { ...c, resolved: true, resolution: 'target_wins' as ConflictStrategy },
      ),
    });
    sendResolveManyMessage(
      unresolved.map((conflict) => conflict.id),
      'target_wins',
    );
  },

  clearResolved(): void {
    set({ conflicts: get().conflicts.filter((c) => !c.resolved) });
  },

  reopenConflict(id: string): void {
    set({
      conflicts: get().conflicts.map((c) =>
        c.id === id
          ? { ...c, resolved: false, resolution: undefined, fieldResolutions: undefined }
          : c,
      ),
    });
  },

  settledUnwritten(id: string): void {
    set({
      conflicts: get().conflicts.map((c) =>
        c.id === id && c.resolved ? { ...c, nothingWritten: true } : c,
      ),
    });
  },
}));

/**
 * Compute the count of unresolved conflicts.
 * Use as a selector: `useConflictStore((s) => unresolvedCount(s.conflicts))`
 */
export function unresolvedCount(conflicts: UIConflict[]): number {
  return conflicts.filter((c) => !c.resolved).length;
}

/** How many records the conflicts left to decide bear on: one record can have several. */
export function unresolvedRecords(conflicts: UIConflict[]): number {
  const left = conflicts.filter((c) => !c.resolved);
  return new Set(left.map((c) => `${c.objectApiName}:${c.recordId}`)).size;
}

/**
 * Filter conflicts by object and type.
 * Use as a selector for filtered views.
 */
export function filteredConflicts(
  conflicts: UIConflict[],
  filterObject: string | null,
  filterType: string | null,
): UIConflict[] {
  let result = conflicts;
  if (filterObject) {
    result = result.filter((c) => c.objectApiName === filterObject);
  }
  if (filterType) {
    result = result.filter((c) => c.conflictType === filterType);
  }
  return result;
}
