/**
 * The sweep asked with the removal of a run, as the panel's removals of a
 * Forge run, a Sync run, a Seed run and a Frozen load make it: in the parts
 * the removal makes it in around the run's own records (`sweepParts`), judged
 * by Production Guard before its first delete, recorded once in the audit
 * trail beside the removal, and what it found made for the run kept for the
 * next one.
 *
 * Made in one go before the run's records, the sweep deleted an asset a case
 * of the run named before the case, and the org refused it ("associated with
 * the following cases"); and what it would take with the run's records in
 * cascade held them back all the same, the removal reading it as a record
 * that stays. In parts, the removal reads the run's records, the sweep takes
 * what goes before them, the removal deletes them — what the sweep takes
 * holding none of them back — and the sweep takes what waited for them.
 */

import type {
  AuditAction,
  AuditLogEntry,
  ForgeLastModified,
  ForgeSweepListing,
  ForgeSweepRefusalReason,
  ForgeSweepResult,
  ForgeUnendedRun,
  ForgeWrittenBetween,
  GuardDecision,
} from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { LimitSplitting } from '../../core/common/governorLimit.js';
import {
  consultProductionGuard,
  type ConsultedGuard,
} from '../../core/precheck/consultProductionGuard.js';
import type { SafetyTier } from '../../core/precheck/ProductionGuard.js';
import {
  compositeConnectionOf,
  compositeReader,
} from '../../modules/checkpoint/compositeQueries.js';
import { removalOrg, type SweptRecords } from '../../modules/forge/ForgeRunRemoval.js';
import {
  sweepCountsOf,
  sweepFoundCount,
  sweepFoundObjects,
  sweepParts,
  type SweepInput,
  type SweepOptions,
  type SweepOrg,
  type SweepParts,
  type SweepTies,
} from '../../modules/forge/ForgeRunSweep.js';
import { quoteSyncCopiesOf } from '../../modules/forge/quoteSyncCopies.js';
import {
  isOfTheOtherSide,
  runsNotedIn,
  type StorageWrittenOptions,
} from '../../modules/forge/storageWritten.js';
import {
  OTHER_RUN_LEEWAY_MS,
  spansMeet,
  withLastCall,
  type OtherRun,
  type Span,
  type UnansweredWrite,
} from '../../modules/forge/runsBesideCalls.js';
import { runNotRead } from '../../modules/forge/runsNotRead.js';
import { LATE_WITHIN_MS, madeKept, TIE_LEAD_MS } from '../../modules/forge/sweepTies.js';
import { WRITES_WITH_NO_RUN_FILE } from '../../modules/audit/auditTrail.js';
import { actionOfRun, callSpansOf, openWritesOf } from '../../modules/sync/openWrites.js';
import type { SyncRunKept, SyncRunRemovalState } from '../../modules/sync/SyncRunCreations.js';

/** A sweep that did not run, whose refusal or failure says why. */
const SWEEP_NOT_RUN: ForgeSweepResult = {
  status: 'cancelled',
  objects: [],
  unread: [],
  handWork: [],
};

/**
 * The org a sweep reads and deletes in: a removal's, its counts sent five to
 * a composite, which costs the org one request of its day as one query does.
 */
export function sweepOrgOf(
  conn: Parameters<typeof removalOrg>[0],
  context: string,
  signal?: AbortSignal,
): SweepOrg {
  return {
    ...removalOrg(conn, context),
    counts: sweepCountsOf(compositeReader(compositeConnectionOf(conn), signal)),
  };
}

/**
 * What a sweep is told, the lines the platform copied as the run wrote under a
 * quote it synced among what it never takes: those are the removal's, named
 * in its plan (`platformCopies`) and taken at their object's turn. Listed by
 * the sweep too, they were named twice, and deleted by whichever came first.
 * Read as the removal reads them; a run the target did not date, or that
 * synced no quote of its own, reads nothing.
 */
