/**
 * What a part that takes a clone up, or a retry of one, sends its target to
 * finish what the run before it left, for its gate to count: the statuses its
 * drafts are owed, the orders set back to a draft for the products they were
 * refused, the lookups nothing filled in, the relations gone over again, the
 * articles still drafts, and, around each of these writes as around those of
 * its files, the reads of how the org dates the records of that run
 * (`resumeStamps.ts`).
 *
 * None of it is a row to write, and rows alone were priced: a clone taken up
 * with two files and two statuses left said 94 requests and sent 114. Of a
 * run read page by page, whose gate holds no row, it is told from how many of
 * the rows it reads again that run wrote: retried for one case refused, a
 * clone of 3,000 contacts said 2 requests and sent 47.
 */
import type { ForgeGraph } from '@sandforge/shared';
import { isDirectRelation } from '../../core/common/directRelations.js';
import {
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  idsOfInList,
  isPersonAccountRow,
  PERSON_CONTACT_FIELD,
  STATUS_LIFECYCLES,
  STATUS_NEEDS_CHILDREN,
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
import { lookupsLookedAtAgain, oweLookupsOfRowsWrittenBefore } from './stages/LookupsOwedAgain.js';
import type { LookupsOwedAgain } from './stages/LookupsOwedAgain.js';
import type { SettledTargetFieldSets } from './stages/RecordCleaner.js';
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
  /** The records the updates go to, those each pass sends together apart. */
  records: number[];
  /** Per lookup, the objects of the records of that run it names. */
  names: Map<string, Set<string>>;
}

/** What the run before left this one to finish, and what is asked of the target for it. */
interface LeftBehind {
  /** Per object, the records written as drafts, still owed their status. */
  statuses: ReadonlyMap<string, number>;
  /** Per object, the calls that ask which are past Draft, then set those back to one, rows to go in under them. */
  draftsAgain: ReadonlyMap<string, number>;
  lookups: ReadonlyMap<string, LookupsLeft>;
  /** The statements that ask how the target holds what that run wrote: its lookups, its drafts, the accounts of its contacts. */
  asked: number;
  /** The statements that find the relations gone over again, and the updates that may give them what they lack. */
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
    | 'owesUntold'
    | 'wasFoundAfterStop'
    | 'foundSinceTheStop'
    | 'earlierRecordsOf'
    | 'countsByObject'
    | 'createdBefore'
  >;
  remapper: { get(sourceId: string): string | undefined };
  /** The rows read of each object, those of the run before among them; none of a run read page by page. */
  preread: ReadonlyMap<
    string,
    { records: readonly Record<string, unknown>[]; fieldInfos: FieldInfo[] }
  >;
  /** Of a run read page by page, the rows it is to read of each object. */
  counted: ReadonlyMap<string, number>;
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
  /** The fields of an object of the source, as the run holds them. */
  fieldsOf: (objectApiName: string) => Promise<LookupsOwedAgain['fieldInfos']>;
  targetSetsOf: (objectApiName: string) => Promise<SettledTargetFieldSets>;
  filledInByNone: LookupsOwedAgain['filledInByNone'];
  articles: () => ArticlesLookedAt;
  /** Whether the run keeps the target's clock (`journalClock`). */
  clock: boolean;
  /** The requests that read what the copies of that run are named (`namesAlreadyWritten`). */
  names: () => Promise<number>;
  /** The rows a run read page by page reads and writes at a time; absent, as the org gives them. */
  rowsAPage?: number;
  /** The lookups its second pass reads from the journal at a time. */
  owedAPage: number;
  wholeOrg?: WholeOrgSent;
}

/** Rows a page of the org's holds, at most. */
const ROWS_OF_AN_ORG_PAGE = 2_000;

/**
 * The statements that name `rows` of the `read` rows of an object, two hundred
 * each, asked a page of it at a time: a page asks for its own alone.
 */
function statementsByPage(rows: number, read: number, rowsAPage?: number): number {
  if (rows <= 0) return 0;
  const pages = Math.ceil(Math.max(rows, read) / (rowsAPage ?? ROWS_OF_AN_ORG_PAGE));
  const most = callsOf(rows) + pages - 1;
  return rowsAPage === undefined ? most : Math.min(most, pages * callsOf(rowsAPage));
}

/** `records` owed `lookups` each, as the pages of the journal hold them: in one go of a run that holds them. */
function byPageOfTheJournal(records: number, lookups: number, owedAPage?: number): number[] {
  if (owedAPage === undefined || records <= 1) return [records];
  const most = Math.max(1, Math.floor(owedAPage / lookups));
  const parts = Array.from({ length: Math.ceil(records / most) }, (_, at) =>
    Math.min(most, records - at * most),
  );
  // One page more: the first begins where the lookups before them end.
  return [...parts, 1];
}

