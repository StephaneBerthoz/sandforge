/**
 * The statuses of the orders and contracts a run writes as drafts.
 *
 * The platform takes no order born past Draft, and no product on one that is:
 * they are written as drafts, and each is owed the status it has in the
 * source until every record under it is written.
 */
import {
  draftStartOf,
  STATUS_NEEDS_CHILDREN,
  type StatusCategories,
} from '../../../core/common/platformRecords.js';
import type { OrgToFill } from '../../../core/common/fillWhereLeft.js';
import type { LimitSplitting } from '../../../core/common/governorLimit.js';
import type {
  ExecutionErrorSample,
  ExecutionObjectError,
  ForgeExecutorDeps,
  ForgeProgressEvent,
} from '../ForgeExecutor.js';
import type { ForgeRunStore, HeldAs } from '../ForgeRunStore.js';
import { WRITE_API_MAX_BATCH } from './BatchWriter.js';
import type { WrittenBefore } from './ForgeStageConfig.js';
import { heldInTheTarget } from './RetriedRows.js';
import { StatusCalls, type StatusCallsInput, type StatusNotWritten } from './StatusCalls.js';

/** A status a record written as a draft is owed: the one it has in the source. */
export interface StatusOwed {
  objectApiName: string;
  /** The record's id in the target. */
  id: string;
  status: string;
}

/**
 * The records of an object left drafts, as the run reports them; `perhaps` of
 * them may have their status, the target having said neither.
 */
export function leftDraft(
  objectApiName: string,
  failedCount: number,
  attemptedCount: number,
  samples: ExecutionErrorSample[],
  perhaps = 0,
): ExecutionObjectError {
  // Marked: these records are in the target, and counted among the created.
  // Without the mark, a run that left every order a draft ended a success.
  return {
    objectApiName,
    stage: 'insert',
    failedCount,
    attemptedCount,
    samples,
    leftDraft: true,
    ...(perhaps > 0 ? { perhapsDraft: perhaps } : {}),
  };
}

/** How a sample names a record left a draft, with the status it is owed. */
const named = ({ objectApiName, id, status }: StatusOwed): string =>
  `${objectApiName} ${id} Status=${status}`;

/**
 * The report of an object's records a run that stopped before its end leaves
 * drafts, never having given their status back.
 *
 * @param count - How many they are.
 * @param some - Some of them, to name.
 * @param perhaps - Those of `some` that may be drafts, a call that wrote
 *   their status never having had its answer.
 * @param perhapsCount - How many such records there are in all.
 */
export function draftsLeftByAStop(
  objectApiName: string,
  count: number,
  some: readonly Omit<StatusOwed, 'objectApiName'>[],
  perhaps: ReadonlySet<string> = new Set(),
  perhapsCount = 0,
): ExecutionObjectError {
  const child = STATUS_NEEDS_CHILDREN[objectApiName];
  const once = child ? `, once its ${child.object} records are in` : '';
  return leftDraft(
    objectApiName,
    count,
    count,
    some.slice(0, 3).map(({ id, status }) => ({
      recordSummary: named({ objectApiName, id, status }),
      messages: [
        (perhaps.has(id)
          ? 'A call that wrote its Status never had its answer, and the run stopped before ' +
            'giving it this one back: it may be a draft.'
          : 'The run stopped before giving it this status back: it stays a draft.') +
          ' The run that takes this one up, or a retry, gives it back; so does setting its ' +
          `Status to ${status} in the target${once}.`,
      ],
    })),
    perhapsCount,
  );
}

/**
 * The reports of every record a run that stops here leaves a draft, by
 * object: those it wrote as drafts, and those a retry set back to one. Not
 * those its target went before they could be, in this part or one before it:
 * they have the status they had, and it stays owed for the run that takes
 * this one up, which sets them back.
 */