export async function withoutPlatformCopies(
  input: SweepInput,
  org: Parameters<typeof quoteSyncCopiesOf>[0],
): Promise<SweepInput> {
  const start = Date.parse(input.writtenBetween?.first ?? '');
  const end = Date.parse(input.writtenBetween?.last ?? '');
  if (!Number.isFinite(start) || !Number.isFinite(end)) return input;
  const { created } = input;
  const keys = new Set(created.flatMap(({ ids }) => ids.map((id) => id.slice(0, 15))));
  const copies = await quoteSyncCopiesOf(
    org,
    {
      has: (key) => keys.has(key),
      start,
      end,
      ...(input.runUserId ? { user: input.runUserId.slice(0, 15) } : {}),
    },
    created.filter((object) => object.objectApiName === 'Quote').flatMap(({ ids }) => ids),
    new Set(created.map((object) => object.objectApiName)),
  );
  const copied = new Set(
    copies.flatMap((object) => object.copies.map((copy) => copy.id.slice(0, 15))),
  );
  if (copied.size === 0) return input;
  const { remap } = input;
  return { ...input, remap: { has: (key) => remap.has(key) || copied.has(key) } };
}

/**
 * The sweep asked with a removal, in the parts the removal makes it in
 * around the run's records (`SweepParts`), and what it did once it is through.
 */
export interface RemovalSweep {
  /**
   * Find what to take, and ask, deleting nothing: made before a mute's lease
   * is taken, so that a person answering Production Guard holds no permission
   * set assigned. `first` makes it when nobody has.
   */
  ask(): Promise<void>;
  /**
   * The objects it deletes records of, once `ask` has read them: what the
   * removal adds to the objects it plans its mute from. Nothing for a sweep
   * refused, declined, or that could not read.
   */
  readonly takes: readonly string[];
  /**
   * Delete what goes before the run's records; whether it deleted anything.
   * Handed the removal's sizes and smaller calls, the sweep spends them with it.
   */
  first(splitting?: LimitSplitting): Promise<boolean>;
  /** Once the run's records are deleted, what waited for them; whether it deleted anything. */
  afterRemoval(splitting?: LimitSplitting): Promise<boolean>;
  /** What the sweep takes, which holds none of the run's records back: filled by `first`. */
  readonly automationMade: SweptRecords;
  /**
   * What it found, read before its first delete: the window and the objects
   * it looked at, which settle a call the run stopped during (`callAfterSweep`).
   * Undefined for a sweep that did not read.
   */
  readonly listing: ForgeSweepListing | undefined;
  /** Who had last modified what it found, for the run's mark: see `SweepParts.counted`. */
  readonly counted: SweepParts['counted'];
  /**
   * What the sweep did so far, recording and keeping nothing: what `settle`
   * says once it is through.
   */
  result(): ForgeSweepResult;
  /**
   * What the sweep did, recorded in the audit trail beside the removal, and
   * what it found made for the run kept for the next one: once, however
   * often it is asked.
   */
  settle(): Promise<ForgeSweepResult>;
}

/** How a removal's sweep is made, beside what it is told of the run. */
export interface RemovalSweepRequest {
  /**
   * What the sweep is told of the run, read as the removal begins, or why it
   * could not be: in English, and by its code where the page words it.
   */
  input: () => Promise<SweepInput | { refused: string; reason?: ForgeSweepRefusalReason }>;
  /** The org it reads and deletes in: see {@link sweepOrgOf}. */
  org: SweepOrg;
  /** What the removal asked of it: what changed, what came late, what is tied to nothing. */
  options: Omit<SweepOptions, 'approve'>;
  /** Production Guard, which judges its deletes as the delete they are, before the first. */
  guard: ConsultedGuard;
  /** What the guard judges: a delete, in the org at the tier the run's writes took it for. */
  guardOf: { orgId: string; orgTier: SafetyTier; operation: 'delete'; module: string };
  /**
   * Told once what the sweep did and what Production Guard decided of it:
   * the audit trail's entry beside the removal's, a decision undefined for a
   * sweep that asked nothing.
   */
  onGuardDecision: (result: ForgeSweepResult, decision: GuardDecision | undefined) => void;
  /**
   * Keep what it found made for the run, for the next sweep
   * (`SweepTies.madeEarlier`), and what it found made late
   * (`SweepTies.lateEarlier`), but what it said gone (`SweepParts.gone`),
   * found now or kept before: no next sweep looks for it. And who had last
   * modified what it found (`SweepTies.countedEarlier`).
   */
  keepMade?: (
    made: ReadonlySet<string>,
    late: ReadonlySet<string>,
    gone: ReadonlySet<string>,
    counted: readonly ForgeLastModified[] | undefined,
  ) => Promise<void>;
}

