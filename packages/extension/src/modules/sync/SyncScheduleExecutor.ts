import type { SyncScheduleEntry, SyncConfig, SyncExecutionResult } from '@sandforge/shared';
import { syncCutShort } from '@sandforge/shared';
import {
  cronFieldsMissing,
  nextCronRun,
  SCHEDULE_HORIZON_MS,
} from '../../core/common/cronSchedule.js';
import type { SyncScheduleStore } from './SyncScheduleStore.js';
import { memoryTriggerClaims, type TriggerClaims } from '../automation/TriggerClaims.js';
import { runReadCutSaid } from './syncReadCap.js';
import { namesNotReadSaid } from '../dataops/namesInTexts.js';
import { fieldsSinceSaid } from './fieldsSince.js';
import { textsOwedSaid } from './textsOwed.js';
import { scheduleNotice, type ScheduleNotice } from './scheduleNotices.js';
import { SYNC_ALREADY_RUNNING } from './syncRunLock.js';

/** Dependencies required by SyncScheduleExecutor. */
export interface SyncScheduleExecutorDeps {
  /** Persistence store for schedule entries. */
  scheduleStore: SyncScheduleStore;
  /** Load a SyncConfig by ID. */
  configStore: { load(id: string): SyncConfig | undefined };
  /** Callback invoked to execute a sync config. */
  onExecute: (config: SyncConfig) => Promise<SyncExecutionResult>;
  /**
   * Notification center for schedule lifecycle events. A schedule runs with
   * nobody watching, so the level is the one the panels render rather than a
   * free string that only ever reached a log line.
   */
  notificationCenter: {
    notify(
      level: ScheduleNotice['level'],
      title: string,
      message: string,
      words: ScheduleNotice['words'],
    ): void;
  };
  /** Logger function. */
  log: (msg: string) => void;
  /** Overridable clock for testing. Defaults to Date.now. */
  now?: () => number;
  /**
   * What the VS Code windows share about the starts they make — the claims
   * the pipeline triggers take. Every window runs its own tick loop over the
   * same schedules, and a sync writes: a start is made by the one window that
   * claims it. Without it the claims are this window's alone.
   */
  claims?: Pick<TriggerClaims, 'claim' | 'prune'>;
}

/** Tick interval in milliseconds (60 seconds). */
const TICK_INTERVAL_MS = 60_000;

/** How long a claim is kept: far longer than two windows could both see one start. */
const CLAIM_LIFETIME_MS = 2 * 24 * 60 * 60_000;

/** How often old claims are pruned. */
const PRUNE_INTERVAL_MS = 60 * 60_000;

/** What a run gave as its reason, or nothing. */
const saidOf = (text: string | undefined): string[] => (text === undefined ? [] : [text]);

/**
 * Cron-based sync schedule executor with persistence, sleep-wake resilience,
 * and notification integration.
 *
 * Replaces the legacy SyncScheduler class. Uses cron-parser for
 * timezone-aware next-run computation and a 60s tick loop to detect
 * due schedules.
 */
export class SyncScheduleExecutor {
  private readonly deps: SyncScheduleExecutorDeps;
  private readonly schedules: Map<string, SyncScheduleEntry> = new Map();
  private checkInterval: ReturnType<typeof setInterval> | undefined;
  private lastTickTime: number = 0;
  private readonly claims: Pick<TriggerClaims, 'claim' | 'prune'>;
  private lastPrune = 0;
  /** Schedules whose run this window started and has not seen finish. */
  private readonly running = new Set<string>();
  /**
   * The stored next run of each schedule whose start another window claimed:
   * this window moved on to the next one without saving it, and keeps it
   * until that window saves its own.
   */
  private readonly passed = new Map<string, string>();

  /** @param deps - Injected dependencies for testability. */
  constructor(deps: SyncScheduleExecutorDeps) {
    this.deps = deps;
    this.claims = deps.claims ?? memoryTriggerClaims();
  }