export function draftsLeftAtAStop(
  run: Pick<StatusRun, 'store' | 'deferredStatuses' | 'statusesLookedAt'>,
): ExecutionObjectError[] {
  const { store, statusesLookedAt } = run;
  const left = new Map<
    string,
    { count: number; samples: Omit<StatusOwed, 'objectApiName'>[]; perhaps?: number }
  >();
  const perhaps = new Set<string>();
  if (store?.owesDraftsAlone) {
    for (const [objectApiName, owed] of store.statusesOwed()) left.set(objectApiName, owed);
  } else {
    const owed = store?.statusLines() ?? run.deferredStatuses.splice(0);
    for (const { objectApiName, id, status } of owed) {
      const as = statusesLookedAt.heldAs(store, id);
      if (as === 'past' || store?.statusGiven(id)) continue;
      const of = left.get(objectApiName) ?? { count: 0, samples: [] };
      left.set(objectApiName, of);
      of.count++;
      if (as === 'unknown') of.perhaps = (of.perhaps ?? 0) + 1;
      if (of.samples.length === 3) continue;
      of.samples.push({ id, status });
      if (as === 'unknown') perhaps.add(id);
    }
  }
  return [...left].map(([objectApiName, { count, samples, perhaps: inAll }]) =>
    draftsLeftByAStop(objectApiName, count, samples, perhaps, inAll),
  );
}

/**
 * The records a run leaves drafts for the run that takes it up: rows their
 * status needs under them were never sent, a call having thrown (`cutShort`).
 *
 * Given its status back, an order takes no product more: the run that took
 * this one up was refused every product left, and ended with nothing left to
 * take up. Left owed in the journal, the status goes back once they are in.
 */
export class DraftsWaitingForRows {
  private readonly kept = new Map<string, { count: number; samples: ExecutionErrorSample[] }>();

  /** @param cutShort - The objects rows of which were never sent. */
  constructor(private readonly cutShort: ReadonlySet<string>) {}

  /** Whether `owed` waits for its rows: it is then left a draft, and counted. */
  keep(owed: StatusOwed): boolean {
    const child = STATUS_NEEDS_CHILDREN[owed.objectApiName];
    if (!child || !this.cutShort.has(child.object)) return false;
    const of = this.kept.get(owed.objectApiName) ?? { count: 0, samples: [] };
    this.kept.set(owed.objectApiName, of);
    of.count++;
    if (of.samples.length < 3) {
      of.samples.push({
        recordSummary: named(owed),
        messages: [
          `Left a draft: ${child.object} records were never sent, and it takes none once it has ` +
            'this status. The run that takes this one up, or a retry, writes them and gives it back.',
        ],
      });
    }
    return true;
  }

  /** The report of each object's records left so. */
  reports(): ExecutionObjectError[] {
    return [...this.kept].map(([objectApiName, { count, samples }]) =>
      leftDraft(objectApiName, count, count, samples),
    );
  }
}

/**
 * Of records the run a retry retries wrote as drafts, those the target still
 * holds as drafts: the ones owed their status. One past Draft has it back
 * already, or someone moved it on, and is left as it is. Those the target
 * would not tell of are reported, and given nothing.
 */
export async function stillDrafts(
  org: { queryRecords: ForgeExecutorDeps['queryRecords']; targetOrgId: string },
  objectApiName: string,
  owed: readonly StatusOwed[],
  known: StatusCategories,
): Promise<{ drafts: StatusOwed[]; unread?: ExecutionObjectError }> {
  if (owed.length === 0) return { drafts: [] };
  const { held, unread, why } = await heldInTheTarget(
    org,
    objectApiName,
    owed.map(({ id }) => id),
    ['Status'],
  );
  const drafts = owed.filter(
    ({ id }) => known.categoryOf.get(String(held.get(id.slice(0, 15))?.['Status'])) === 'Draft',
  );
  if (unread.size === 0) return { drafts };
  const notSaid = owed.filter(({ id }) => unread.has(id.slice(0, 15)));
  return {
    drafts,
    unread: leftDraft(
      objectApiName,
      notSaid.length,
      owed.length,
      notSaid.slice(0, 3).map((entry) => ({
        recordSummary: named(entry),
        messages: [
          `Written as a draft by the run retried, and the target did not say whether it still is (${why ?? 'no reason given'}): ` +
            'it was not given this status back. Retry once it answers.',
        ],
      })),
      notSaid.length,
    ),
  };
}

/** What a dry run says of the drafts a retry would give their status back. */
export function statusesToGiveBackNote(objectApiName: string, count: number): ExecutionObjectError {
  return {
    objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: [
      {
        recordSummary: `${objectApiName} (${count} left as ${count === 1 ? 'a draft' : 'drafts'})`,
        messages: [
          'Written by the run retried, which never gave them back the status they have in the source: a retry does.',
        ],
      },
    ],
  };
}

