/**
 * The undo of an emptying: what it deleted brought back from the recycle
 * bin, by the ids its journal names, while the bin holds them.
 *
 * **Parents first.** The passes are taken back in the reverse of their order:
 * a parent whose delete took records along went before them, and comes back
 * first, with them (P7); records the platform made go before the record they
 * name — a case before its account — come back after it. What each pass took
 * along is not named in the journal: it comes back with its parent.
 *
 * **What does not come back** is named, never counted back:
 *
 * - not in the recycle bin, the org answers ("Entity is not in the recycle
 *   bin"): emptied from it, purged past its capacity, or kept there for good —
 *   a record deleted on its own before a record it hangs from deleted after
 *   it (F41, G1), which the preview counted as what no undo brings back. A
 *   record no read finds, in the bin or out, was purged too. Salesforce lists
 *   a record emptied from the bin as deleted for a while still (P11): only
 *   the undelete's answer tells, so each is sent, and one answered so that a
 *   parent brought back later took back with it is read again at the end and
 *   counted brought back;
 * - of an object Salesforce never restores on its own ("Entity type is not
 *   undeletable"), the relation of a contact to an account: read again at the
 *   end too, and counted brought back when its contact took it back;
 * - deleted by another user, whose deletions only Modify All Data brings back
 *   (P-B3, `INSUFFICIENT_ACCESS_OR_READONLY`): an undo by another user than
 *   the one who emptied;
 * - anything else the org refuses, in its words.
 *
 * **What came back with another** is counted brought back too, sent or not: a
 * contact whose account this undo brought back first is in the org as its
 * turn comes, and so is the task of an email (`backWithAnother.ts`). What
 * someone had brought back before is counted apart, as back already.
 *
 * A run that deleted for good is refused before this is reached: no undelete
 * brings back what a `hardDelete` job deleted, and `queryAll` lists it as
 * deleted all the same (probed live), so nothing is read from it.
 *
 * **What it brings back** is what the journal names deleted, and what it
 * names of a delete call whose answer never came: sent again, those records
 * answered that they were gone, and the run had deleted them all the same. A
 * run whose process stopped while it deleted left the answers of its last
 * deletes unwritten: its undo reads the ids of each pass that attempt read,
 * less those named gone, and brings back those the recycle bin holds.
 *
 * **What the preview said would not come back** is named once the run went
 * through every pass, as the preview counted it: what went before a record
 * it names and is not in the journal — an opportunity, the orders and the
 * quotes its account took along before their price book went —, which no
 * undelete of a pass brings back and none of its answers names. Seen live,
 * an undo said `partial` naming an entitlement and a case alone, the
 * opportunity, the orders, the quote and their lines left unsaid.
 *
 * **A draft gets its status back.** An activated order was set back to Draft
 * so that it could go, and comes back a draft: once everything is back, its
 * products with it, it is given the status the journal kept of it, an update
 * the org's automation fires on. One the org will not take back is named, and
 * the undo is partial. A journal begun by a version that kept no status does
 * not say which record was past Draft: once everything is back, the records
 * it may have set back — those of its passes, and those that went along as
 * its last attempt read them — are read, and each one in Draft is named, the
 * undo partial.
 *
 * Stop reaches it between two calls; an undo stopped part way is taken up by
 * the next one, which finds back in the org what this one brought back.
 */