  /**
   * Start the executor: load all schedules from store and begin the tick loop.
   * Idempotent -- calling start() when already running is a no-op.
   */
  start(): void {
    if (this.checkInterval) return;

    const all = this.deps.scheduleStore.loadAll();
    const loadedAt = this.now();
    for (const entry of all) {
      this.schedules.set(entry.id, this.withPlausibleNextRun(entry, loadedAt));
    }

    this.lastTickTime = this.now();
    this.checkInterval = setInterval(() => {
      void this.tick();
    }, TICK_INTERVAL_MS);

    this.deps.log('[SyncScheduleExecutor] started');
  }

  /**
   * A schedule as it was loaded, with its next run computed again when none
   * computed now could be that far — more than a year ahead — or when it
   * cannot be read as a date at all.
   *
   * Before 1.36.0 the search for the next run was unbounded, and an
   * expression naming a day its months do not have (`0 0 31 2,4 *`) was
   * given a date in 2054 it does not even match. Saved with the schedule,
   * that date stayed its next run. Computed again, the answer is within a
   * year or no run at all, and saved, so it is corrected once. A next run in
   * the past is kept: it is a start missed while no window was open, and the
   * first tick makes it.
   *
   * One that cannot be read was kept as stored until the first tick, up to
   * a minute later, and the schedule list is read from here: formatting it
   * threw ("Invalid time value") and the Sync tab's schedules did not render,
   * and the Scheduler listed the schedule as having no next run.
   *
   * One stored with an expression short of a field was computed from what the
   * parser made of it, a time nobody asked for (see `cronFieldsMissing`).
   *
   * @param entry - The schedule as stored.
   * @param now - When the schedules were loaded.
   */
  private withPlausibleNextRun(entry: SyncScheduleEntry, now: number): SyncScheduleEntry {
    if (!entry.nextRunAt) return entry;
    const stored = new Date(entry.nextRunAt).getTime();
    const unreadable = Number.isNaN(stored);
    const incomplete = cronFieldsMissing(entry.cron) !== undefined;
    if (!unreadable && !incomplete && stored <= now + SCHEDULE_HORIZON_MS) return entry;
    const corrected: SyncScheduleEntry = {
      ...entry,
      nextRunAt: this.computeNextRunAt(entry.cron, entry.timezone),
    };
    this.deps.scheduleStore.save(corrected);
    this.deps.log(
      `[SyncScheduleExecutor] ${entry.id}: next run ${unreadable ? `"${entry.nextRunAt}" cannot be read,` : entry.nextRunAt} replaced by ${corrected.nextRunAt || 'none'}`,
    );
    return corrected;
  }

  /**
   * The schedules as the store holds them now: one deleted, switched off or
   * edited in another window counts from this window's next tick. Read once
   * at the start, a schedule deleted or switched off in one window ran on in
   * the others, which saved it back after the run.
   */
  private reload(now: number): void {
    const stored = this.deps.scheduleStore.loadAll();
    const ids = new Set(stored.map((entry) => entry.id));
    for (const id of this.schedules.keys()) {
      if (!ids.has(id)) this.schedules.delete(id);
    }
    for (const entry of stored) {
      const mine = this.schedules.get(entry.id);
      if (mine && entry.nextRunAt !== undefined && this.passed.get(entry.id) === entry.nextRunAt) {
        this.schedules.set(entry.id, { ...entry, nextRunAt: mine.nextRunAt });
        continue;
      }
      this.passed.delete(entry.id);
      this.schedules.set(entry.id, this.withPlausibleNextRun(entry, now));
    }
  }

  /**
   * Save what a start came to into the schedule as it is stored now, its next
   * run computed from the expression stored: an edit made in the meantime is
   * kept, and a schedule deleted meanwhile is not saved back.
   */
  private settle(
    id: string,
    outcome: Pick<SyncScheduleEntry, 'lastRunAt' | 'lastResult' | 'updatedAt'>,
  ): void {
    const current = this.deps.scheduleStore.loadAll().find((entry) => entry.id === id);
    if (!current) {
      this.schedules.delete(id);
      this.deps.log(`[SyncScheduleExecutor] ${id} was deleted while it ran: nothing saved`);
      return;
    }
    const settled: SyncScheduleEntry = {
      ...current,
      ...outcome,
      nextRunAt: this.computeNextRunAt(current.cron, current.timezone),
    };
    this.schedules.set(id, settled);
    this.deps.scheduleStore.save(settled);
  }