/** Why a record was not set back to a draft, a line each. */
function whyNotADraft({ errors, leftAsSet, unread }: StatusNotWritten): readonly string[] {
  if (leftAsSet) return ['Given another status since the run read it: left as it is.'];
  if (unread === undefined) return errors;
  return [`The target did not say whether it still has this status (${unread}): left as it is.`];
}

/** What {@link draftsAgain} did, and what it has to say. */
export interface DraftsAgain {
  /** How many records it set back to a draft. */
  count: number;
  /** Those it left as they are, or, of a dry run, those a run would set back. */
  report?: ExecutionObjectError;
}

/**
 * Set back to a draft the records of the target `ids` that are past Draft, so
 * that rows can be written under them: an activated order takes no product.
 *
 * A retry has to: the run it retries activated each order once some of its
 * products were in, and those it was refused could never follow. Each record
 * is owed the status it has now — someone may have moved it on since — and
 * owed it before its call, as an update the target applied without answering
 * is given its status back all the same. One the target will not take back to
 * a draft keeps its status, and is said with the reason. So does, unsaid,
 * each one not set back when the target went or the run was cancelled, which
 * stays owed: the run stops, and the one that takes it up asks again.
 *
 * Between that read and its call, someone may give a record another status:
 * it keeps it, and is said as one the target refused is.
 *
 * @param input.calls - What the drafts are asked through; nothing for a dry run.
 * @param input.toFill - The target, looked at again right before each call.
 * @param input.childApiName - The object of the rows to write under them.
 * @param input.owe - Told of each record before it is asked to be a draft.
 * @param input.release - Told of each one the target refused.
 * @param input.noteHeldAs - Told how the target holds each one asked, as the run learns it.
 */
export async function draftsAgain(input: {
  org: { queryRecords: ForgeExecutorDeps['queryRecords']; targetOrgId: string };
  calls: StatusCallsInput;
  toFill?: OrgToFill;
  objectApiName: string;
  childApiName: string;
  ids: readonly string[];
  known: StatusCategories;
  dryRun: boolean;
  owe: (owed: StatusOwed) => void;
  release: (owed: StatusOwed) => void;
  noteHeldAs: (owed: StatusOwed, as: HeldAs) => void;
}): Promise<DraftsAgain> {
  const { org, objectApiName, childApiName, known, noteHeldAs } = input;
  const { draft } = known;
  if (!draft || input.ids.length === 0) return { count: 0 };
  const { held, unread, why } = await heldInTheTarget(org, objectApiName, input.ids, ['Status']);
  const past: StatusOwed[] = [];
  for (const row of held.values()) {
    const category = known.categoryOf.get(String(row['Status']));
    if (category === undefined || category === 'Draft') continue;
    past.push({ objectApiName, id: String(row['Id']), status: String(row['Status']) });
  }
  const note = (samples: ExecutionErrorSample[]): ExecutionObjectError => ({
    objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: samples.slice(0, 3),
  });
  if (input.dryRun) {
    if (past.length === 0) return { count: 0 };
    return {
      count: 0,
      report: note([
        {
          recordSummary: `${objectApiName} (${past.length} past Draft in the target)`,
          messages: [
            `Takes no ${childApiName} as it is: a retry sets it back to ${draft}, writes the ` +
              `${childApiName} records the run retried could not, and gives it its status back. ` +
              `Should the target refuse it that status then, it stays a draft, and the run says so.`,
          ],
        },
      ]),
    };
  }
  const left: ExecutionErrorSample[] = [];
  const wayOut =
    `It takes no ${childApiName} as it is: set it to ${draft} in the target, retry, ` +
    'then give it its status back.';
  if (unread.size > 0) {
    left.push({
      recordSummary: `${objectApiName} (${unread.size} not looked at)`,
      messages: [
        `The target did not say whether ${unread.size === 1 ? 'it is' : 'they are'} past Draft ` +
          `(${why ?? 'no reason given'}): a ${childApiName} under one that is will be refused. ` +
          'Retry once it answers.',
      ],
    });
  }
  let count = 0;
  const readAs = new Map(past.map(({ id, status }) => [id, status]));
  const calls = new StatusCalls({
    ...input.calls,
    ...(input.toFill
      ? { whereLeft: { org: input.toFill, leftAs: async (_object, id) => readAs.get(id) } }
      : {}),
  });
  for (let at = 0; at < past.length; at += WRITE_API_MAX_BATCH.rest) {
    // Cancelled, the run writes no row under them: none more is made a draft.
    if (input.calls.stopped?.()) break;
    const batch = past.slice(at, at + WRITE_API_MAX_BATCH.rest);
    for (const owed of batch) {
      input.owe(owed);
      // Until its call is answered, and for good when it never is: the rows
      // under it say then whether it was applied, and the status goes back.
      noteHeldAs(owed, 'unknown');
    }
    const asked = batch.map(({ id }, index) => ({ id, status: draft, owed: batch[index] }));
    await calls.send(objectApiName, asked, ({ owed }, notWritten) => {
      if (!notWritten) {
        count++;
        noteHeldAs(owed, 'draft');
      } else if (notWritten.answerLost) {
        return;
      } else if (input.calls.targetGone?.() || input.calls.stopped?.()) {
        noteHeldAs(owed, 'past');
      } else {
        input.release(owed);
        left.push({ recordSummary: named(owed), messages: [...whyNotADraft(notWritten), wayOut] });
      }
    });
  }
  await calls.sendAgain(input.calls.stopped);
  return left.length > 0 ? { count, report: note(left) } : { count };
}