/**
 * The sweep of a removal, in its parts around the run's own records: what
 * the target's automation made for the run, as its user, that the run's id
 * map does not hold — only what is tied to the run's records, what came late
 * or is tied to nothing listed and kept unless the removal asks for it —
 * judged by Production Guard as a delete before the first one, then deleted,
 * children first, until the removal's Cancel. A part that throws ends the
 * sweep in failure, and the removal goes on; a sweep whose input could not
 * be read deletes nothing.
 */
export async function removalSweepOf(request: RemovalSweepRequest): Promise<RemovalSweep> {
  let guardDecision: GuardDecision | undefined;
  let parts: SweepParts | undefined;
  /** Why the sweep did not run, or what it failed on. */
  let stopped: ForgeSweepResult | undefined;
  try {
    const input = await request.input();
    if ('refused' in input) {
      const { refused: refusal, reason } = input;
      stopped = {
        ...SWEEP_NOT_RUN,
        status: 'refused',
        refusal,
        ...(reason ? { refusalReasons: [reason] } : {}),
      };
    } else {
      parts = sweepParts(request.org, input, {
        ...request.options,
        approve: async (listing) => {
          const { check, decision } = await consultProductionGuard(request.guard, {
            ...request.guardOf,
            objectName: sweepFoundObjects(listing).join(', '),
            recordCount: sweepFoundCount(listing),
          });
          guardDecision = decision;
          if (decision === 'refused') {
            return { code: 'guardBlocked', said: check.blockedReason ?? check.impactSummary };
          }
          return decision === 'declined' ? { code: 'declined' } : undefined;
        },
      });
    }
  } catch (err: unknown) {
    stopped = { ...SWEEP_NOT_RUN, status: 'failure', refusal: extractErrorMessage(err) };
  }
  const part = async (run: (sweep: SweepParts) => Promise<boolean>): Promise<boolean> => {
    if (!parts || stopped) return false;
    try {
      return await run(parts);
    } catch (err: unknown) {
      stopped = { ...parts.result(), status: 'failure', refusal: extractErrorMessage(err) };
      return false;
    }
  };
  let settled: Promise<ForgeSweepResult> | undefined;
  return {
    automationMade: parts?.automationMade ?? new Set<string>(),
    get listing() {
      return parts?.listing;
    },
    get counted() {
      return parts?.counted;
    },
    ask: async () => {
      await part(async (sweep) => {
        await sweep.ask();
        return false;
      });
    },
    get takes() {
      return stopped ? [] : (parts?.takes ?? []);
    },
    first: (splitting) => part((sweep) => sweep.first(splitting)),
    afterRemoval: (splitting) => part((sweep) => sweep.afterRemoval(splitting)),
    result: () => stopped ?? parts?.result() ?? SWEEP_NOT_RUN,
    settle: () => {
      settled ??= (async () => {
        const result = stopped ?? parts?.result() ?? SWEEP_NOT_RUN;
        request.onGuardDecision(result, guardDecision);
        // What it found made for the run, read before its first delete: once
        // a removal deleted the record one was tied to, the org may have
        // cleared the lookup that told it, and the next sweep listed it as
        // tied to nothing — or, made late, found it in no class. What it
        // said gone leaves what is kept.
        if (parts && (parts.made.size > 0 || parts.late.size > 0 || parts.gone.size > 0)) {
          await request
            .keepMade?.(parts.made, parts.late, parts.gone, parts.counted)
            .catch(() => undefined);
        }
        return result;
      })();
      return settled;
    },
  };
}

