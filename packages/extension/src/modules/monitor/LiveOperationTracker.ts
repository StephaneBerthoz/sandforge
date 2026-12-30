/**
 * Tracks live operations across all modules and provides real-time
 * progress snapshots for the webview dashboard.
 *
 * Each operation is identified by a unique operationId and carries
 * module, description, progress, throughput, and timing data.
 */

/** Snapshot of a single running operation. */
export interface LiveOperation {
  /** Unique operation identifier. */
  operationId: string;
  /** Module that owns this operation (e.g. 'seed', 'sync', 'dataops'). */
  module: string;
  /** Human-readable description (e.g. 'Syncing Account'). */
  description: string;
  /**
   * Current status of the operation. `partial` is a run that ended with part
   * of its work not done, as its results say: see {@link LiveOperationTracker.partial}.
   */
  status: 'running' | 'paused' | 'completed' | 'partial' | 'failed' | 'cancelled';
  /** Progress percentage (0-100). */
  percentage: number;
  /** Number of records processed so far. */
  processedRecords: number;
  /** Total expected records (0 if unknown). */
  totalRecords: number;
  /** Current step label. */
  currentStep: string;
  /** ISO timestamp when the operation started. */
  startedAt: string;
  /** Elapsed time in milliseconds. */
  elapsedMs: number;
  /** Records processed per second (throughput). */
  recordsPerSecond: number;
  /** Why it failed, or why it stopped before its end by itself. */
  error?: string;
  /**
   * Whether the run can be held before its next step and let go on from Live
   * Operations: a Sync, a Forge or an Autopilot run, through the pause and
   * the resume of its module. Absent for every other run, which can be
   * cancelled and not paused, and for a sync's simulation, which has no pause.
   */
  pausable?: boolean;
  /**
   * The run a Forge clone that stopped part way can be taken up from, by its
   * `forgeId` in the history: see {@link LiveOperationTracker.offerResume}.
   */
  resumeRun?: string;
  /** The records the run went through, counted once it ended: see {@link EndCount}. */
  atEnd?: EndCount;
}

/**
 * The records a run went through by its end, written or refused, as its
 * results count them. Its last progress was said before its last call: an
 * import its file stopped was listed at 0 of its 150 rows with 75 written.
 */
export interface EndCount {
  records: number;
  /** The records it had to go through; absent, or 0, when it does not know. */
  of?: number;
}

/** Callback invoked when the operation list changes. */
export type OperationChangeHandler = (operations: LiveOperation[]) => void;

/**
 * In-memory tracker for live operations.
 * Provides registration, progress updates, completion, and snapshot retrieval.
 */
export class LiveOperationTracker {
  private readonly operations: Map<string, LiveOperation> = new Map();
  private readonly changeHandlers: Set<OperationChangeHandler> = new Set();
  private readonly cleanupTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();

  /**
   * Register a new operation and mark it as running.
   * @param operationId - Unique ID for the operation.
   * @param module - Module name (e.g. 'sync', 'seed').
   * @param description - Short description of what the operation does.
   * @param totalRecords - Expected total records (0 if unknown).
   * @param options - Whether the run can be paused: see {@link LiveOperation.pausable}.
   */
  register(
    operationId: string,
    module: string,
    description: string,
    totalRecords: number = 0,
    options: { pausable?: boolean } = {},
  ): void {
    const op: LiveOperation = {
      operationId,
      module,
      description,
      status: 'running',
      percentage: 0,
      processedRecords: 0,
      totalRecords,
      currentStep: description,
      startedAt: new Date().toISOString(),
      elapsedMs: 0,
      recordsPerSecond: 0,
      ...(options.pausable ? { pausable: true } : {}),
    };
    this.operations.set(operationId, op);
    this.notifyChange();
  }

  /**
   * Update progress for an existing operation.
   * @param operationId - ID of the operation to update.
   * @param percentage - Current progress percentage.
   * @param processedRecords - Records processed so far.
   * @param totalRecords - Total expected records.
   * @param currentStep - Label of the current step.
   */
  updateProgress(
    operationId: string,
    percentage: number,
    processedRecords: number,
    totalRecords: number,
    currentStep: string,
  ): void {
    const op = this.operations.get(operationId);
    if (!op) return;

    const elapsedMs = Date.now() - new Date(op.startedAt).getTime();
    const elapsedSec = elapsedMs / 1000;
    const recordsPerSecond = elapsedSec > 0 ? Math.round(processedRecords / elapsedSec) : 0;

    op.percentage = Math.min(100, Math.max(0, percentage));
    op.processedRecords = processedRecords;
    op.totalRecords = totalRecords;
    op.currentStep = currentStep;
    op.elapsedMs = elapsedMs;
    op.recordsPerSecond = recordsPerSecond;
    this.notifyChange();
  }

  /**
   * Mark an operation as completed.
   * @param operationId - ID of the operation.
   * @param count - What it went through, for a run that counts its records.
   */
  complete(operationId: string, count?: EndCount): void {
    const op = this.operations.get(operationId);
    if (!op) return;

    op.status = 'completed';
    this.endAt(op, count);
    op.percentage = 100;
    this.notifyChange();

    // Auto-remove completed operations after 30 seconds
    this.scheduleRemoval(operationId, 30_000);
  }

