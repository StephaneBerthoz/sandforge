/**
 * The deletes of an emptying, pass after pass in the order its preview
 * gave, through the delete core every removal goes through (`deletePass`),
 * each pass's ids read from the org at its turn and written to disk, and
 * every answer of the org written to the run's journal as it comes.
 *
 * **Each pass reads its ids at its turn**, once the passes before it have
 * deleted: what an account's delete took along — its contacts, its
 * opportunities — is no longer there to read, and is not sent again to be
 * answered gone. Read before the first delete, a whole-org emptying sent the
 * ids of every child its parents had taken, a call or a job for nothing, and
 * the preview's estimate, which counts what each pass sends, said less than
 * the run sent. The ids are read through `queryAll` for archived tasks and
 * events, the standard price book left out (`deletedRowsOf`).
 *
 * **Never more than confirmed.** Each read leaves out what was made after
 * the preview read the org, by its `CreatedDate`, to the second before: the
 * rewind's rule — a run never does more than its user confirmed, and a busy
 * org never keeps one going. What was made since is left, and counted once
 * the passes are through (`madeSince`). A pass that still reads more
 * records than the preview counted of its object — records brought back from
 * the recycle bin since — stops the run there: the org changed beyond what
 * was confirmed (`ORG_CHANGED`).
 *
 * **What someone changes meanwhile stays.** Right before each call and each
 * job, its records are read again, and one a colleague changed once the run
 * had read the org is left, with what it hangs from when that is still to go
 * (`unlessChanged`): the work of the people at work that was accepted to go is
 * what the run found, not what they do next. What goes along with a parent
 * deleted before it is not asked about: the parent's delete takes it.
 *
 * **An object with no creation date** is read by the stamp of its last change
 * (`emptyDating.ts`), and what was changed since is left with what was made
 * since. Its ids are read, and what they leave counted, before the first
 * delete: the run's own deletes may move that stamp — a lookup the org
 * empties, a flow that fires — and a pass that read at its turn would leave
 * records for a change nobody made. One nothing dates is left out by the
 * preview; a run confirmed by an earlier version leaves its records and says
 * why.
 *
 * **Drafts first.** An activated order refuses its own delete, and its
 * account's: the delete core sets the passes' own back to Draft before its
 * first delete (P8). Those going along with an emptied object — the orders of
 * the accounts emptied — are set back here, read by the path the preview
 * read them by, which leaves out those under a record what blocks keeps: a
 * run never changes a record that stays. One whose parent the org refused
 * all the same — what blocks it came after the preview — is given its status
 * back once the passes are through, as every removal gives it, and named by
 * its id with the status it had, whether the org took it back or not.
 *
 * **Resume.** A run stopped part way is taken up on its journal: a pass whose
 * ids were read reads them from its spool, less those the journal names
 * deleted or gone; a pass not reached reads its ids at its turn, as the run
 * would have. What the org answers is gone since — `ENTITY_IS_DELETED` — is
 * gone, as the delete core counts it; nothing is concluded from `queryAll`,
 * which lists a record deleted for good as deleted, as it does one in the
 * recycle bin (probed live).
 *
 * **A read the org refuses stops the run where it is.** Its calls of the day
 * spent, or its session closed, once the passes before it have deleted: the
 * run ends on what each pass did, stopped, to be taken up or undone, where
 * the error alone would say neither what went nor what is left.
 *
 * **A resume that meets only refusals ends the run.** Once every record left
 * has been sent and the org refused each again — a record it will never
 * delete so — the run is `partial` when it deleted anything, this attempt or
 * an earlier one: what it could do, it did, and the run is closed, its
 * refusals named with the org's words. Read `failure` because this attempt
 * deleted nothing, a run whose job had deleted 10,202 contacts stayed open
 * on the five the org refused, every resume sending them again, and no other
 * emptying of the org could start until its Undo.
 *
 * **The journal comes first.** A delete's answer is written down before the
 * next one goes; one the disk refuses stops the run, as an Undo that missed
 * deletes would leave records in the bin it believes it brought back.
 */