/** The audit trail's code for a sweep refused: Production Guard's, or the sweep's own. */
export function sweepRefusalCode(guard: GuardDecision | undefined): string {
  return guard ? 'GUARD_BLOCKED' : 'SWEEP_REFUSED';
}

/**
 * A run of this machine that wrote to a target, as the sweep of another run's
 * removal there is told of it: its records, and when it wrote, in epoch
 * milliseconds — on the org's clock where the run kept the target's dates,
 * on this machine's otherwise.
 */
export interface LocalRun {
  ids: readonly string[];
  /** Of those, the ones it only wrote over (`OtherRun.wroteOver`). */
  wroteOver?: readonly string[];
  from: number;
  to: number;
  /**
   * Set for a run that wrote records nothing here names any more, or never
   * did: a Forge run past the bound whose journal is gone, a module that
   * keeps no run file (`auditedRunsOf`). What it wrote cannot be left out of
   * the sweep, but it counts as a run of the window all the same.
   */
  idsUntold?: true;
  /** The objects it says it wrote records of, all of them (`OtherRun.objects`). */
  objects?: readonly string[];
  /** Set for a run that only changed records or deleted some: none of what a sweep finds is its. */
  createsNone?: true;
  /** Set for a run that wrote only outside the window itself (`SweepTies.otherRuns`). */
  outsideWindow?: true;
  /** Of a run that never said it ended, what a refusal names it by. */
  unended?: ForgeUnendedRun;
  /** What it does, by its action in the audit trail: what a list names it by. */
  action?: string;
  /** Set when its records are not named and nothing says its last call was answered (`OtherRun.lastCallUntold`). */
  lastCallUntold?: true;
  /** The calls and the Bulk API jobs of a run that names its records, whose records it names none of. */
  unanswered?: readonly UnansweredWrite[];
  /** The file, or the folder, of a run that cannot be read (`OtherRun.notRead`). */
  notRead?: string;
}

/**
 * The runs of the other modules of this machine on an org, as the sweep of a
 * module's run is told of them: put together where the handlers are
 * (`ExtensionHandlers`), each module keeping its runs its own way. Those of a
 * module alone left two runs of one user, a Sync run and a clone, to sweep
 * each other's records. When the run a sweep follows wrote is handed over for
 * what is costly to read outside of it; and `itself`, the journal of a clone,
 * where a part of it a terminal took up is no run beside it.
 */
export type OtherModuleRuns = (
  targetOrgId: string,
  written: ForgeWrittenBetween | undefined,
  itself?: string,
) => Promise<LocalRun[]>;

/**
 * Of the runs of this machine, those that wrote to the target while the run
 * a sweep follows did, or in the span after it the sweep reads for what came
 * late (`LATE_WITHIN_MS`): their records are never swept, and while there is
 * one, what is tied to nothing is not either — whose it is cannot be told
 * (`SweepTies.otherRuns`). A run that cannot be dated, or with no record, is
 * none of them; one that names no record and holds a call no answer came for
 * is one: a second import of the page the first was killed in, itself killed
 * in its call, was dropped here, and the thirty records it had made went as
 * the first one's.
 *
 * Those whose records are not all named say when they wrote, for the records
 * of a call to be told (`runsBesideCalls.ts`).
 *
 * @param calls - The run's own calls no answer came for: the org may have run
 *   one after the window, and a run that wrote then counts, as one outside it.
 */