type ObjectAtTheGate = ForgeWriteBoundary['objects'][number];

/** The rows a run is to write of an object, those that may be added to them counted in. */
const mayWrite = ({ rows, counted, mayAdd = 0 }: ObjectAtTheGate): number =>
  (counted?.rows ?? rows.length) + mayAdd;

/** Whether the run gives rows of an object a record of the target: written, or linked to one it finds there. */
const givesRecords = (object: ObjectAtTheGate): boolean => {
  const { byThePlatform = 0, linkedToTarget = 0, linkedByValue } = object.leftOut ?? {};
  return mayWrite(object) + byThePlatform + linkedToTarget + (linkedByValue?.rows ?? 0) > 0;
};

/**
 * Per object, the records the run retried wrote that rows are about to go
 * under and that take none past Draft, and the object of these rows: each is
 * asked for its status, set back to a draft, and given its status again.
 */
function draftsToBeAgain(
  { config: { writtenBefore }, store }: RunTakenUp,
  objects: ForgeWriteBoundary['objects'],
): Array<{ objectApiName: string; under: string; records: number }> {
  if (!writtenBefore.ofARunRetried) return [];
  const of = (name: string) => objects.find(({ objectApiName }) => objectApiName === name);
  return Object.entries(STATUS_NEEDS_CHILDREN).flatMap(([objectApiName, child]) => {
    const under = of(child.object);
    if (!under) return [];
    const named = under.counted
      ? Math.min(
          mayWrite(under),
          of(objectApiName)?.leftOut?.writtenBefore ||
            store?.earlierRecordsOf(objectApiName) ||
            Number.POSITIVE_INFINITY,
        )
      : new Set(
          under.rows
            .map((row) => String(row[child.lookup]))
            .filter((sourceId) => writtenBefore.byTheRunRetried(sourceId)),
        ).size;
    return named > 0 ? [{ objectApiName, under: child.object, records: named }] : [];
  });
}

