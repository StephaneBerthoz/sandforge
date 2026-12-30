/**
 * What a part that takes a clone up, or a retry of one, sends its target to
 * finish what the run before it left, for its gate to count: the statuses its
 * drafts are owed, the lookups nothing filled in, the relations gone over
 * again, the articles still drafts, and, around each of these writes as around
 * those of its files, the reads of how the org dates the records of that run
 * (`resumeStamps.ts`).
 *
 * None of it is a row to write, and rows alone were priced: a clone taken up
 * with two files and two statuses left said 94 requests and sent 114.
 */
import type { ForgeGraph } from '@sandforge/shared';
import {
  isDirectRelation,
  RELATION_READS_PER_STATEMENT,
} from '../../core/common/directRelations.js';
import {
  ACCOUNT_CONTACT_RELATION,
  idsOfInList,
  STATUS_LIFECYCLES,
} from '../../core/common/platformRecords.js';
import { RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import type { ForgeWriteBoundary, FieldInfo } from './ForgeExecutor.js';
import {
  forgeWriteRequests,
  forgeWritesOf,
  type ForgeBulkWrites,
  type WholeOrgMeasures,
} from './ForgeRunGate.js';
import type { ForgeRunStore } from './ForgeRunStore.js';
import { CLOCK_READS } from './readsOfTheWrite.js';
import { datesReadRequests, type ResumeStamps } from './resumeStamps.js';
import type { ArticlesLookedAt } from './stages/ArticlePublisher.js';
import type { PendingFkUpdate } from './stages/BatchWriter.js';
import { LINKS_PER_CALL, type FileToCopy } from './stages/FileCopier.js';
import type { WrittenBefore } from './stages/ForgeStageConfig.js';
import { oweLookupsOfRowsWrittenBefore } from './stages/LookupsOwedAgain.js';
import type { LookupsOwedAgain } from './stages/LookupsOwedAgain.js';
import type { SettledTargetFieldSets } from './stages/RecordCleaner.js';
import { RELATIONS_PER_UPDATE } from './stages/RelationUpdates.js';
import { isDoneBefore, wasWrittenBefore } from './writtenBefore.js';

/** What tells the reads around a call: see {@link ResumeStamps.readsAroundACall}. */
type AroundACall = Pick<ResumeStamps, 'readsAroundACall' | 'objectsOf'>;

/** The calls that take so many records. */
const callsOf = (records: number): number => Math.ceil(records / RECORDS_PER_CALL);

/** `ofACall` summed over the calls that take `records`, the last one with what is left. */
async function sumOfCalls(
  records: number,
  ofACall: (records: number) => Promise<number>,
): Promise<number> {
  const whole = Math.floor(records / RECORDS_PER_CALL);
  const left = records % RECORDS_PER_CALL;
  return (
    (whole > 0 ? whole * (await ofACall(RECORDS_PER_CALL)) : 0) +
    (left > 0 ? await ofACall(left) : 0)
  );
}

/* ---- the files ---- */

/**
 * The records of the target each call that copies `files` names, those there
 * before the run writes: the first a new file hangs on, then the others, two
 * hundred links a call; the document a version goes into, and its links.
 */
function namedByTheCallsOf(
  files: readonly FileToCopy[],
  copyOf: (sourceId: string) => string | undefined,
): string[][] {
  const met = new Set<string>();
  return files.flatMap(({ body, hosts, into, sourceId }) => {
    const copies = hosts.flatMap(({ id }) => copyOf(id) ?? []);
    if (body.objectApiName === 'Attachment') return [copies.slice(0, 1)];
    // A file handed twice was copied the first time: linked alone then.
    const again = met.has(sourceId);
    met.add(sourceId);
    const document = into ? [into.documentId] : [];
    const inserted = again || into?.unchanged ? [] : [into ? document : copies.slice(0, 1)];
    const linked =
      into || again ? copies.filter((copy) => !into?.linked.includes(copy)) : copies.slice(1);
    const calls: string[][] = [...inserted];
    for (let at = 0; at < linked.length; at += LINKS_PER_CALL) {
      calls.push([...document, ...linked.slice(at, at + LINKS_PER_CALL)]);
    }
    return calls;
  });
}

/**
 * The reads the copy of `files` adds to its calls (`fileRequestsOf`): when the
 * target dated what it made, for a removal of the run; and, of a part that
 * takes a run up, how it dates the records of that run each call names. With
 * them, in how many calls the files go.
 *
 * @param copyOf - The target's id of a source record the files are copied
 *   under, where the run knows it before it writes.
 */
export async function readsBesideFiles(
  files: readonly FileToCopy[],
  copyOf: (sourceId: string) => string | undefined,
  stamps: AroundACall,
): Promise<{ reads: number; calls: number }> {
  const made = files.filter(({ into }) => into?.unchanged !== true);
  const attachments = made.filter(({ body }) => body.objectApiName === 'Attachment').length;
  let reads = callsOf(attachments) + callsOf(made.length - attachments);
  const calls = namedByTheCallsOf(files, copyOf);
  for (const named of calls) {
    reads += await stamps.readsAroundACall(stamps.objectsOf(named), named.length);
  }
  return { reads, calls: calls.length };
}

/* ---- what the run before left ---- */

/** The lookups of an object's records left to fill in. */
interface LookupsLeft {
  /** The records an update goes to. */
  records: number;
  /** Per lookup, the objects of the records of that run it names. */
  names: Map<string, Set<string>>;
}

/** What the run before left this one to finish, and what is asked of the target for it. */
interface LeftBehind {
  /** Per object, the records written as drafts, still owed their status. */
  statuses: ReadonlyMap<string, number>;
  lookups: ReadonlyMap<string, LookupsLeft>;
  /** The statements that ask which lookups are empty still, as the write reaches them and as the pass does. */
  lookupsAsked: number;
  /** The relations of contacts with their own accounts, gone over again. */
  relations: number;
  articles: ArticlesLookedAt;
}

/** What {@link requestsLeftToFinish} reads of the run, as its gate is asked. */
export interface RunTakenUp {
  config: LookupsOwedAgain['config'] & { readonly writtenBefore: WrittenBefore };
  graph: ForgeGraph;
  store?: Pick<
    ForgeRunStore,
    | 'statusesOwed'
    | 'owedPages'
    | 'wasPatched'
    | 'wasLeftOwed'
    | 'owesUntold'
    | 'countsByObject'
    | 'createdBefore'
  >;
  remapper: { get(sourceId: string): string | undefined };
  /** The rows read of each object, those of the run before among them; none of a run read page by page. */
  preread: ReadonlyMap<
    string,
    { records: readonly Record<string, unknown>[]; fieldInfos: FieldInfo[] }
  >;
  /** The lookups the journal owes, of a run that fills them in from memory. */
  pendingFkUpdates: readonly PendingFkUpdate[];
  /** Whether its second pass reads them from the journal instead. */
  secondPassInStore: boolean;
  /** What copying the files it holds sends the target, and in how many calls they go. */
  fileRequests: number;
  fileCalls: number;
}

/** What a run sends its target besides the rows it writes and the copy of its files, at most. */
export interface LeftToFinish {
  requests: number;
  /**
   * The calls it makes for it, those of its files among them, as the reads of
   * how the target dates the records of other runs are counted: around each
   * call, by the records it writes (`CloneDates.readsAtMost`).
   */
  calls: Array<{ rows: readonly []; counted: { rows: number } }>;
}

/** `calls` calls, as {@link LeftToFinish.calls} says them: none, nothing. */
const madeIn = (calls: number): LeftToFinish['calls'] =>
  calls > 0 ? [{ rows: [], counted: { rows: calls * RECORDS_PER_CALL } }] : [];

/** Of a clone of the whole org: how it sends its writes, and the files it is to copy, counted. */
export interface WholeOrgSent {
  bulk: ForgeBulkWrites;
  files: number;
}

/** {@link WholeOrgSent} of what such a clone measured; nothing of any other run. */
export function sentOfTheWholeOrg(measured?: WholeOrgMeasures): WholeOrgSent | undefined {
  if (!measured) return undefined;
  const { files, restOnly } = measured;
  return {
    bulk: restOnly ? { restOnly } : {},
    files: files && 'count' in files ? files.count : 0,
  };
}

/** What it asks besides. */
export interface AskedOfTheRunTakenUp {
  stamps: AroundACall;
  targetSetsOf: (objectApiName: string) => Promise<SettledTargetFieldSets>;
  filledInByNone: LookupsOwedAgain['filledInByNone'];
  articles: () => ArticlesLookedAt;
  /** Whether the run keeps the target's clock (`journalClock`). */
  clock: boolean;
  wholeOrg?: WholeOrgSent;
}

/** Lookups the run owes at a time, as they are read from its journal. */
const OWED_PAGE = 10_000;

/** What the run before left, as far as what is in hand tells. */
async function leftByTheRunBefore(
  run: RunTakenUp,
  objects: ForgeWriteBoundary['objects'],
  { stamps, targetSetsOf, filledInByNone, articles }: AskedOfTheRunTakenUp,
): Promise<LeftBehind> {
  const { config, store, remapper } = run;
  const { writtenBefore } = config;
  const toWrite = new Set(objects.flatMap(({ rows }) => rows.map((row) => row['Id'])));
  const lookups = new Map<string, LookupsLeft>();
  let lookupsAsked = 0;
  /** Take in lookups owed, those one update of a record sends together counted once. */
  const owe = (owed: readonly PendingFkUpdate[]): void => {
    const updated = new Set<string>();
    const asked = new Map<string, Set<string>>();
    const looked = new Map<string, Set<string>>();
    for (const { objectApiName, newId, fieldName, sourceRefId, insertOnly, leftOwed } of owed) {
      // Someone may have set it since: the pass looks first (`lookupsNotSetSince`).
      if (leftOwed || store?.wasLeftOwed(newId, fieldName)) {
        looked.set(objectApiName, (looked.get(objectApiName) ?? new Set()).add(newId));
      }
      const copy = remapper.get(sourceRefId);
      // Its record neither there nor to be written, nothing is sent for it.
      if (copy === undefined && !toWrite.has(sourceRefId) && !run.secondPassInStore) continue;
      if (insertOnly) {
        asked.set(objectApiName, (asked.get(objectApiName) ?? new Set()).add(newId));
        continue;
      }
      const left = lookups.get(objectApiName) ?? { records: 0, names: new Map() };
      lookups.set(objectApiName, left);
      if (!updated.has(newId)) left.records++;
      updated.add(newId);
      const names = left.names.get(fieldName) ?? new Set<string>();
      left.names.set(fieldName, names);
      if (copy !== undefined) for (const name of stamps.objectsOf([copy])) names.add(name);
    }
    for (const ids of [...asked.values(), ...looked.values()]) lookupsAsked += callsOf(ids.size);
  };

  if (run.secondPassInStore && store) {
    for (const page of store.owedPages(OWED_PAGE)) {
      owe(
        page.flatMap(({ update }) =>
          store.wasPatched(update.newId, update.fieldName) ? [] : [update],
        ),
      );
    }
  }
  const inMemory: PendingFkUpdate[] = run.secondPassInStore ? [] : [...run.pendingFkUpdates];
  const statuses = new Map(
    [...(store?.statusesOwed() ?? [])].map(([name, { count }]) => [name, count]),
  );
  let relations = 0;
  for (const [objectApiName, { records, fieldInfos }] of run.preread) {
    const rows = records.filter((row) => isDoneBefore(config, row));
    if (objectApiName === ACCOUNT_CONTACT_RELATION) {
      relations = records.filter(
        (row) => isDirectRelation(row) && wasWrittenBefore(config, row),
      ).length;
    }
    if (rows.length === 0) continue;
    if (STATUS_LIFECYCLES[objectApiName] !== undefined) {
      // Of the run retried, whose journal owes this one none: those it may have left drafts.
      const drafts = rows.filter(
        (row) => writtenBefore.byTheRunRetried(String(row['Id'])) && row['Status'] !== 'Draft',
      ).length;
      if (drafts > 0) statuses.set(objectApiName, (statuses.get(objectApiName) ?? 0) + drafts);
    }
    const sets = await targetSetsOf(objectApiName);
    // Asked as the write asks, of a target that holds each lookup empty.
    await oweLookupsOfRowsWrittenBefore({
      org: {
        queryRecords: async (_org, soql) => {
          lookupsAsked++;
          return idsOfInList(soql).map((id) => ({ Id: id }));
        },
        targetOrgId: '',
      },
      config: { ...config, dryRun: false },
      graph: run.graph,
      objectApiName,
      rows,
      fieldInfos,
      updatable: sets.ok ? sets.sets.updateable : undefined,
      creatable: sets.ok ? sets.sets.creatable : null,
      owesUntold: (sourceId) => store?.owesUntold(sourceId) === true,
      filledInByNone,
      // Read empty now, as the run reads it: owed as `owedToThePass` owes it.
      owe: (owed) => inMemory.push({ ...owed, leftOwed: true }),
      errors: [],
    });
  }
  owe(inMemory);
  return { statuses, lookups, lookupsAsked, relations, articles: articles() };
}

/**
 * The requests a run that takes one up, or retries one, sends its target to
 * finish what that one left, at most: see the head of this file. None but the
 * calls of its files of a run that follows no other. The reads its files add are counted with them where
 * the run holds them ({@link readsBesideFiles}).
 *
 * @param objects - The objects of the run as its gate is told them: the rows it is to write.
 */
export async function requestsLeftToFinish(
  run: RunTakenUp,
  objects: ForgeWriteBoundary['objects'],
  asked: AskedOfTheRunTakenUp,
): Promise<LeftToFinish> {
  const { stamps, wholeOrg } = asked;
  const calls = madeIn(wholeOrg ? wholeOrg.files : run.fileCalls);
  if (run.config.writtenBefore.size === 0) return { requests: 0, calls };
  const left = await leftByTheRunBefore(run, objects, asked);
  /** The objects it writes rows of: their statuses' lifecycle is read for them, and its clock. */
  const written = new Set(
    objects.flatMap(({ objectApiName, rows, counted }) =>
      (counted?.rows ?? rows.length) > 0 ? [objectApiName] : [],
    ),
  );
  let requests =
    left.lookupsAsked +
    Math.ceil(left.relations / RELATION_READS_PER_STATEMENT) +
    Math.ceil(left.relations / RELATIONS_PER_UPDATE);
  calls.push(...madeIn(Math.ceil(left.relations / RELATIONS_PER_UPDATE)));
  for (const [objectApiName, records] of left.statuses) {
    calls.push(...madeIn(callsOf(records)));
    // Which of its statuses are drafts.
    if (!written.has(objectApiName)) requests++;
    // Which records hold theirs already, then the update.
    requests += await sumOfCalls(
      records,
      async (some) => 2 + (await stamps.readsAroundACall([objectApiName], some)),
    );
  }
  for (const [objectApiName, { records, names }] of left.lookups) {
    const named = [objectApiName, ...[...names.values()].flatMap((of) => [...of])];
    calls.push(...madeIn(callsOf(records)));
    if (wholeOrg) {
      const sent = forgeWritesOf(objectApiName, records, wholeOrg.bulk);
      const around = await stamps.readsAroundACall(named, RECORDS_PER_CALL);
      requests +=
        forgeWriteRequests(objectApiName, records, wholeOrg.bulk) +
        datesReadRequests(sent, Math.ceil(around / 2));
      continue;
    }
    requests += await sumOfCalls(
      records,
      async (some) => 1 + (await stamps.readsAroundACall(named, some)),
    );
  }
  for (const [objectApiName, { asked: looked, toPublish }] of left.articles) {
    // Published one at a time.
    calls.push(...madeIn(toPublish));
    requests +=
      callsOf(looked) + toPublish * (1 + (await stamps.readsAroundACall([objectApiName], 1)));
  }
  if (wholeOrg) {
    // Counted, its files name no record: each may hang on one of the object the most is read above.
    let most = 0;
    for (const objectApiName of run.store?.createdBefore ?? []) {
      most = Math.max(most, await stamps.readsAroundACall([objectApiName], 1));
    }
    requests += most * wholeOrg.files;
    // When the target dated the records of each object it writes no more of.
    requests += (run.store?.countsByObject() ?? []).filter(
      ({ objectApiName, created }) => created > 0 && !written.has(objectApiName),
    ).length;
  }
  const files = run.fileRequests > 0 || (wholeOrg?.files ?? 0) > 0;
  // The target's clock, which the write of rows has counted.
  const alone = written.size === 0 && (requests > 0 || files);
  return { requests: requests + (alone && asked.clock ? CLOCK_READS : 0), calls };
}