export function otherRunsInSweep(
  written: ForgeWrittenBetween | undefined,
  runs: readonly LocalRun[],
  calls: readonly Span[] = [],
): OtherRun[] {
  return runs.flatMap((run): OtherRun[] => {
    const unanswered = run.unanswered ?? [];
    if (run.ids.length === 0 && run.idsUntold !== true && unanswered.length === 0) return [];
    const within = [run, ...unanswered].some((span) => inSweepWindow(written, span));
    const wrote = [withLastCall(run), ...unanswered];
    const inCall = (call: Span): boolean =>
      wrote.some((span) => (run.idsUntold || isDated(span)) && spansMeet(call, span));
    if (!within && !calls.some(inCall)) return [];
    return [
      {
        ids: [...run.ids],
        ...(run.wroteOver ? { wroteOver: run.wroteOver } : {}),
        ...(run.idsUntold ? { idsUntold: true as const } : {}),
        ...(run.createsNone ? { createsNone: true as const } : {}),
        ...(run.outsideWindow || !within ? { outsideWindow: true as const } : {}),
        ...(run.unended ? { unended: run.unended } : {}),
        ...(run.idsUntold || unanswered.length > 0 ? toldByTime(run) : {}),
      },
    ];
  });
}

/** Whether both ends of a span are known. One whose records are not named may be in a call without. */
function isDated(span: Span): boolean {
  return Number.isFinite(span.from) && Number.isFinite(span.to);
}

/** Of a run whose records are not all named, what it does and when it may have written them. */
function toldByTime({
  action,
  objects,
  from,
  to,
  lastCallUntold,
  unanswered = [],
  notRead,
}: LocalRun): Omit<OtherRun, 'ids'> {
  return {
    ...(action !== undefined ? { action } : {}),
    ...(objects ? { objects } : {}),
    from,
    to,
    ...(lastCallUntold ? { lastCallUntold } : {}),
    ...(unanswered.length > 0 ? { unanswered } : {}),
    ...(notRead !== undefined ? { notRead } : {}),
  };
}

/**
 * When a run wrote, carried to the end of its calls no answer came for
 * (`otherRunsInSweep`): what the runs of the other modules are read by.
 */
export function writtenWithCalls(
  written: ForgeWrittenBetween | undefined,
  calls: readonly Span[],
): ForgeWrittenBetween | undefined {
  const last = Math.max(Date.parse(written?.last ?? ''), ...calls.map(({ to }) => to));
  if (!written || !Number.isFinite(last)) return written;
  return { ...written, last: new Date(last).toISOString() };
}

/**
 * Whether a run of this machine wrote while the run a sweep follows did, or
 * in the span after it the sweep reads for what came late (`otherRunsInSweep`).
 */
export function inSweepWindow(
  written: ForgeWrittenBetween | undefined,
  run: Pick<LocalRun, 'from' | 'to'>,
): boolean {
  const first = Date.parse(written?.first ?? '');
  const last = Math.max(first, Date.parse(written?.last ?? ''));
  if (!Number.isFinite(first) || !Number.isFinite(last)) return false;
  return (
    Number.isFinite(run.from) &&
    Number.isFinite(run.to) &&
    run.from <= last + LATE_WITHIN_MS + OTHER_RUN_LEEWAY_MS &&
    Math.max(run.from, run.to) >= first - TIE_LEAD_MS - OTHER_RUN_LEEWAY_MS
  );
}

/** Of the writes the audit trail alone keeps of, the ones that create no record: a masking, and the erasure of a person. */
const CREATES_NO_RECORD: ReadonlySet<AuditAction> = new Set<AuditAction>([
  'anonymize_execute',
  'subject_erase',
]);

/**
 * The runs the audit trail names of an org that no run file does, as the sweep
 * of a run of another module is told of them, from when each began, where its
 * entry says so, to when it ended: what they wrote is not named, and they
 * count all the same. Nothing of a run that was stopped before it wrote.
 *
 * @param own - The actions of the module the sweep is for, which tells its own runs apart:
 *   `LOADS_OF_A_SAS`, for a load's or a replay's.
 * @param itself - The id of the run removed, as {@link NotedBeside.itself}: an
 *   Autopilot run keeps a file, and its own entry said that another run may
 *   have written the records of its own call.
 */