/** What the run before left, as far as what is in hand tells: its rows, or how many they are. */
async function leftByTheRunBefore(
  run: RunTakenUp,
  objects: ForgeWriteBoundary['objects'],
  asks: AskedOfTheRunTakenUp,
): Promise<LeftBehind> {
  const { stamps, fieldsOf, targetSetsOf, filledInByNone, articles, rowsAPage, owedAPage } = asks;
  const { config, store, remapper } = run;
  const { writtenBefore } = config;
  /** The object each row to write is of, by its source id. */
  const toWrite = new Map<unknown, string>(
    objects.flatMap(({ objectApiName, rows }) => rows.map((row) => [row['Id'], objectApiName])),
  );
  const lookups = new Map<string, LookupsLeft>();
  let asked = 0;
  const leftOf = (objectApiName: string): LookupsLeft => {
    const left = lookups.get(objectApiName) ?? { records: [], names: new Map() };
    lookups.set(objectApiName, left);
    return left;
  };
  const namesOf = (left: LookupsLeft, fieldName: string): Set<string> => {
    const names = left.names.get(fieldName) ?? new Set<string>();
    left.names.set(fieldName, names);
    return names;
  };
  /** The statements that name `rows` rows of an object: a page of it at a time where the run holds none. */
  const statements = (objectApiName: string, rows: number): number =>
    run.preread.has(objectApiName)
      ? callsOf(rows)
      : statementsByPage(rows, run.counted.get(objectApiName) ?? rows, rowsAPage);
  /** Take in lookups owed that one pass sends, those one update of a record sends together counted once. */
  const owe = (owed: readonly PendingFkUpdate[]): void => {
    const updated = new Map<string, Set<string>>();
    const onlyInserted = new Map<string, Set<string>>();
    const add = (to: Map<string, Set<string>>, objectApiName: string, id: string): void => {
      to.set(objectApiName, (to.get(objectApiName) ?? new Set()).add(id));
    };
    for (const { objectApiName, newId, fieldName, sourceRefId, insertOnly } of owed) {
      const copy = remapper.get(sourceRefId);
      // Its record neither there nor to be written, nothing is sent for it.
      if (copy === undefined && !toWrite.has(sourceRefId) && !run.secondPassInStore) continue;
      if (insertOnly) {
        add(onlyInserted, objectApiName, newId);
        continue;
      }
      add(updated, objectApiName, newId);
      const names = namesOf(leftOf(objectApiName), fieldName);
      if (copy !== undefined) for (const name of stamps.objectsOf([copy])) names.add(name);
    }
    for (const [objectApiName, ids] of updated) leftOf(objectApiName).records.push(ids.size);
    // Someone may have set one since: the pass looks before each call (`fillWhereLeft`).
    for (const ids of [...onlyInserted.values(), ...updated.values()]) asked += callsOf(ids.size);
  };

  if (run.secondPassInStore && store) {
    for (const page of store.owedPages(owedAPage)) {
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
  const oweStatuses = (objectApiName: string, count: number): void => {
    if (count > 0) statuses.set(objectApiName, (statuses.get(objectApiName) ?? 0) + count);
  };
  let relations = 0;
  /** The relations of contacts with their accounts about to be written, or gone over again: their contact's account is asked first. */
  const relationsOf = (again: number): void => {
    relations = statements(ACCOUNT_CONTACT_RELATION, again);
    const object = objects.find((one) => one.objectApiName === ACCOUNT_CONTACT_RELATION);
    asked +=
      relations + statements(ACCOUNT_CONTACT_RELATION, object === undefined ? 0 : mayWrite(object));
  };
  /** The person accounts whose contact, which Salesforce writes with them, is still to be found. */
  const contactsOfPersons = (persons: number): void => {
    if (persons > 0) asked += 1 + statements(ACCOUNT, persons);
  };

  for (const [objectApiName, { records, fieldInfos }] of run.preread) {
    const rows = records.filter((row) => isDoneBefore(config, row));
    if (objectApiName === ACCOUNT_CONTACT_RELATION) {
      relationsOf(
        records.filter((row) => isDirectRelation(row) && wasWrittenBefore(config, row)).length,
      );
    }
    if (rows.length === 0) continue;
    if (objectApiName === ACCOUNT) {
      const lacking = rows.filter(
        (row) =>
          isPersonAccountRow(row) && remapper.get(String(row[PERSON_CONTACT_FIELD])) === undefined,
      );
      contactsOfPersons(lacking.length);
    }
    if (STATUS_LIFECYCLES[objectApiName] !== undefined) {
      // Those it may have left drafts, whose status its journal owes none: of
      // the run retried, and found in the target after the run stopped.
      const drafts = rows.filter((row) => {
        const id = String(row['Id']);
        return (
          row['Status'] !== 'Draft' &&
          (writtenBefore.byTheRunRetried(id) || store?.wasFoundAfterStop(id) === true)
        );
      });
      oweStatuses(objectApiName, drafts.length);
    }
    const sets = await targetSetsOf(objectApiName);
    // Asked as the write asks, of a target that holds each lookup empty.
    await oweLookupsOfRowsWrittenBefore({
      org: {
        queryRecords: async (_org, soql) => {
          asked++;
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
      owe: (owed) => inMemory.push(owed),
      errors: [],
    });
  }
  // Held in memory, each goes once its record is in: after the write of the
  // object it is of, or at the first of them; the last pass has the rest.
  const passes = new Map<string | undefined, PendingFkUpdate[]>();
  for (const owed of inMemory) {
    const there = remapper.get(owed.sourceRefId) !== undefined;
    const after = owed.insertOnly ? undefined : there ? '' : toWrite.get(owed.sourceRefId);
    const together = passes.get(after);
    if (together) together.push(owed);
    else passes.set(after, [owed]);
  }
  for (const together of passes.values()) owe(together);

  // Read page by page, the rows written before are counted and none is in hand:
  // each may be a draft, and hold empty a lookup that can be filled in now.
  const given = new Set(objects.filter(givesRecords).map(({ objectApiName }) => objectApiName));
  const found = store?.foundSinceTheStop ?? { rows: 0, untold: 0 };
  for (const { objectApiName, counted, leftOut } of objects) {
    if (!counted) continue;
    const again = leftOut?.writtenBefore ?? 0;
    if (objectApiName === ACCOUNT_CONTACT_RELATION) relationsOf(again);
    if (again === 0) continue;
    const fieldInfos = await fieldsOf(objectApiName);
    if (objectApiName === ACCOUNT && fieldInfos.some(({ name }) => name === 'IsPersonAccount')) {
      contactsOfPersons(again);
    }
    if (STATUS_LIFECYCLES[objectApiName] !== undefined) {
      const drafts = writtenBefore.ofARunRetried ? again : Math.min(again, found.rows);
      oweStatuses(objectApiName, drafts);
      // Counted by two hundred with those it is given back, asked a page at a time.
      asked += statements(objectApiName, drafts) - callsOf(drafts);
    }
    const sets = await targetSetsOf(objectApiName);
    const rename = config.fieldMappings[objectApiName] ?? {};
    const mayLack = lookupsLookedAtAgain({
      config,
      graph: run.graph,
      objectApiName,
      fieldInfos,
      updatable: sets.ok ? sets.sets.updateable : undefined,
      creatable: sets.ok ? sets.sets.creatable : null,
    })
      .map((lookup) => ({ ...lookup, fieldName: rename[lookup.field.name] ?? lookup.field.name }))
      .filter(({ fieldName }) => {
        const owed = { objectApiName, newId: '', sourceId: undefined, fieldName, sourceRefId: '' };
        return !filledInByNone(owed);
      });
    if (mayLack.length === 0) continue;
    // Which are empty, where the run retried may not have filled in each; and those of a run gone, to be said.
    const mayBeEmpty = writtenBefore.ofARunRetried && writtenBefore.lookupsMayBeEmpty;
    if (mayBeEmpty) asked += statements(objectApiName, again);
    if (writtenBefore.someOfARunGone) asked += statements(objectApiName, again);
    const untold = Math.min(again, found.untold);
    const owed = mayLack.filter(
      ({ names }) => mayBeEmpty || untold > 0 || names.some((name) => given.has(name)),
    );
    if (owed.length === 0) continue;
    const records = owed.some(({ names }) => mayBeEmpty || names.some((name) => given.has(name)))
      ? again
      : untold;
    const parts = byPageOfTheJournal(
      records,
      owed.length,
      run.secondPassInStore ? owedAPage : undefined,
    );
    const looks = parts.reduce((sum, part) => sum + callsOf(part), 0);
    // Which of those only an insert sets the platform filled in, asked apart.
    if (owed.some(({ insertOnly }) => insertOnly)) asked += looks;
    const filledIn = owed.filter(({ insertOnly }) => !insertOnly);
    if (filledIn.length === 0) continue;
    // Someone may have set one since: the pass looks before each call.
    asked += looks;
    const left = leftOf(objectApiName);
    left.records.push(...parts);
    for (const { fieldName, names } of filledIn) {
      for (const name of names) namesOf(left, fieldName).add(name);
    }
  }

  const draftsAgain = new Map<string, number>();
  for (const { objectApiName, under, records } of draftsToBeAgain(run, objects)) {
    draftsAgain.set(objectApiName, statements(under, records));
    // Given back with the statuses still owed, once their rows are in.
    statuses.set(objectApiName, Math.max(statuses.get(objectApiName) ?? 0, records));
  }
  return { statuses, draftsAgain, lookups, asked, relations, articles: articles() };
}

/**
 * The requests a run that takes one up, or retries one, sends its target to
 * finish what that one left, at most: see the head of this file. None but the
 * calls of its files of a run that follows no other. The reads its files add
 * are counted with them where the run holds them ({@link readsBesideFiles}).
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
  // Which statuses are drafts, of each object that has some: read of one it writes nothing of too.
  const lifecycles = new Set(
    [...objects.map(({ objectApiName }) => objectApiName), ...left.statuses.keys()].filter(
      (name) => STATUS_LIFECYCLES[name] !== undefined && !written.has(name),
    ),
  );
  let requests =
    left.asked +
    2 * left.relations +
    lifecycles.size +
    // The clock its updates are dated by, read apart from the one it keeps.
    (left.lookups.size + left.statuses.size + left.draftsAgain.size > 0 && asked.clock ? 1 : 0) +
    (await asked.names());
  calls.push(...madeIn(left.relations));
  for (const [objectApiName, records] of left.statuses) {
    calls.push(...madeIn(callsOf(records)));
    // Which records hold theirs already, whether each is still a draft right before the call, then the update.
    requests += await sumOfCalls(
      records,
      async (some) => 3 + (await stamps.readsAroundACall([objectApiName], some)),
    );
  }
  for (const [objectApiName, made] of left.draftsAgain) {
    calls.push(...madeIn(made));
    // Which are past Draft, whether each still is right before the call, then the update that sets them back.
    requests += made * (3 + (await stamps.readsAroundACall([objectApiName], RECORDS_PER_CALL)));
  }
  for (const [objectApiName, { records, names }] of left.lookups) {
    const named = [objectApiName, ...[...names.values()].flatMap((of) => [...of])];
    for (const together of records) {
      calls.push(...madeIn(callsOf(together)));
      if (wholeOrg) {
        const sent = forgeWritesOf(objectApiName, together, wholeOrg.bulk);
        const around = await stamps.readsAroundACall(named, RECORDS_PER_CALL);
        requests +=
          forgeWriteRequests(objectApiName, together, wholeOrg.bulk) +
          datesReadRequests(sent, Math.ceil(around / 2));
        continue;
      }
      requests += await sumOfCalls(
        together,
        async (some) => 1 + (await stamps.readsAroundACall(named, some)),
      );
    }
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