import type {
  DataOpsEmptyPassResult,
  DataOpsEmptyRefusal,
  DataOpsEmptyStatus,
  RunNotice,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { assertSoqlIdentifier } from '../../../core/common/soqlValidator.js';
import type { LimitSplitting } from '../../../core/common/governorLimit.js';
import type { AskedBetweenJobs } from '../../../core/removal/changedBetweenJobs.js';
import { deletePass, type PassObject, type PassRecords } from '../../../core/removal/deletePass.js';
import type { DeleteOutcome, DeletionOrg } from '../../../core/removal/deleteRecords.js';
import type { AboveOrg } from '../../../core/removal/keptAbove.js';
import { unlessChanged } from '../../../core/removal/unlessChanged.js';
import {
  backToDraft,
  putBackStatuses,
  type Drafted,
} from '../../../core/removal/recordsToDraft.js';
import {
  EMPTYING,
  spoolTableIds,
  type TableIdSource,
  type TableToRead,
} from '../../../core/removal/tableIds.js';
import { IdSpool, RecordKeySet } from '../../checkpoint/spooledRunRecords.js';
import {
  changeColumnOf,
  columnsFrom,
  refusedFor,
  UNDATED,
  type DatingColumn,
} from './emptyDating.js';
import { forgetCallsDone } from '../../sync/callsDone.js';
import { CallsFoundDone } from '../../sync/callsFoundDone.js';
import { CallsOut } from '../../sync/callsOut.js';
import { deletedRowsOf } from './emptyRelations.js';
import { namedDeletes } from './emptyCalls.js';
import type { EmptyJournal } from './emptyJournal.js';
import {
  journalNotWritten,
  madeSinceUnread,
  passUnread,
  refusedAgain,
  saidOfDrafts,
} from './emptyNotices.js';

/** What the deletes of an emptying need of the org: its deletes, and its ids read a page at a time. */
export interface EmptyRunOrg {
  deletion: Pick<DeletionOrg, 'query' | 'destroy' | 'update' | 'bulkDestroy' | 'bulkHardDestroy'> &
    Pick<AboveOrg, 'describe' | 'describeGlobal'> &
    AskedBetweenJobs;
  ids: TableIdSource;
}

/** How far the deletes are. */
export interface EmptyRunProgress {
  percentage: number;
  step: string;
}

/** What the deletes are given. */
export interface EmptyRunDeps {
  org: EmptyRunOrg;
  journal: EmptyJournal;
  /** Whether it takes up a run stopped part way. */
  resumed: boolean;
  /**
   * The org's clock as this attempt read the org, before it asked anything:
   * what a colleague changed since stays. The preview's read when absent.
   */
  readAt?: string;
  /** Stops the deletes before their next call or job; a job the org has is awaited. */
  signal?: AbortSignal;
  /** The smaller calls a limit of the org's automation may cost: see `deletePass`. */
  splitting?: LimitSplitting;
  /** Waits before a record the org could not lock goes again; a timer unless told. */
  wait?: (ms: number) => Promise<void>;
  /** This machine's clock, as the journal dates its lines. */
  now?: () => Date;
  onProgress?: (progress: EmptyRunProgress) => void;
}

/** What the deletes did, this attempt. */
export interface EmptyRunOutcome {
  status: DataOpsEmptyStatus;
  hard: boolean;
  passes: DataOpsEmptyPassResult[];
  /** Why the org refused to delete for good, before the job it refused held a record. */
  hardRefused?: string;
  /** Set when a pass read more than the preview counted: the run stopped there. */
  changed?: DataOpsEmptyRefusal;
  /** Whether this attempt deleted a record, or may have: a delete of it got no answer. */
  deletedAny: boolean;
  /** What it says beside its counts. */
  notices: RunNotice[];
}

/** One pass's ids, once read. */
interface ReadPass {
  spool: IdSpool;
  count: number;
  sinceRead: boolean;
  datedBy: DatingColumn;
  /** Read by its change stamp, the records it left. */
  madeSince?: number;
}

/**
 * The second before `at`, as a SOQL date-time: what was made in the preview's
 * second is left too. By a change stamp, what was changed in it as well.
 */
export function madeBeforeCondition(at: string, datedBy: DatingColumn = 'CreatedDate'): string {
  const ms = Math.floor(Date.parse(at) / 1000) * 1000;
  if (!Number.isFinite(ms)) throw new RangeError(`Not a date-time: ${at}`);
  return `${datedBy} < ${new Date(ms).toISOString().replace('.000Z', 'Z')}`;
}

/** `conditions` joined, each in parentheses; nothing for none. */
function joined(conditions: ReadonlyArray<string | undefined>): string | undefined {
  const given = conditions.filter((condition): condition is string => condition !== undefined);
  if (given.length === 0) return undefined;
  return given.length === 1 ? given[0] : given.map((condition) => `(${condition})`).join(' AND ');
}

/** How a pass's result reads its own deletes beside what the core counted: its planned records are those it read. */
function passResultOf(
  object: PassObject,
  read: ReadPass | undefined,
  confirmed: number | undefined,
  cancelled: boolean,
): DataOpsEmptyPassResult {
  const planned = read?.count ?? confirmed ?? object.planned;
  const settled = object.deleted + object.gone + object.refused;
  const notReached = cancelled && planned > settled ? planned - settled : 0;
  return {
    objectApiName: object.objectApiName,
    planned,
    deleted: object.deleted,
    gone: object.gone,
    refused: object.refused,
    ...(notReached > 0 ? { notReached } : {}),
    reasons: object.reasons,
  };
}

/**
 * The status of an attempt from what its passes did.
 *
 * @param deletedBefore - Whether an earlier attempt of the run deleted a
 *   record: a resume that deletes nothing more ends the run as it stands,
 *   `partial`, once the org refused all it had left.
 */
export function emptyStatusOf(
  passes: readonly DataOpsEmptyPassResult[],
  cancelled: boolean,
  hardRefused: string | undefined,
  deletedBefore = false,
): DataOpsEmptyStatus {
  if (cancelled && hardRefused === undefined) return 'cancelled';
  const deleted = passes.reduce((sum, pass) => sum + pass.deleted, 0);
  const left = passes.reduce((sum, pass) => sum + pass.refused + (pass.notReached ?? 0), 0);
  // Refused the right to delete for good, the run stays open to be taken up
  // once the user holds it.
  if (hardRefused !== undefined) return deleted > 0 ? 'partial' : 'failure';
  if (left === 0) return 'success';
  return deleted > 0 || deletedBefore || passes.some((pass) => pass.gone > 0)
    ? 'partial'
    : 'failure';
}

/**
 * Run the deletes of the run `deps.journal` names: see the module's comment.
 * Writes its attempt and every answer of the org to the journal; the end of
 * the attempt is the caller's to write, with what else it did.
 */
export async function emptyPasses(deps: EmptyRunDeps): Promise<EmptyRunOutcome> {
  const { journal, org } = deps;
  const head = journal.head;
  const now = deps.now ?? (() => new Date());
  const state = await journal.state();
  await journal.attempt(deps.resumed, now());
  const notices: RunNotice[] = [];

  // What earlier attempts settled, by key: a resume does not send it again.
  const settled = new RecordKeySet();
  /** Of each object, the records earlier attempts settled. */
  const settledBefore = new Map<string, number>();
  if (deps.resumed) {
    for await (const line of journal.lines()) {
      if (line.kind !== 'settled') continue;
      for (const id of [...line.deleted, ...line.gone]) settled.add(id);
      settledBefore.set(
        line.objectApiName,
        (settledBefore.get(line.objectApiName) ?? 0) + line.deleted.length + line.gone.length,
      );
    }
  }

  const internal = new AbortController();
  const signal = deps.signal ? AbortSignal.any([deps.signal, internal.signal]) : internal.signal;
  const stopped = (): boolean => signal.aborted;
  let changed: DataOpsEmptyRefusal | undefined;
  let deletedAny = false;
  const confirmed = new Map(head.passes.map((pass) => [pass.objectApiName, pass]));
  /**
   * The condition a pass reads its records by, as its preview settled it —
   * a person account's contact left out — or, of a journal written before
   * the preview said it, the standard price book alone.
   */
  const rowsOf = (objectApiName: string): string | undefined =>
    confirmed.get(objectApiName)?.rows ?? deletedRowsOf(objectApiName);
  const reads = new Map<string, Promise<ReadPass | undefined>>();
  /** Of each pass read, the records it read: what its progress is counted against. */
  const readCounts = new Map<string, number>();
  /**
   * The records of a pass this attempt settles, about: those it read, less
   * what earlier attempts settled, or what the preview said a pass not read
   * yet sends.
   */
  const ofPass = (pass: (typeof head.passes)[number]): number =>
    Math.max(
      0,
      (readCounts.get(pass.objectApiName) ?? pass.sent ?? pass.records ?? 0) -
        (settledBefore.get(pass.objectApiName) ?? 0),
    );
  /**
   * The records this attempt settles, about. Counted against the preview's
   * figures alone, a run said "10,214 of about 10,212 settled", the orders an
   * account took along counted on top.
   */
  const toSettle = (): number => head.passes.reduce((sum, pass) => sum + ofPass(pass), 0);
  /** Of each object, the records this attempt deleted, or found gone. */
  const went = new Map<string, number>();

  /**
   * Read the ids of `table` into `dir`, by the first column from `datedBy` on
   * the org has: a preview says which, a journal of an earlier version does
   * not. `undated` when it has none of them, and no id was read.
   */
  const spool = async (
    dir: string,
    table: TableToRead & { own?: string },
    datedBy: DatingColumn = 'CreatedDate',
  ): Promise<{ spool: IdSpool; datedBy: DatingColumn } | 'undated' | undefined> => {
    const read = async (filter: string | undefined): Promise<IdSpool | undefined> => {
      const done = await spoolTableIds(
        org.ids,
        dir,
        [{ objectApiName: table.objectApiName, ...(filter !== undefined ? { filter } : {}) }],
        { signal },
      );
      return done.stopped ? undefined : done.spool;
    };
    for (const column of columnsFrom(datedBy)) {
      const before = madeBeforeCondition(head.readAt, column);
      try {
        const ids = await read(joined([table.filter, table.own, before]));
        return ids ? { spool: ids, datedBy: column } : undefined;
      } catch (err: unknown) {
        if (!refusedFor(err, column)) throw err;
      }
    }
    return 'undated';
  };

  /** Of `objectApiName`'s records, those `datedBy` says came after the preview; nothing when the org would not say. */
  const cameSince = async (
    objectApiName: string,
    datedBy: DatingColumn,
  ): Promise<number | undefined> => {
    const after = madeBeforeCondition(head.readAt, datedBy).replace(' < ', ' >= ');
    try {
      const answer = await org.deletion.query(
        `SELECT COUNT() FROM ${assertSoqlIdentifier(objectApiName)} WHERE ${joined([rowsOf(objectApiName), after])}`,
      );
      return answer.totalSize;
    } catch (err: unknown) {
      notices.push(madeSinceUnread(objectApiName, extractErrorMessage(err)));
      return undefined;
    }
  };

  /** The pass whose records the org refused to read, once the passes before it had deleted. */
  let unread: { objectApiName: string; reason: string } | undefined;

  /** The passes whose object nothing dates: none of their records is read or sent. */
  const undated = new Set<string>();

  /** A pass's ids, read once: from its spool when an earlier attempt read them, else from the org now. */
  const readPass = (objectApiName: string): Promise<ReadPass | undefined> => {
    const known = reads.get(objectApiName);
    if (known) return known;
    const reading = (async (): Promise<ReadPass | undefined> => {
      const place = head.passes.findIndex((pass) => pass.objectApiName === objectApiName);
      const dir = journal.idsDirOf(place, objectApiName);
      const before = state.spooled.get(objectApiName);
      if (deps.resumed && before) {
        readCounts.set(objectApiName, before.count);
        return {
          spool: await IdSpool.open(dir, EMPTYING),
          count: before.count,
          sinceRead: before.sinceRead,
          datedBy: before.datedBy ?? 'CreatedDate',
          ...(before.madeSince !== undefined ? { madeSince: before.madeSince } : {}),
        };
      }
      if (stopped()) return undefined;
      const own = rowsOf(objectApiName);
      const read = await spool(
        dir,
        { objectApiName, ...(own !== undefined ? { own } : {}) },
        confirmed.get(objectApiName)?.datedBy,
      );
      if (read === 'undated') undated.add(objectApiName);
      if (!read || read === 'undated') return undefined;
      const count = read.spool.count;
      const counted = confirmed.get(objectApiName)?.records;
      if (counted !== undefined && count > counted) {
        changed = {
          code: 'ORG_CHANGED',
          message:
            `${objectApiName} now holds ${count.toLocaleString('en-US')} records to delete, where ` +
            `the simulation counted ${counted.toLocaleString('en-US')}: the org changed beyond what ` +
            'was confirmed, and the emptying stopped before deleting any of them. Simulate again, ' +
            'then empty what is left; what was already deleted can be undone first, unless it was ' +
            'deleted for good.',
        };
        internal.abort();
        return undefined;
      }
      const byChange = changeColumnOf(read.datedBy);
      const left =
        byChange.datedBy === undefined ? undefined : await cameSince(objectApiName, read.datedBy);
      const madeSince = left === undefined ? {} : { madeSince: left };
      await journal.spooled({
        objectApiName,
        place,
        count,
        sinceRead: true,
        ...byChange,
        ...madeSince,
      });
      readCounts.set(objectApiName, count);
      return { spool: read.spool, count, sinceRead: true, datedBy: read.datedBy, ...madeSince };
    })();
    reads.set(objectApiName, reading);
    return reading;
  };

  const records: PassRecords = {
    // What the preview said each pass sends: what its deletes go by — a job
    // or calls — as the estimate priced them.
    objects: head.passes.map((pass) => ({
      objectApiName: pass.objectApiName,
      count: pass.sent ?? pass.records ?? 0,
    })),
    pages: (objectApiName) => ({
      async *[Symbol.asyncIterator]() {
        let read: ReadPass | undefined;
        try {
          read = await readPass(objectApiName);
        } catch (err: unknown) {
          // Before its first delete, the error says it all: nothing went.
          if (!deletedAny) throw err;
          unread = { objectApiName, reason: extractErrorMessage(err) };
          internal.abort();
        }
        if (!read) return;
        for await (const page of read.spool.pages(objectApiName)) {
          const left = settled.size > 0 ? page.filter((id) => !settled.has(id)) : page;
          if (left.length > 0) yield left;
        }
      },
    }),
  };

  // The journal's lines, in the order the org answered; the first refusal of
  // the disk stops the run.
  let writes: Promise<void> = Promise.resolve();
  let journalFailed: string | undefined;
  const write = (line: () => Promise<void>): Promise<void> => {
    writes = writes.then(async () => {
      if (journalFailed !== undefined) return;
      try {
        await line();
      } catch (err: unknown) {
        journalFailed = extractErrorMessage(err);
        internal.abort();
      }
    });
    return writes;
  };
  /** Write a line of a call, which is not sent when the disk refuses it. */
  const nameCall = async (line: () => Promise<void>): Promise<void> => {
    await write(line);
    if (journalFailed !== undefined) {
      throw new Error(`Not sent: the journal could not be written (${journalFailed})`);
    }
  };
  /** Per object, the Draft status its records were last about to be set to. */
  const draftOf = new Map<string, string>();
  const run = { orgId: head.organizationId, runId: head.runId };
  // The updates to Draft of the attempts before this one, those the org ran:
  // the orders found there are not sent again, and nothing else tells of them.
  if (deps.resumed) {
    await forgetCallsDone(org.deletion, { orgId: run.orgId, by: 'empty', doing: 'update' });
  }
  /** The deletes of the attempts before this one no answer came of, noted for what else reads the org. */
  const before = new CallsFoundDone(run);
  const named = namedDeletes(org.deletion, {
    now,
    callsOut: new CallsOut({ ...run, by: 'empty' }),
    write: (objectApiName, call) => nameCall(() => journal.call(objectApiName, call)),
    drafting: {
      statusOf: (objectApiName) => draftOf.get(objectApiName),
      write: (objectApiName, call) => nameCall(() => journal.draftCall(objectApiName, call)),
    },
    onBroken: () => {
      deletedAny = true;
    },
  });
  // Looked at before it is named: what stays is no record of the call.
  const deletion = unlessChanged(named, {
    from: Date.parse(deps.readAt ?? head.readAt),
    onTheOrgsClock: true,
    toGo: () =>
      new Map(
        head.passes.map((pass) => {
          const { objectApiName } = pass;
          return [objectApiName, ofPass(pass) - (went.get(objectApiName) ?? 0)];
        }),
      ),
    describe: (name) => org.deletion.describe(name),
  });
  const journalOf = (
    objectApiName: string,
    sent: readonly string[],
    outcomes: readonly DeleteOutcome[],
  ): void => {
    const deleted: string[] = [];
    const gone: string[] = [];
    sent.forEach((id, at) => {
      const kind = outcomes[at]?.kind;
      if (kind === 'deleted') deleted.push(id);
      else if (kind === 'gone') gone.push(id);
    });
    before.done('delete', objectApiName, deleted);
    before.found('delete', objectApiName, gone);
    if (deleted.length > 0) deletedAny = true;
    went.set(objectApiName, (went.get(objectApiName) ?? 0) + deleted.length + gone.length);
    void write(() => journal.settled(objectApiName, deleted, gone));
  };

  /** Keep the status of records about to be set back to Draft, or stop before the org is asked. */
  const drafting = async (records: readonly Drafted[]): Promise<void> => {
    for (const { objectApiName, draft } of records) draftOf.set(objectApiName, draft);
    try {
      await journal.drafting(records);
    } catch (err: unknown) {
      journalFailed = extractErrorMessage(err);
      internal.abort();
    }
  };

  // Read by their change stamp before anything of the run changes a record.
  for (const pass of head.passes) {
    if (pass.datedBy !== undefined && !stopped()) await readPass(pass.objectApiName);
  }

  // The records going along that are past Draft, set back first.
  const draftedAlong: Drafted[] = [];
  for (const [at, along] of head.toDraftAlong.entries()) {
    if (along.condition === undefined || stopped()) continue;
    // Its folder's place follows the passes': no pass's folder is ever its.
    const dir = journal.idsDirOf(head.passes.length + at, along.objectApiName);
    const read = await spool(dir, { objectApiName: along.objectApiName, filter: along.condition });
    if (!read) break;
    if (read === 'undated') continue;
    const { drafted } = await backToDraft(
      deletion,
      [{ objectApiName: along.objectApiName }],
      read.spool,
      () => true,
      stopped,
      async () => new Set<string>(),
      drafting,
    );
    draftedAlong.push(...drafted);
  }

  const outcome = await deletePass(deletion, records, {
    mode: head.deleteMode,
    signal,
    above: org.deletion,
    ...(deps.splitting ? { splitting: deps.splitting } : {}),
    ...(deps.wait ? { wait: deps.wait } : {}),
    onSettled: journalOf,
    onDrafting: drafting,
    ...(head.relationsFirst ? { relationsFirst: head.relationsFirst } : {}),
    onProgress: (done, _planned, objectApiName) => {
      const of = Math.max(done, toSettle());
      deps.onProgress?.({
        percentage: of > 0 ? Math.min(99, Math.round((done / of) * 100)) : 99,
        step: `${objectApiName}: ${done.toLocaleString('en-US')} of about ${of.toLocaleString('en-US')} settled`,
      });
    },
  }).finally(async () => {
    await writes;
    // Set back to Draft as going along, a record that stayed — what it hangs
    // from refused all the same — is named by its id, and the status it had.
    await putBackStatuses(deletion, draftedAlong, {
      note: (objectApiName, reason, _failed, record) =>
        notices.push(saidOfDrafts(objectApiName, reason, record, draftedAlong)),
    });
  });

  before.forget();
  if (journalFailed !== undefined) notices.push(journalNotWritten(journalFailed));
  if (unread) notices.push(passUnread(unread.objectApiName, unread.reason));

  const readOf = new Map<string, ReadPass | undefined>();
  for (const [name, reading] of reads) readOf.set(name, await reading.catch(() => undefined));
  const passes = outcome.objects.map((object) => {
    const pass = passResultOf(
      object,
      readOf.get(object.objectApiName),
      confirmed.get(object.objectApiName)?.records,
      outcome.cancelled,
    );
    return undated.has(object.objectApiName) && !outcome.cancelled
      ? { ...pass, refused: pass.planned, reasons: [UNDATED] }
      : pass;
  });

  // What was made after the preview, which the reads left: counted once the
  // passes are through, so that a table left holding them is said so.
  if (!outcome.cancelled) {
    for (const pass of passes) {
      const read = readOf.get(pass.objectApiName);
      if (!read?.sinceRead) continue;
      const byChange = changeColumnOf(read.datedBy);
      const left =
        byChange.datedBy === undefined
          ? await cameSince(pass.objectApiName, read.datedBy)
          : read.madeSince;
      Object.assign(pass, byChange, left ? { madeSince: left } : {});
    }
  }

  const cancelled = outcome.cancelled && changed === undefined && journalFailed === undefined;
  // Taken up again, the run would meet the same count: what an earlier attempt
  // deleted closes it too, so that the emptying of what is left may start.
  const deletedBefore = changed !== undefined && deps.resumed && state.deletedAny;
  const status =
    changed !== undefined || journalFailed !== undefined
      ? deletedAny || deletedBefore
        ? 'partial'
        : 'failure'
      : emptyStatusOf(passes, cancelled, outcome.hardRefused, deps.resumed && state.deletedAny);
  const refused = passes.reduce((sum, pass) => sum + pass.refused, 0);
  if (changed === undefined && deps.resumed && status === 'partial' && !deletedAny && refused > 0) {
    notices.push(refusedAgain(refused));
  }
  return {
    status,
    hard: outcome.hard,
    passes,
    ...(outcome.hardRefused !== undefined ? { hardRefused: outcome.hardRefused } : {}),
    ...(changed !== undefined ? { changed } : {}),
    deletedAny,
    notices,
  };
}