export function auditedRunsOf(
  entries: ReadonlyArray<
    Pick<AuditLogEntry, 'action' | 'outcome' | 'timestamp' | 'details' | 'operationId' | 'objects'>
  >,
  own: readonly AuditAction[] = [],
  itself?: string,
): LocalRun[] {
  return entries
    .filter(
      (entry) =>
        (itself === undefined || entry.operationId !== itself) &&
        WRITES_WITH_NO_RUN_FILE.has(entry.action) &&
        !own.includes(entry.action) &&
        entry.outcome !== 'stopped',
    )
    .map((entry) => {
      const at = Date.parse(entry.timestamp);
      const began = Date.parse(String(entry.details?.startedAt));
      // All it wrote to, of one that ended well; an entry that names none may keep none.
      const objects =
        entry.outcome === 'success'
          ? (entry.objects ?? []).map(({ objectApiName }) => objectApiName)
          : [];
      return {
        ids: [],
        idsUntold: true,
        ...(CREATES_NO_RECORD.has(entry.action) ? { createsNone: true as const } : {}),
        action: entry.action,
        ...(objects.length > 0 ? { objects } : {}),
        // One that did not end well may have been waiting for a call.
        ...(entry.outcome === 'success' ? {} : { lastCallUntold: true as const }),
        from: began <= at ? began : at,
        to: at,
      };
    });
}

/** What {@link notedRunsOn} is told of the run removed. */
export interface NotedBeside {
  /** The actions of the module the sweep is for, as {@link auditedRunsOf} is told them. */
  own?: readonly AuditAction[];
  /**
   * The id of the run removed, its journal's or its file's (`RunNoted.id`):
   * the other side may have run it, a clone of the extension taken back by a
   * terminal from its journal. Its kind and its span do not tell it from a run
   * beside it that wrote all along.
   */
  itself?: string;
}

/**
 * The runs of this machine on an org that neither the files nor the audit
 * trail of this side name, as each was noted where the extension and the
 * command lines both read it (`runsNotedIn`): of the writes the trail alone
 * keeps of, those still writing, up to now, or killed since, up to when they
 * were seen gone; and every run of
 * the other side, a clone, a Sync or a seed among them, whose files and trail
 * it alone reads. What they wrote is not named, and they count all the same.
 *
 * @param orgId - The org, by its Organization Id.
 */
export function notedRunsOn(
  orgId: string,
  { own = [], itself }: NotedBeside = {},
  options?: StorageWrittenOptions,
): LocalRun[] {
  const isIn = (actions: Iterable<string>, action: string) => new Set(actions).has(action);
  return runsNotedIn(orgId, options)
    .filter((run) => {
      if (run.id === itself || isIn(own, run.action)) return false;
      if (isOfTheOtherSide(run)) return true;
      return run.ended !== true && isIn(WRITES_WITH_NO_RUN_FILE, run.action);
    })
    .map(({ action, from, to, ended, objects, unended }) => ({
      ids: [],
      idsUntold: true,
      ...(isIn(CREATES_NO_RECORD, action) ? { createsNone: true as const } : {}),
      action,
      ...(objects ? { objects } : {}),
      // Its note says it ended, not how, but for one that ended well and says
      // what it wrote; one that did not end counts its last call already.
      ...(ended && !objects ? { lastCallUntold: true as const } : {}),
      from,
      to,
      ...(unended ? { unended } : {}),
    }));
}

/**
 * A Sync or a Seed run kept on this machine as the sweep of another run's
 * removal is told of it: the records it created and wrote over, when it
 * wrote, on this machine's clock — its first write to its last —, and its
 * calls and jobs no answer came for, whose records its file does not name.
 */
export function keptRunOf(run: SyncRunKept): LocalRun {
  const from = Date.parse(run.firstWrittenAt ?? run.startedAt);
  const to = Date.parse(run.lastWriteAt ?? run.lastWrittenAt ?? run.end?.at ?? run.startedAt);
  const unanswered = openWritesOf(run);
  const wroteOver = (run.overwritten ?? []).flatMap(({ ids }) => ids);
  return {
    ids: [...run.created.flatMap(({ ids }) => ids), ...wroteOver],
    ...(wroteOver.length > 0 ? { wroteOver } : {}),
    from,
    to: Number.isFinite(to) ? to : from,
    ...(run.linesUnread ? { idsUntold: true } : {}),
    ...(unanswered.length > 0 || run.linesUnread ? { action: actionOfRun(run) } : {}),
    ...(unanswered.length > 0 ? { unanswered } : {}),
  };
}