/** The records whose status a run looked at, so that it owes, or takes, none twice. */
export class StatusesLookedAt {
  /** The records looked at to be set back to a draft: a table is written a page at a time. */
  readonly askedToBeDrafts = new Set<string>();
  /** How the target holds the records asked to be drafts, of a run that keeps no journal of it. */
  private readonly held = new Map<string, HeldAs>();
  private owed?: Set<string>;

  /**
   * The records the journal owes their status, or gave it back: a retry taken
   * up owes none of them again, which would send it twice. Read once a run,
   * and only by one built on rows written before.
   */
  owedAlready(store: ForgeRunStore | undefined): ReadonlySet<string> {
    if (!this.owed) {
      this.owed = new Set();
      for (const { id } of store?.statusLines() ?? []) this.owed.add(id);
    }
    return this.owed;
  }

  /** Keep how the target holds a record owed its status: in the journal, for the parts after too. */
  noteHeldAs(
    store: ForgeRunStore | undefined,
    { objectApiName, id }: Pick<StatusOwed, 'objectApiName' | 'id'>,
    as: HeldAs,
  ): void {
    if (store) store.noteHeldAs(objectApiName, id, as);
    else this.held.set(id, as);
  }

  /** How the target holds the record `id`, owed its status, as far as the run knows. */
  heldAs(store: ForgeRunStore | undefined, id: string): HeldAs {
    return store ? store.heldAs(id) : (this.held.get(id) ?? 'draft');
  }
}

/** What the statuses of the rows a run writes, or was built on, need of it. */
export interface StatusRun {
  readonly targetOrgId: string;
  /** The size its updates go at, and the smaller calls it allows itself. */
  readonly splitting: LimitSplitting;
  readonly config: { readonly dryRun: boolean; readonly writtenBefore: WrittenBefore };
  readonly store?: ForgeRunStore;
  readonly deferredStatuses: StatusOwed[];
  readonly statusesLookedAt: StatusesLookedAt;
  readonly errors: ExecutionObjectError[];
  readonly onProgress: (event: ForgeProgressEvent) => void;
}

/** The target, as the statuses of its records are asked and owed. */
export interface StatusOrg {
  queryRecords: ForgeExecutorDeps['queryRecords'];
  updateRecords: ForgeExecutorDeps['updateRecords'];
  /** The statuses of an object that has some to give back; nothing for any other. */
  lifecycleOf(objectApiName: string): Promise<StatusCategories | undefined>;
  oweStatus(owed: StatusOwed): void;
  /** Whether the run was cancelled, and whether its target is gone: see {@link StatusCallsInput}. */
  stopped(): boolean;
  targetGone(): boolean;
  /** Its records, read right before a status is written over the one they have. Absent, none is. */
  toFill?: OrgToFill;
}

/**
 * Owe its status to each row written before as a draft and never given it
 * back.
 *
 * One a call under way when an earlier part stopped wrote, found in the
 * target since (`ForgeRunStore.wasFoundAfterStop`): the call's answer never
 * came, and the status the row was owed was never kept with it — found and
 * linked to, it stayed a draft. And one the run retried wrote, which stopped
 * before it gave the statuses back, or was refused some: the target is asked
 * which are still drafts. Passed over, a retry wrote the lines of an order,
 * left it a draft and ended a success. A dry run says how many it would give
 * back.
 */