import type {
  DataOpsEmptyStatus,
  DataOpsEmptyUndoLost,
  DataOpsEmptyUndoObject,
  RunNotice,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { onOneLine } from '../../../core/common/onOneLine.js';
import type { TellsTime } from '../../../core/common/orgClock.js';
import { refusalWords } from '../../../core/common/refusalWords.js';
import { assertSoqlIdentifier } from '../../../core/common/soqlValidator.js';
import { idLists, readRecordsById, RECORDS_PER_CALL } from '../RecordRemoval.js';
import type { CallsFoundDone } from '../../sync/callsFoundDone.js';
import { namedRows } from '../../sync/callsOut.js';
import type { NotedCall } from '../../sync/sessionCallsOut.js';
import { BackWithAnother } from '../../sync/backWithAnother.js';
import type { UndeleteCall } from '../../sync/SyncRunUndelete.js';
import { STATUS_LIFECYCLES, statusCategories } from '../../../core/common/platformRecords.js';
import { queryOf, type DeletionOrg } from '../../../core/removal/deleteRecords.js';
import {
  NOT_IN_BIN,
  NOT_UNDELETABLE,
  NOT_UNDELETABLE_WORDS,
} from '../../../core/removal/recycleBin.js';
import {
  putBackStatuses,
  setBackToDraftOf,
  type Drafted,
} from '../../../core/removal/recordsToDraft.js';
import { EMPTYING } from '../../../core/removal/tableIds.js';
import { IdSpool, RecordKeySet } from '../../checkpoint/spooledRunRecords.js';
import type { WrittenRecords } from '../../checkpoint/rewindEmails.js';
import type { UnansweredCall } from '../../sync/unansweredCalls.js';
import { JournaledCalls } from './emptyCalls.js';
import { UNDO_CALLS_PER_BATCH } from './emptyCost.js';
import type { EmptyJournal } from './emptyJournal.js';
import {
  backInDraft,
  backWithParentUnread,
  draftsUnread,
  notReadAgain,
  saidOfDrafts,
  statusesGivenBack,
  statusesToGiveBack,
} from './emptyNotices.js';

/** What an undo reads the org through — queries, and queries of its recycle bin too —, and gives statuses back. */
export type EmptyUndoOrg = Pick<DeletionOrg, 'query' | 'queryDeleted' | 'update'> &
  TellsTime & { userId?(): Promise<string> };

/** What gives the statuses back: an order changed since it was read keeps the one it has. */
type StatusesBackOrg = Pick<EmptyUndoOrg, 'query' | 'update' | 'serverTime'>;

/** What an undo is given. */
export interface EmptyUndoDeps {
  org: EmptyUndoOrg;
  undelete: UndeleteCall;
  journal: EmptyJournal;
  /** Sends its calls noted while they are out, for what else reads the org. */
  noted?: NotedCall;
  /** The calls of an undo before this one no answer came of: what this one finds of them is said there. */
  before?: Pick<CallsFoundDone, 'found' | 'refused' | 'done' | 'forget'>;
  signal?: AbortSignal;
  onProgress?: (progress: { percentage: number; step: string }) => void;
}

/** What an undo did. */
export interface EmptyUndoOutcome {
  status: DataOpsEmptyStatus;
  objects: DataOpsEmptyUndoObject[];
  /** What it says beside its counts. */
  notices: RunNotice[];
  /** What the preview said no undo would bring back, once the run went through: see the module's comment. */
  previewedLost?: DataOpsEmptyUndoLost[];
}

/** What the org answers an undelete of another user's deletion, without Modify All Data. */
const OTHERS_DELETION = /INSUFFICIENT_ACCESS/;

/** Reasons kept per object: an org repeats the same few. */
const REASONS_KEPT = 5;

/**
 * Records answered "not in the recycle bin", or of an object Salesforce never
 * restores on its own, read again at the end, at most: past them, those a
 * parent brought back later took along are not told apart, and the result says
 * so.
 */
const NOT_IN_BIN_READ_AGAIN = 50_000;

/** Why a record the org answered is not in the recycle bin, though a read finds it there, stays. */
const KEPT_WORDS =
  'Salesforce still lists it as deleted but will not bring it back: emptied from the ' +
  'recycle bin, or kept there for good — deleted on its own before a record it ' +
  "hangs from was deleted after it (the org answers 'Entity is not in the recycle bin')";

/** The counts of the two answers whose records are read again at the end. */
const READ_AGAIN = ['notInBin', 'refused'] as const;

/** Records in Draft named by their id, per object, of a run whose journal kept no status. */
const DRAFTS_NAMED = 50;

/** A record by its first fifteen characters. */
function keyOf(id: string): string {
  return id.slice(0, 15);
}

/** The ids a read answered with, by key. */
function keysOf(records: readonly unknown[]): Set<string> {
  const keys = new Set<string>();
  for (const record of records) {
    const id = (record as { Id?: unknown } | null)?.Id;
    if (typeof id === 'string') keys.add(keyOf(id));
  }
  return keys;
}

/** One record's answer to an undelete, as jsforce gives it. */
interface UndeleteAnswer {
  success?: boolean;
  errors?: Array<{ statusCode?: string; message?: string } | string>;
}

/** The org's reason for a refused undelete, in its words. */
function reasonOf(answer: UndeleteAnswer | undefined): string {
  const error = answer?.errors?.[0];
  if (error === undefined) return 'The org gave no reason.';
  if (typeof error === 'string') return onOneLine(error);
  const code = error.statusCode ?? '';
  const message = refusalWords(error.message ?? '');
  return code && message ? `${code}: ${message}` : code || message || 'The org gave no reason.';
}

/** An object's tally, as it is added to. */
function emptyTally(objectApiName: string): DataOpsEmptyUndoObject {
  return {
    objectApiName,
    planned: 0,
    undeleted: 0,
    alreadyBack: 0,
    notInBin: 0,
    othersDeletion: 0,
    refused: 0,
    reasons: [],
  };
}

function addReason(tally: DataOpsEmptyUndoObject, reason: string): void {
  if (tally.reasons.length < REASONS_KEPT && !tally.reasons.includes(reason)) {
    tally.reasons.push(reason);
  }
}

/**
 * The ids of `objectApiName` the run deleted, a page at a time: those its
 * journal names deleted; those a call the journal answers nowhere was sent;
 * then — when an attempt of it stopped with its process — those that attempt
 * read of the object and the journal names neither deleted nor gone.
 */
async function* undoIdsOf(
  journal: EmptyJournal,
  objectApiName: string,
  start: UndoStart,
): AsyncGenerator<string[]> {
  const unended = unendedOf(start, objectApiName);
  const left = callsLeftOf(start, objectApiName);
  const named = unended || left.length > 0 ? new RecordKeySet() : undefined;
  const gone = new RecordKeySet();
  for await (const line of journal.settledOf(objectApiName)) {
    if (named) for (const id of line.deleted) named.add(id);
    if (unended) for (const id of line.gone) gone.add(id);
    if (line.deleted.length > 0) yield [...line.deleted];
  }
  if (!named) return;
  for (const { ids } of left) {
    // Two calls may have named one record: the second the first's again.
    const unnamed = ids.filter((id) => !named.has(id));
    for (const id of unnamed) named.add(id);
    if (unnamed.length > 0) yield unnamed;
  }
  if (!unended) return;
  const spool = await IdSpool.open(journal.idsDirOf(unended.place, objectApiName), EMPTYING);
  for await (const page of spool.pages(objectApiName)) {
    const unnamed = page.filter((id) => !named.has(id) && !gone.has(id));
    if (unnamed.length > 0) yield unnamed;
  }
}

/** The ids of every record an undo of `journal` is about to bring back, a page of one object at a time. */
export async function* undoPagesOf(journal: EmptyJournal): AsyncGenerator<string[]> {
  const start = await undoStartOf(journal);
  for (const { objectApiName } of journal.head.passes) {
    yield* undoIdsOf(journal, objectApiName, start);
  }
}

/** Where a run's attempts left its journal, as an undo reads it. */
interface UndoStart {
  /** Per pass whose ids an attempt read: their place, how many, and which attempt. */
  spooledIn: Map<string, { place: number; count: number; attempt: number }>;
  /** The attempt that began and wrote no end, when one did. */
  unendedAttempt?: number;
  /** The delete calls the journal answers nowhere: see `JournaledCalls`. */
  left: UnansweredCall[];
  /** Whether the run's last attempt went through every pass: it ended `success` or `partial`. */
  wentThrough: boolean;
}

/** Read where the run's attempts left the journal. */
async function undoStartOf(journal: EmptyJournal): Promise<UndoStart> {
  // An attempt that began and wrote no end: its process stopped while it
  // deleted, and the answers of its last deletes may be unwritten.
  let attempts = 0;
  let ends = 0;
  let last: DataOpsEmptyStatus | undefined;
  const calls = new JournaledCalls();
  const spooledIn = new Map<string, { place: number; count: number; attempt: number }>();
  for await (const line of journal.lines()) {
    calls.read(line);
    if (line.kind === 'attempt') {
      attempts++;
      last = undefined;
    } else if (line.kind === 'end') {
      ends++;
      last = line.status;
    } else if (line.kind === 'spooled') {
      spooledIn.set(line.objectApiName, {
        place: line.place,
        count: line.count,
        attempt: attempts,
      });
    }
  }
  return {
    spooledIn,
    ...(attempts > ends ? { unendedAttempt: attempts } : {}),
    left: calls.left(),
    wentThrough: last === 'success' || last === 'partial',
  };
}

/** The ids the undo reads again of an object, as its pass's spool left them unended. */
function unendedOf(
  start: UndoStart,
  objectApiName: string,
): { place: number; count: number } | undefined {
  const read = start.spooledIn.get(objectApiName);
  return read !== undefined &&
    start.unendedAttempt !== undefined &&
    read.attempt === start.unendedAttempt
    ? read
    : undefined;
}

/** The delete calls of an object the journal answers nowhere. */
function callsLeftOf(start: UndoStart, objectApiName: string): UnansweredCall[] {
  return start.left.filter((call) => call.objectApiName === objectApiName);
}

/** The records those calls were sent. */
function recordsLeftOf(start: UndoStart, objectApiName: string): number {
  return callsLeftOf(start, objectApiName).reduce((sum, call) => sum + call.ids.length, 0);
}

/** What the run's preview said no undo brings back, as its journal kept it, those it counted any of. */
function previewedLostOf(journal: EmptyJournal): DataOpsEmptyUndoLost[] {
  return (journal.head.undoLost ?? [])
    .filter((entry) => entry.records === undefined || entry.records > 0)
    .map((entry) => ({
      objectApiName: entry.objectApiName,
      ...(entry.field !== undefined ? { field: entry.field } : {}),
      ...(entry.parent !== undefined ? { parent: entry.parent } : {}),
      reason: entry.reason,
      records: {
        ...(entry.records !== undefined ? { records: entry.records } : { unread: 'not counted' }),
        ...(entry.atMost === true ? { atMost: true as const } : {}),
        ...(entry.atLeast === true ? { atLeast: true as const } : {}),
      },
    }));
}

/**
 * What no undo of `journal` brings back, by what the run's preview said, once
 * the run went through every pass: no undelete names it, and it stays deleted.
 */
export async function lostForGoodOf(journal: EmptyJournal): Promise<DataOpsEmptyUndoLost[]> {
  return (await undoStartOf(journal)).wentThrough ? previewedLostOf(journal) : [];
}

/** How an undo ends, by what is back in the org and by what is not: its preview's rule too. */
export function undoStatusOf(back: number, left: number): 'success' | 'partial' | 'failure' {
  if (left === 0) return 'success';
  return back > 0 ? 'partial' : 'failure';
}

/**
 * The calls an undo of `journal` sends past its reads: {@link UNDO_CALLS_PER_BATCH}
 * for each 200 ids of each page it reads — what the journal names deleted,
 * what a call it answers nowhere was sent, and of a pass an unended attempt
 * read, its spool —, a read again of
 * each 200 the preview said would not come back of an object its passes
 * sent, which the bin answers it does not hold, and, once it gives records
 * their status back, the org's clock, and two calls for each 200 of them.
 */
export async function undoCallsOf(journal: EmptyJournal): Promise<number> {
  const start = await undoStartOf(journal);
  let calls = 0;
  for (const { objectApiName } of journal.head.passes) {
    let planned = 0;
    for await (const line of journal.settledOf(objectApiName)) {
      if (line.deleted.length === 0) continue;
      planned += line.deleted.length;
      calls += Math.ceil(line.deleted.length / RECORDS_PER_CALL) * UNDO_CALLS_PER_BATCH;
    }
    const unended = unendedOf(start, objectApiName);
    // Of an attempt not ended, its spool holds the records of its calls too.
    const again = unended?.count ?? recordsLeftOf(start, objectApiName);
    if (again > 0) {
      planned += again;
      calls += Math.ceil(again / RECORDS_PER_CALL) * UNDO_CALLS_PER_BATCH;
    }
    if (journal.head.keepsStatuses !== true && setBackToDraftOf([objectApiName]).length > 0) {
      calls += 1 + Math.ceil(planned / RECORDS_PER_CALL);
    }
    const lost = (journal.head.undoLost ?? [])
      .filter((entry) => entry.objectApiName === objectApiName)
      .reduce((sum, entry) => sum + (entry.records ?? 0), 0);
    calls += Math.ceil(Math.min(lost, planned) / RECORDS_PER_CALL);
  }
  // The org's clock; the status of each draft read, then given back.
  const drafted = countsOf(await journal.drafted());
  if (drafted.length > 0) calls++;
  for (const { records } of drafted) {
    calls += Math.ceil(records / RECORDS_PER_CALL) * 2;
  }
  for (const along of journal.head.keepsStatuses === true ? [] : alongToRead(journal)) {
    const count = await along.spool().then(
      (spool) => spool.count,
      () => 0,
    );
    calls += 1 + Math.ceil(count / RECORDS_PER_CALL);
  }
  return calls;
}

/**
 * The records an undo of `journal` is about to bring back, per object: those
 * the journal names deleted, those of a call it answers nowhere, and of a
 * pass whose attempt stopped with its process, those it read to delete.
 */
export async function undoAddsOf(
  journal: EmptyJournal,
): Promise<Array<{ objectApiName: string; records: number }>> {
  const start = await undoStartOf(journal);
  const adds: Array<{ objectApiName: string; records: number }> = [];
  for (const { objectApiName } of journal.head.passes) {
    let named = 0;
    for await (const line of journal.settledOf(objectApiName)) named += line.deleted.length;
    const records = Math.max(
      named + recordsLeftOf(start, objectApiName),
      unendedOf(start, objectApiName)?.count ?? 0,
    );
    if (records > 0) adds.push({ objectApiName, records });
  }
  return adds;
}

/** `drafted` as how many there are of each object. */
function countsOf(drafted: readonly Drafted[]): Array<{ objectApiName: string; records: number }> {
  const counts = new Map<string, number>();
  for (const { objectApiName } of drafted) {
    counts.set(objectApiName, (counts.get(objectApiName) ?? 0) + 1);
  }
  return [...counts].map(([objectApiName, records]) => ({ objectApiName, records }));
}

/**
 * What an undo of `journal` writes, as what fires and its emails are read on
 * it: the records it brings back, which puts no value back, and the update of
 * those it gives their status back.
 */
export async function undoWritesOf(journal: EmptyJournal): Promise<{
  objects: Array<{ objectApiName: string; records: number }>;
  steps: { bringBack: string[]; giveBack?: string[] };
  written: WrittenRecords[];
}> {
  const passes = journal.head.passes.map(({ objectApiName, records }) => ({
    objectApiName,
    records: records ?? 0,
  }));
  const given = countsOf(await journal.drafted());
  const names = passes.map((pass) => pass.objectApiName);
  return {
    // An order that went along with its account has no pass of its own.
    objects: [...passes, ...given.filter((each) => !names.includes(each.objectApiName))],
    steps: {
      bringBack: names,
      ...(given.length > 0 ? { giveBack: given.map((each) => each.objectApiName) } : {}),
    },
    written: given.map((each) => ({ ...each, write: 'update' as const })),
  };
}

/**
 * Give the records the run set back to Draft the status they had: see the
 * module's comment.
 *
 * @returns How many times a record, or an object's, was left in Draft.
 */
async function giveStatusesBack(
  org: StatusesBackOrg,
  drafted: readonly Drafted[],
  cancelled: boolean,
  notices: RunNotice[],
  before: EmptyUndoDeps['before'],
): Promise<number> {
  if (drafted.length === 0) return 0;
  if (cancelled) {
    for (const { objectApiName, records } of countsOf(drafted)) {
      notices.push(statusesToGiveBack(objectApiName, records));
    }
    return 0;
  }
  let left = 0;
  const back = new Map<string, number>();
  await putBackStatuses(org, drafted, {
    note: (objectApiName, reason, failed, record) => {
      if (failed) {
        left++;
        notices.push(saidOfDrafts(objectApiName, reason, record, drafted));
      } else back.set(objectApiName, (back.get(objectApiName) ?? 0) + 1);
    },
    standing: ({ objectApiName, id }) => before?.found('update', objectApiName, [id]),
  });
  for (const [objectApiName, records] of back) {
    notices.push(statusesGivenBack(objectApiName, records));
  }
  return left;
}

/**
 * The objects going along whose records past Draft a run sets back to Draft,
 * on a route it read them by, each with the ids its last attempt read of them.
 */
function alongToRead(
  journal: EmptyJournal,
): Array<{ objectApiName: string; spool: () => Promise<IdSpool> }> {
  const { passes, toDraftAlong } = journal.head;
  return toDraftAlong.flatMap(({ objectApiName, condition }, at) =>
    condition === undefined || setBackToDraftOf([objectApiName]).length === 0
      ? []
      : [
          {
            objectApiName,
            spool: () =>
              IdSpool.open(journal.idsDirOf(passes.length + at, objectApiName), EMPTYING),
          },
        ],
  );
}

/**
 * Of a journal begun by a version that kept no status: name the records back
 * in the org and in Draft that its run may have set back to Draft, see the
 * module's comment.
 *
 * @returns How many it named, an object it could not read counted once.
 */
async function draftsOfAnEarlierRun(
  { journal, org }: EmptyUndoDeps,
  start: UndoStart,
  notices: RunNotice[],
): Promise<number> {
  const read: Array<{ objectApiName: string; pages: () => AsyncIterable<readonly string[]> }> = [
    ...setBackToDraftOf(journal.head.passes.map((pass) => pass.objectApiName)).map(
      (objectApiName) => ({
        objectApiName,
        pages: () => undoIdsOf(journal, objectApiName, start),
      }),
    ),
    ...alongToRead(journal).map(({ objectApiName, spool }) => ({
      objectApiName,
      pages: async function* () {
        yield* (await spool()).pages(objectApiName);
      },
    })),
  ];
  let named = 0;
  for (const { objectApiName, pages } of read) {
    const inDraft: string[] = [];
    let drafts = 0;
    try {
      const categories = await statusCategories(queryOf(org), STATUS_LIFECYCLES[objectApiName]);
      if (!categories) throw new Error(`the statuses of ${objectApiName} could not be read`);
      for await (const page of pages()) {
        for (const row of await readRecordsById(org, objectApiName, ['Status'], page)) {
          const draft = categories.categoryOf.get(String(row.Status)) === 'Draft';
          if (!draft || typeof row.Id !== 'string') continue;
          drafts++;
          if (inDraft.length < DRAFTS_NAMED) inDraft.push(row.Id);
        }
      }
    } catch (err: unknown) {
      named++;
      notices.push(draftsUnread(objectApiName, extractErrorMessage(err)));
      continue;
    }
    if (drafts === 0) continue;
    named += drafts;
    notices.push(backInDraft(objectApiName, drafts, inDraft));
  }
  return named;
}

/** Bring back what the run deleted: see the module's comment. */
export async function undoEmpty(deps: EmptyUndoDeps): Promise<EmptyUndoOutcome> {
  const { journal, org, before } = deps;
  const noted: NotedCall = deps.noted ?? ((_call, send) => send());
  const head = journal.head;
  const notices: RunNotice[] = [];
  const stopped = (): boolean => deps.signal?.aborted === true;
  const start = await undoStartOf(journal);

  const objects: DataOpsEmptyUndoObject[] = [];
  const notInBin = new Map<string, string[]>();
  /** Those of an object Salesforce never restores on its own, counted refused. */
  const neverAlone = new Map<string, string[]>();
  const withAnother = new BackWithAnother(org);
  let cancelled = false;
  const passes = [...head.passes].reverse();
  for (const [at, { objectApiName }] of passes.entries()) {
    const tally = emptyTally(objectApiName);
    objects.push(tally);
    const object = assertSoqlIdentifier(objectApiName);
    for await (const page of undoIdsOf(journal, objectApiName, start)) {
      tally.planned += page.length;
      for (let from = 0; from < page.length; from += RECORDS_PER_CALL) {
        const batch = page.slice(from, from + RECORDS_PER_CALL);
        if (cancelled || stopped()) {
          cancelled = true;
          tally.notReached = (tally.notReached ?? 0) + batch.length;
          continue;
        }
        const [list] = idLists(batch, RECORDS_PER_CALL);
        let inBin: Set<string>;
        let present: Set<string>;
        try {
          inBin = keysOf(
            (
              await org.queryDeleted(
                `SELECT Id FROM ${object} WHERE Id IN (${list}) AND IsDeleted = true`,
              )
            ).records,
          );
          present = keysOf(
            (await org.query(`SELECT Id FROM ${object} WHERE Id IN (${list})`)).records,
          );
        } catch (err: unknown) {
          tally.refused += batch.length;
          addReason(tally, `The recycle bin could not be read: ${extractErrorMessage(err)}`);
          continue;
        }
        const back = batch.filter((id) => inBin.has(keyOf(id)));
        const foundBack: string[] = [];
        for (const id of batch) {
          if (inBin.has(keyOf(id))) continue;
          if (present.has(keyOf(id))) {
            foundBack.push(id);
            before?.found('undelete', objectApiName, [id]);
          } else {
            before?.refused('undelete', objectApiName, [id]);
            tally.notInBin++;
            addReason(
              tally,
              'No longer in the recycle bin, nor in the org: emptied from the bin, or pushed out of it.',
            );
          }
        }
        const cameBack = await withAnother.among(objectApiName, foundBack);
        tally.undeleted += cameBack;
        tally.alreadyBack += foundBack.length - cameBack;
        if (back.length === 0) continue;
        let answers: UndeleteAnswer[];
        try {
          withAnother.begins();
          const answer = await noted(
            { doing: 'undelete', objectApiName, rows: back.length, sent: namedRows(back) },
            () => deps.undelete(back),
          );
          const rows = Array.isArray(answer)
            ? (answer as UndeleteAnswer[])
            : [answer as UndeleteAnswer];
          answers = back.map((_, place) => rows[place] ?? { success: false });
        } catch (err: unknown) {
          const words = extractErrorMessage(err);
          answers = back.map(() => ({ success: false, errors: [words] }));
        }
        answers.forEach((answer, place) => {
          if (answer.success === true) {
            tally.undeleted++;
            before?.done('undelete', objectApiName, [back[place]]);
            return;
          }
          const reason = reasonOf(answer);
          // A record another call holds locked is refused for the moment only.
          if ([NOT_IN_BIN, NOT_UNDELETABLE, OTHERS_DELETION].some((words) => words.test(reason))) {
            before?.refused('undelete', objectApiName, [back[place]]);
          }
          if (NOT_IN_BIN.test(reason)) {
            tally.notInBin++;
            const kept = notInBin.get(objectApiName) ?? [];
            if (kept.length < NOT_IN_BIN_READ_AGAIN) kept.push(back[place]);
            notInBin.set(objectApiName, kept);
            addReason(tally, KEPT_WORDS);
          } else if (NOT_UNDELETABLE.test(reason)) {
            tally.refused++;
            const kept = neverAlone.get(objectApiName) ?? [];
            if (kept.length < NOT_IN_BIN_READ_AGAIN) kept.push(back[place]);
            neverAlone.set(objectApiName, kept);
            addReason(tally, NOT_UNDELETABLE_WORDS);
          } else if (OTHERS_DELETION.test(reason)) {
            tally.othersDeletion++;
            addReason(
              tally,
              'Deleted by another user than the one bringing it back: only Modify All Data ' +
                `brings back another's deletions (${reason})`,
            );
          } else {
            tally.refused++;
            addReason(tally, reason);
          }
        });
      }
      deps.onProgress?.({
        percentage: Math.round(((at + 1) / Math.max(1, passes.length)) * 100),
        step: `${objectApiName}: ${tally.undeleted.toLocaleString('en-US')} brought back`,
      });
    }
  }

  // Those answered not in the bin, or never restored on their own, that a
  // parent brought back after them took back with it: in the org now, brought
  // back by this undo as those it named.
  if (!cancelled) {
    const again = objects.flatMap((tally) =>
      READ_AGAIN.map((counted) => ({
        counted,
        tally,
        ids: (counted === 'refused' ? neverAlone : notInBin).get(tally.objectApiName) ?? [],
      })),
    );
    for (const { tally, ids, counted } of again) {
      if (ids.length === 0) continue;
      if (ids.length >= NOT_IN_BIN_READ_AGAIN && tally[counted] > ids.length) {
        notices.push(notReadAgain(tally.objectApiName, counted, NOT_IN_BIN_READ_AGAIN));
      }
      const object = assertSoqlIdentifier(tally.objectApiName);
      try {
        let live = 0;
        for (const list of idLists(ids, RECORDS_PER_CALL)) {
          const answer = await org.query(`SELECT Id FROM ${object} WHERE Id IN (${list})`);
          live += keysOf(answer.records).size;
        }
        const taken = Math.min(live, tally[counted]);
        tally[counted] -= taken;
        tally.undeleted += taken;
        if (taken === ids.length) {
          const said = counted === 'refused' ? NOT_UNDELETABLE_WORDS : KEPT_WORDS;
          tally.reasons = tally.reasons.filter((reason) => reason !== said);
        }
      } catch (err: unknown) {
        notices.push(backWithParentUnread(tally.objectApiName, counted, extractErrorMessage(err)));
      }
    }
  }

  const drafted = await journal.drafted();
  const givingBack: StatusesBackOrg = {
    ...(org.serverTime ? { serverTime: () => org.serverTime!() } : {}),
    query: (soql, options) => org.query(soql, options),
    update: (objectApiName, records, condition) => {
      const ids = records.map(({ Id }) => String(Id));
      before?.done('update', objectApiName, ids);
      return noted(
        { doing: 'update', objectApiName, rows: records.length, sent: namedRows(ids) },
        () => org.update(objectApiName, records, condition),
      );
    },
  };
  // Stopped before the statuses are given back, the undo is not through.
  if (drafted.length > 0 && stopped()) cancelled = true;
  const leftInDraft =
    head.keepsStatuses === true
      ? await giveStatusesBack(givingBack, drafted, cancelled, notices, before)
      : cancelled
        ? 0
        : await draftsOfAnEarlierRun(deps, start, notices);

  before?.forget();

  // What the preview said would not come back, the run having gone through:
  // no undelete names it, and it is not back all the same.
  const previewedLost = start.wentThrough ? previewedLostOf(journal) : [];
  const back = objects.reduce((sum, o) => sum + o.undeleted + o.alreadyBack, 0);
  const left =
    objects.reduce(
      (sum, o) => sum + o.notInBin + o.othersDeletion + o.refused + (o.notReached ?? 0),
      0,
    ) +
    previewedLost.length +
    leftInDraft;
  const status: DataOpsEmptyStatus = cancelled ? 'cancelled' : undoStatusOf(back, left);
  return {
    status,
    objects: objects.filter((o) => o.planned > 0),
    notices,
    ...(previewedLost.length > 0 ? { previewedLost } : {}),
  };
}