  /**
   * Mark an operation as ended with part of its work not done: records the
   * org refused, a backup stopped at its cap. Every such run was marked
   * completed, and the Monitor listed it as a success. Its bar stays where the
   * run took it, and it stays listed as long as a failed run does, for the
   * same reason: something is left for the reader to do.
   * @param operationId - ID of the operation.
   * @param why - Why it stopped before its end, for a run that stopped by
   *   itself: its results are not the only place that says so.
   * @param count - What it went through, for a run that counts its records.
   */
  partial(operationId: string, why?: string, count?: EndCount): void {
    const op = this.operations.get(operationId);
    if (!op) return;

    op.status = 'partial';
    if (why !== undefined) op.error = why;
    this.endAt(op, count);
    this.notifyChange();

    this.scheduleRemoval(operationId, 60_000);
  }

  /**
   * Mark an operation as failed.
   * @param operationId - ID of the operation.
   * @param error - Error message.
   * @param count - What it went through, for a run that counts its records.
   */
  fail(operationId: string, error: string, count?: EndCount): void {
    const op = this.operations.get(operationId);
    if (!op) return;

    op.status = 'failed';
    op.error = error;
    this.endAt(op, count);
    this.notifyChange();

    // Auto-remove failed operations after 60 seconds
    this.scheduleRemoval(operationId, 60_000);
  }

  /**
   * Mark an operation as paused.
   * @param operationId - ID of the operation.
   */
  pause(operationId: string): void {
    const op = this.operations.get(operationId);
    // A run that ended stays as it ended: a Pause clicked as it finished
    // listed a completed run paused.
    if (op?.status !== 'running') return;

    op.status = 'paused';
    this.notifyChange();
  }

  /**
   * Resume a paused operation.
   * @param operationId - ID of the operation.
   */
  resume(operationId: string): void {
    const op = this.operations.get(operationId);
    if (op?.status !== 'paused') return;

    op.status = 'running';
    this.notifyChange();
  }

  /**
   * Cancel an operation.
   * @param operationId - ID of the operation.
   * @param count - What it went through before the cancel, for a run that
   *   counts its records.
   */
  cancel(operationId: string, count?: EndCount): void {
    const op = this.operations.get(operationId);
    if (!op) return;

    op.status = 'cancelled';
    this.endAt(op, count);
    this.notifyChange();

    this.scheduleRemoval(operationId, 30_000);
  }

  /**
   * Offer to take up, where it stopped, a run that ended part way, or owing
   * what a call could not set: its entry names the run (`forgeId`), which
   * Resume takes up while the entry is listed.
   * @param operationId - ID of the operation, cancelled, failed or partial.
   * @param forgeId - The run's id in the Forge history.
   */
  offerResume(operationId: string, forgeId: string): void {
    const op = this.operations.get(operationId);
    if (!op || !['cancelled', 'failed', 'partial'].includes(op.status)) return;
    op.resumeRun = forgeId;
    this.notifyChange();
  }

  /**
   * Get a snapshot of all currently tracked operations.
   * @returns Array of live operation snapshots.
   */
  getAll(): LiveOperation[] {
    return Array.from(this.operations.values());
  }

  /**
   * Get a snapshot of only running or paused operations.
   * @returns Array of active operation snapshots.
   */
  getActive(): LiveOperation[] {
    return this.getAll().filter((op) => op.status === 'running' || op.status === 'paused');
  }

  /**
   * Get a single operation by ID.
   * @param operationId - The operation to look up.
   * @returns The operation snapshot or undefined.
   */
  get(operationId: string): LiveOperation | undefined {
    return this.operations.get(operationId);
  }

  /**
   * Register a handler to be called whenever operations change.
   * @param handler - Callback function.
   */
  onChange(handler: OperationChangeHandler): void {
    this.changeHandlers.add(handler);
  }

  /**
   * Unregister a change handler.
   * @param handler - The handler to remove.
   */
  offChange(handler: OperationChangeHandler): void {
    this.changeHandlers.delete(handler);
  }

  /** Get the count of currently active operations. */
  get activeCount(): number {
    return this.getActive().length;
  }

  /**
   * Dispose all pending cleanup timers and clear tracked operations.
   * Call this when the tracker is no longer needed to avoid leaks.
   */
  dispose(): void {
    for (const timer of this.cleanupTimers.values()) {
      clearTimeout(timer);
    }
    this.cleanupTimers.clear();
    this.operations.clear();
    this.changeHandlers.clear();
  }

  /**
   * Leave an entry where its run ended: its time, and the records it went
   * through in place of its last progress, which counted objects or steps for
   * some runs. Its bar follows when the run knows how many it had, and stays
   * where it was otherwise.
   */
  private endAt(op: LiveOperation, count: EndCount | undefined): void {
    op.elapsedMs = Date.now() - new Date(op.startedAt).getTime();
    if (count === undefined) return;
    const { records } = count;
    // Records can come in while a run goes, past the count it began with.
    const of = count.of ? Math.max(count.of, records) : undefined;
    op.atEnd = of === undefined ? { records } : { records, of };
    op.processedRecords = records;
    op.totalRecords = of ?? 0;
    if (of) op.percentage = Math.min(100, Math.round((records / of) * 100));
    op.recordsPerSecond = op.elapsedMs > 0 ? Math.round(records / (op.elapsedMs / 1000)) : 0;
  }

  /**
   * Schedule removal of an operation after a delay.
   * Cancels any existing timer for the same operationId before scheduling.
   */
  private scheduleRemoval(operationId: string, delayMs: number): void {
    const existingTimer = this.cleanupTimers.get(operationId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }
    const timer = setTimeout(() => {
      this.operations.delete(operationId);
      this.cleanupTimers.delete(operationId);
      this.notifyChange();
    }, delayMs);
    this.cleanupTimers.set(operationId, timer);
  }

  private notifyChange(): void {
    const snapshot = this.getAll();
    for (const handler of this.changeHandlers) {
      handler(snapshot);
    }
  }
}