export async function oweStatusesWrittenBefore(
  run: StatusRun,
  org: StatusOrg,
  objectApiName: string,
  rows: readonly Record<string, unknown>[],
): Promise<void> {
  const { writtenBefore, dryRun } = run.config;
  const found = (row: Record<string, unknown>): boolean =>
    run.store?.wasFoundAfterStop(String(row['Id'])) === true;
  const ofItsOwn = rows.filter(
    (row) => found(row) || writtenBefore.byTheRunRetried(String(row['Id'])),
  );
  const known = ofItsOwn.length > 0 ? await org.lifecycleOf(objectApiName) : undefined;
  if (!known) return;
  const owedAlready = run.statusesLookedAt.owedAlready(run.store);
  const toAsk: StatusOwed[] = [];
  for (const row of ofItsOwn) {
    const id = writtenBefore.get(String(row['Id']));
    if (!id || owedAlready.has(id) || !draftStartOf(row['Status'], known)) continue;
    const owed = { objectApiName, id, status: String(row['Status']) };
    if (found(row)) org.oweStatus(owed);
    else toAsk.push(owed);
  }
  const { queryRecords } = org;
  const { drafts, unread } = await stillDrafts(
    { queryRecords, targetOrgId: run.targetOrgId },
    objectApiName,
    toAsk,
    known,
  );
  if (unread) run.errors.push(unread);
  if (drafts.length === 0) return;
  if (dryRun) run.errors.push(statusesToGiveBackNote(objectApiName, drafts.length));
  else drafts.forEach((owed) => org.oweStatus(owed));
}

/**
 * Set back to a draft the records past Draft the run retried wrote, when rows
 * of `objectApiName` are about to be written under them ({@link draftsAgain}).
 * They get the status they had back with the others, at the end. One the
 * journal gave its status back already is left: it would not get it twice.
 */
export async function draftsAgainFor(
  run: StatusRun,
  org: StatusOrg,
  objectApiName: string,
  rows: ReadonlyArray<{ readonly source: Record<string, unknown> }>,
): Promise<void> {
  const { store, statusesLookedAt } = run;
  const { writtenBefore, dryRun } = run.config;
  const { queryRecords, updateRecords: update } = org;
  if (!update || writtenBefore.size === 0) return;
  for (const [parent, child] of Object.entries(STATUS_NEEDS_CHILDREN)) {
    if (child.object !== objectApiName) continue;
    const ids: string[] = [];
    for (const { source } of rows) {
      const sourceId = String(source[child.lookup]);
      if (!writtenBefore.byTheRunRetried(sourceId)) continue;
      const id = writtenBefore.get(sourceId);
      if (!id || statusesLookedAt.askedToBeDrafts.has(id) || store?.statusGiven(id)) continue;
      statusesLookedAt.askedToBeDrafts.add(id);
      ids.push(id);
    }
    const known = ids.length > 0 ? await org.lifecycleOf(parent) : undefined;
    if (!known) continue;
    const owedAlready = statusesLookedAt.owedAlready(store);
    const { count, report } = await draftsAgain({
      org: { queryRecords, targetOrgId: run.targetOrgId },
      calls: {
        update,
        targetOrgId: run.targetOrgId,
        splitting: run.splitting,
        stopped: () => org.stopped(),
        targetGone: () => org.targetGone(),
      },
      ...(org.toFill ? { toFill: org.toFill } : {}),
      objectApiName: parent,
      childApiName: objectApiName,
      ids,
      known,
      dryRun,
      owe: (owed) => {
        if (!owedAlready.has(owed.id)) org.oweStatus(owed);
      },
      release: ({ id }) => {
        store?.keptStatus(parent, id);
        const at = run.deferredStatuses.findIndex((owed) => owed.id === id);
        if (at >= 0) run.deferredStatuses.splice(at, 1);
      },
      noteHeldAs: (owed, as) => statusesLookedAt.noteHeldAs(store, owed, as),
    });
    if (report) run.errors.push(report);
    if (count === 0) continue;
    run.onProgress({
      objectName: parent,
      status: 'running',
      progress: 100,
      message:
        `Set ${count} ${parent} record${count === 1 ? '' : 's'} back to ${String(known.draft)} ` +
        `to write ${objectApiName} under ${count === 1 ? 'it' : 'them'}`,
    });
  }
}