  /** Stop the tick loop. */
  stop(): void {
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = undefined;
      this.deps.log('[SyncScheduleExecutor] stopped');
    }
  }

  /**
   * Core scheduling loop. Checks all enabled schedules for overdue execution.
   *
   * Sleep-wake detection: if elapsed time since last tick exceeds 2x the
   * tick interval, each overdue schedule executes exactly once (not once per
   * missed interval), then recomputes nextRunAt to the next future occurrence.
   */
  async tick(): Promise<void> {
    const currentTime = this.now();
    const elapsed = currentTime - this.lastTickTime;

    if (elapsed > 2 * TICK_INTERVAL_MS) {
      this.deps.log(
        `[SyncScheduleExecutor] sleep-wake detected (elapsed ${Math.round(elapsed / 1000)}s)`,
      );
    }

    this.lastTickTime = currentTime;
    this.reload(currentTime);
    if (currentTime - this.lastPrune >= PRUNE_INTERVAL_MS) {
      this.lastPrune = currentTime;
      this.claims.prune(CLAIM_LIFETIME_MS);
    }

    for (const schedule of this.schedules.values()) {
      if (!schedule.enabled) continue;
      if (!schedule.nextRunAt) continue;

      const nextRun = new Date(schedule.nextRunAt).getTime();
      if (Number.isNaN(nextRun)) {
        // A stored next run that reads as no date is neither before nor after
        // any time, so the test below let it through as due and a sync ran on
        // it. It is computed again from the expression instead, and saved, so
        // it is corrected once; nothing runs on it.
        const unreadable = schedule.nextRunAt;
        schedule.nextRunAt = this.computeNextRunAt(schedule.cron, schedule.timezone);
        this.deps.scheduleStore.save(schedule);
        this.deps.log(
          `[SyncScheduleExecutor] ${schedule.id}: next run "${unreadable}" cannot be read, replaced by ${schedule.nextRunAt || 'none'}`,
        );
        continue;
      }
      if (nextRun > currentTime) continue;
      // Its start is being made here: the ticks that come round while the run
      // lasts see the same start due, and it is not made twice.
      if (this.running.has(schedule.id)) continue;

      // Every window sees the start fall due; the one that claims it makes it.
      // The others move on to the next start and leave the stored schedule to
      // the window that ran it: saving their copy would write over its result.
      if (!this.claims.claim(`sync-schedule:${schedule.id}:${nextRun}`)) {
        this.deps.log(
          `[SyncScheduleExecutor] ${schedule.id} due at ${schedule.nextRunAt} is run by another window`,
        );
        this.passed.set(schedule.id, schedule.nextRunAt);
        schedule.nextRunAt = this.computeNextRunAt(schedule.cron, schedule.timezone);
        continue;
      }

      const config = this.deps.configStore.load(schedule.configId);
      if (!config) {
        // Treated as a run that failed rather than a tick to skip: leaving
        // nextRunAt in the past made the same schedule due again 60 s later,
        // forever, while it still read as active with no last result and only
        // the log said anything.
        this.deps.log(
          `[SyncScheduleExecutor] config not found for schedule ${schedule.id} (configId=${schedule.configId})`,
        );
        this.settle(schedule.id, {
          lastRunAt: new Date(currentTime).toISOString(),
          lastResult: 'failure',
          updatedAt: new Date(currentTime).toISOString(),
        });

        if (schedule.notifyOnFailure) {
          this.tell('SYNC_SCHEDULE_CONFIG_GONE', schedule.name, [], {
            instead:
              `sync configuration "${schedule.configId}" no longer exists. ` +
              `Save the configuration again, or delete the schedule.`,
          });
        }
        continue;
      }

      if (schedule.notifyOnComplete) {
        this.tell('SYNC_SCHEDULE_STARTED', schedule.name);
      }

      this.running.add(schedule.id);
      try {
        const result = await this.deps.onExecute(config);
        // One refused for another run of its configuration still going made
        // no run, and none failed: that one copies what it would have.
        const skipped = result.refusedCode === SYNC_ALREADY_RUNNING;
        this.settle(schedule.id, {
          lastRunAt: new Date(currentTime).toISOString(),
          // Stored as its status, a cancelled run read as partial on the
          // schedule's badge, as though some of its records had been refused.
          lastResult: skipped ? 'skipped' : result.cancelled ? 'cancelled' : result.status,
          updatedAt: new Date(currentTime).toISOString(),
        });

        // The engine answers a run that failed (connection, Bulk API) with a
        // failure-status result instead of rejecting, so it is reported here
        // as a failure, never as completed. A run cancelled from Live
        // Operations answers with the objects it reached and, unless they all
        // failed, a partial status: said to have completed with errors, it
        // read as a run that had had records refused.
        if (skipped) {
          if (schedule.notifyOnComplete || schedule.notifyOnFailure) {
            this.tell('SYNC_SCHEDULE_SKIPPED', schedule.name, saidOf(result.error), {
              instead: 'another run of its configuration was under way.',
            });
          }
        } else if (result.cancelled) {
          if (schedule.notifyOnComplete) {
            this.tell('SYNC_SCHEDULE_CANCELLED', schedule.name, saidOf(result.error), {
              instead: 'the run was cancelled.',
              after: 'Its entry in the sync history has what it wrote.',
            });
          }
        } else if (syncCutShort(result)) {
          // Nobody cancelled it: what stopped it, where a record refused
          // before that was given as the reason, or none at all. One its own
          // file stopped is no failure: whoever asks of its end is told too.
          const ofItsEnd = result.status !== 'failure' && schedule.notifyOnComplete;
          if (schedule.notifyOnFailure || ofItsEnd) {
            this.tell('SYNC_SCHEDULE_STOPPED', schedule.name, saidOf(result.error), {
              instead: 'the run stopped before its end.',
              after: 'Its entry in the sync history has what it wrote.',
            });
          }
        } else if (result.status === 'failure') {
          if (schedule.notifyOnFailure) {
            const firstError = result.error ?? result.objectResults.flatMap((o) => o.errors)[0];
            this.tell('SYNC_SCHEDULE_FAILED', schedule.name, saidOf(firstError), {
              instead: 'the run failed; its entry in the sync history has the details.',
            });
          }
        } else if (result.status === 'partial' && schedule.notifyOnComplete) {
          // Some records were refused, the bound cut a read, or names its texts
          // are read for were not read: announcing that as a success hid them.
          // Of the three, the first alone failed a record.
          const firstError = result.objectResults.flatMap((o) => o.errors)[0];
          const cut = runReadCutSaid(result);
          const names = namesNotReadSaid(result);
          const why = [firstError, cut, names, textsOwedSaid(result.objectResults)].filter(
            (part) => part !== undefined,
          );
          const said = [...why, ...fieldsSinceSaid(result.objectResults)];
          this.tell(
            firstError !== undefined || why.length === 0
              ? 'SYNC_SCHEDULE_WITH_ERRORS'
              : cut !== undefined
                ? 'SYNC_SCHEDULE_PART_COPIED'
                : 'SYNC_SCHEDULE_NAMES_UNREAD',
            schedule.name,
            said,
            { instead: 'some records failed; its entry in the sync history has the details.' },
          );
        } else if (schedule.notifyOnComplete) {
          // A run that read past texts an earlier one left out, or past values
          // of a field that came since, wrote all it was to, and the target
          // still lacks them.
          const owed = textsOwedSaid(result.objectResults);
          const fields = fieldsSinceSaid(result.objectResults);
          this.tell(
            owed !== undefined
              ? 'SYNC_SCHEDULE_TEXTS_OWED'
              : fields.length > 0
                ? 'SYNC_SCHEDULE_FIELDS_SINCE'
                : 'SYNC_SCHEDULE_COMPLETED',
            schedule.name,
            [...saidOf(owed), ...fields],
          );
        }
      } catch (err: unknown) {
        this.settle(schedule.id, {
          lastRunAt: new Date(currentTime).toISOString(),
          lastResult: 'failure',
          updatedAt: new Date(currentTime).toISOString(),
        });

        if (schedule.notifyOnFailure) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          this.tell('SYNC_SCHEDULE_FAILED', schedule.name, [errorMsg]);
        }
      } finally {
        this.running.delete(schedule.id);
      }
    }
  }

  /** Tell whoever has a panel open what a schedule did, or why it did not. */
  private tell(...notice: Parameters<typeof scheduleNotice>): void {
    const { level, title, message, words } = scheduleNotice(...notice);
    this.deps.notificationCenter.notify(level, title, message, words);
  }

  /**
   * Create or update a schedule entry.
   * Computes nextRunAt via cron-parser and persists to store.
   *
   * @param input - Schedule data without computed runtime fields.
   * @returns The full schedule entry with computed nextRunAt.
   */
  upsert(
    input: Omit<SyncScheduleEntry, 'nextRunAt' | 'lastRunAt' | 'lastResult'>,
  ): SyncScheduleEntry {
    const existing = this.schedules.get(input.id);
    const entry: SyncScheduleEntry = {
      ...input,
      nextRunAt: this.computeNextRunAt(input.cron, input.timezone),
      lastRunAt: existing?.lastRunAt,
      lastResult: existing?.lastResult,
    };

    this.schedules.set(entry.id, entry);
    this.deps.scheduleStore.save(entry);
    this.deps.log(`[SyncScheduleExecutor] upserted schedule ${entry.id}`);
    return entry;
  }

  /**
   * Delete a schedule by ID.
   *
   * @param scheduleId - The schedule to remove.
   * @returns True if the schedule existed and was removed.
   */
  delete(scheduleId: string): boolean {
    const existed = this.schedules.delete(scheduleId);
    if (existed) {
      this.deps.scheduleStore.delete(scheduleId);
      this.deps.log(`[SyncScheduleExecutor] deleted schedule ${scheduleId}`);
    }
    return existed;
  }

  /**
   * Enable or disable a schedule.
   * When re-enabling, recomputes nextRunAt from cron-parser.
   *
   * @param scheduleId - The schedule to toggle.
   * @param enabled - New enabled state.
   * @returns The updated schedule, or undefined if not found.
   */
  toggle(scheduleId: string, enabled: boolean): SyncScheduleEntry | undefined {
    const schedule = this.schedules.get(scheduleId);
    if (!schedule) return undefined;

    schedule.enabled = enabled;
    if (enabled) {
      schedule.nextRunAt = this.computeNextRunAt(schedule.cron, schedule.timezone);
    }
    schedule.updatedAt = new Date(this.now()).toISOString();
    this.deps.scheduleStore.save(schedule);
    this.deps.log(
      `[SyncScheduleExecutor] toggled ${scheduleId} -> ${enabled ? 'enabled' : 'disabled'}`,
    );
    return schedule;
  }

  /** Get all schedule entries. */
  getSchedules(): SyncScheduleEntry[] {
    return Array.from(this.schedules.values());
  }

  /** Get a single schedule by ID. */
  getSchedule(id: string): SyncScheduleEntry | undefined {
    return this.schedules.get(id);
  }

  /**
   * Compute the next run time for a cron expression in a given timezone.
   *
   * A schedule saved before such expressions were refused can still name a
   * day its months do not have: it gets no next run, never one decades away
   * (see `nextCronRun`).
   *
   * @param cron - Standard 5-field cron expression.
   * @param timezone - IANA timezone string.
   * @returns ISO date string of the next occurrence, or empty string when the
   *   expression does not parse or falls due on no date in the coming year.
   */
  private computeNextRunAt(cron: string, timezone: string): string {
    const next = nextCronRun(cron, timezone, this.now());
    if (typeof next === 'number') return new Date(next).toISOString();
    this.deps.log(`[SyncScheduleExecutor] no next run for cron "${cron}": ${next.reason}`);
    return '';
  }

  /** Get current timestamp using the injectable clock. */
  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }
}