/** The runs among `runs` that wrote to an org, as a sweep is told of them, `except` left out. */
export function keptRunsOn(
  runs: readonly SyncRunKept[],
  targetOrgId: string,
  except?: string,
): LocalRun[] {
  return runs
    .filter((run) => run.targetOrgId === targetOrgId && run.runId !== except)
    .map(keptRunOf);
}

/**
 * What ties a record to a Sync or a Seed run beside its records (`SweepTies`):
 * the records of the other runs of this machine that wrote to its target in
 * its window — its module's, `kept`, `notRead` for those of it whose file
 * does not read, and the other modules' —, when its first
 * removal began, and what the sweeps of its earlier removals found made for
 * it, and made late. What its mute kept quiet and what still ran, its file
 * does not keep.
 */
export async function keptRunTies(
  run: SyncRunKept,
  written: ForgeWrittenBetween | undefined,
  kept: readonly SyncRunKept[],
  otherModules: OtherModuleRuns,
  notRead: readonly LocalRun[] = [],
): Promise<Omit<SweepTies, 'writtenOver'>> {
  const calls = callSpansOf(run);
  const reach = writtenWithCalls(written, calls);
  const elsewhere = await otherModules(run.targetOrgId, reach).catch(() => [runNotRead()]);
  const began = removalBeganOf(run.removal?.removalSpans);
  const made = run.removal?.madeEarlier;
  const late = run.removal?.lateEarlier;
  return {
    otherRuns: otherRunsInSweep(
      written,
      [...keptRunsOn(kept, run.targetOrgId, run.runId), ...notRead, ...elsewhere],
      calls,
    ),
    ...(began ? { removalBegan: began } : {}),
    ...(made && made.length > 0 ? { madeEarlier: made } : {}),
    ...(late && late.length > 0 ? { lateEarlier: late } : {}),
    ...(run.removal?.countedEarlier ? { countedEarlier: run.removal.countedEarlier } : {}),
  };
}

/**
 * A Sync or a Seed run's removal state with what its sweep found made for it
 * and made late kept beside what earlier sweeps found (`SweepTies.madeEarlier`,
 * `SweepTies.lateEarlier`), as a Frozen load keeps both: what came late and
 * was left, its tie gone with the run's record, was found in no class by the
 * next sweep, and `--sweep-late` took nothing of it. What the sweep said gone
 * is kept no more. Who had last modified what the first of them found is kept
 * as that one counted it: it alone read all there was (`countedEarlier`).
 */
export function withSweepFinds(
  state: SyncRunRemovalState,
  made: Iterable<string>,
  late: Iterable<string>,
  gone: Iterable<string> = [],
  counted?: readonly ForgeLastModified[],
): SyncRunRemovalState {
  const said = [...gone];
  const madeEarlier = madeKept(state.madeEarlier, made, said);
  const lateEarlier = madeKept(state.lateEarlier, late, said);
  const rest = { ...state };
  delete rest.madeEarlier;
  delete rest.lateEarlier;
  const countedEarlier = state.countedEarlier ?? counted;
  return {
    ...rest,
    ...(madeEarlier.length > 0 ? { madeEarlier } : {}),
    ...(lateEarlier.length > 0 ? { lateEarlier } : {}),
    ...(countedEarlier ? { countedEarlier: [...countedEarlier] } : {}),
  };
}

/**
 * When the earliest of a run's removals that wrote began, on the org's clock
 * (`SweepTies.removalBegan`): what was created since is a removal's doing.
 */
export function removalBeganOf(
  spans: ReadonlyArray<{ first: string }> | undefined,
): string | undefined {
  let earliest: { at: number; first: string } | undefined;
  for (const span of spans ?? []) {
    const at = Date.parse(span.first);
    if (Number.isFinite(at) && (!earliest || at < earliest.at))
      earliest = { at, first: span.first };
  }
  return earliest?.first;
}
