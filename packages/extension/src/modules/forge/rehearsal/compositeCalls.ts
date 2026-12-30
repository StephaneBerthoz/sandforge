import * as z from 'zod';
import {
  canonicalRecordId,
  existingRecordOf,
  saveErrorDetail,
  toSaveOutcome,
  type SaveErrorDetail,
  type SaveOutcome,
} from '../../../core/common/existingRecordMatch.js';
import { ACCOUNT, PERSON_CONTACT_FIELD } from '../../../core/common/platformRecords.js';
import { refusedWithoutARecord } from '../../../core/common/rowsSentAlone.js';
import type { RehearsedRow } from './RehearsalWriter.js';
import { ancestorsOf, type LinkedTo, type RowFamily } from './rehearsalSample.js';

/** Collections requests one composite call may hold. */
export const COLLECTIONS_PER_CALL = 5;

/** Subrequests one composite call may hold, its Collections requests among them. */
export const SUBREQUESTS_PER_CALL = 25;

/** Rows one Collections request creates. */
export const ROWS_PER_COLLECTION = 200;

/**
 * Objects one Collections request may mix: it creates its rows in chunks of
 * one object each, and takes ten chunks at most. Its rows are sorted by
 * object, so each object is one chunk.
 */
export const OBJECTS_PER_COLLECTION = 10;

/** The status code a subrequest answers with when an earlier one failed and the call stopped. */
const PROCESSING_HALTED = 'PROCESSING_HALTED';

/**
 * A field no object has: the forced update sets it, so that it fails even on
 * a record that existed, on top of the id that names none.
 */
const NO_SUCH_FIELD = 'SandForge_Rehearsal_Rollback__c';

/** One Collections request of a call: rows of one level, created together. */
export interface PlannedCollection {
  /** How far its rows are from the rows that name none ({@link RowFamily.levels}). */
  level: number;
  /** Its rows, by `seq`, sorted by object. */
  seqs: number[];
}

/** One composite call: its Collections requests in order, then the update that fails. */
export interface PlannedCall {
  collections: PlannedCollection[];
}

/**
 * One update a call sends after its Collections requests and before the
 * update that rolls it back: the record it updates, and every record its
 * values name, are rows the call creates.
 */
export interface PlannedUpdate {
  /** The update's own place among the run's updates, for its verdict. */
  seq: number;
  objectApiName: string;
  /** The row of the call whose record it updates, by `seq`. */
  rowSeq: number;
  /** What it sets. A placeholder of a row of the call goes as that row's new id. */
  fields: Record<string, unknown>;
  /** The person accounts of the call whose contact a value of it names, by `seq`. */
  contacts?: number[];
}

/**
 * How many updates a call of `collections` Collections requests has room
 * for, beside `reads` reads of the contacts of person accounts.
 */
export function updatesRoomOf(collections: number, reads = 0): number {
  return Math.max(0, SUBREQUESTS_PER_CALL - collections - reads - 1);
}

/**
 * The person accounts whose contact — the one the platform writes with the
 * account — the rows of `seqs` name, each once, in the order first named.
 */
export function contactsNamedIn(
  seqs: Iterable<number>,
  family: Pick<RowFamily, 'personContactsNamed'>,
): number[] {
  const named = new Set<number>();
  for (const seq of seqs) {
    for (const account of family.personContactsNamed?.get(seq) ?? []) named.add(account);
  }
  return [...named];
}

/**
 * One read a call makes of the contact the platform wrote with a person
 * account, once the account is in: what names the contact reads its id from
 * there (`@{contactN.PersonContactId}`), as the run's writer reads it back
 * from the target to link the source's contact to it.
 */
export interface PlannedContactRead {
  /** The person account's row, by `seq`. */
  account: number;
  /**
   * The Collections request it follows, by index: the one that creates the
   * account, or the row the account is linked to; -1, before the first, for
   * an account linked to a record the target holds.
   */
  after: number;
}

/**
 * The reads of the contacts of person accounts a call makes: one for each
 * account whose contact a row of the call, or an update it sends, names,
 * right after the request that creates the account. An account the call
 * cannot place is left out, and what names its contact makes the call's body
 * throw (`compositeBody`).
 *
 * @param linked - What each row refused for a record the target holds stands for.
 */
export function contactReadsOf(
  call: PlannedCall,
  family: Pick<RowFamily, 'personContactsNamed'>,
  updates: ReadonlyArray<Pick<PlannedUpdate, 'contacts'>> = [],
  linked: ReadonlyMap<number, LinkedTo> = new Map(),
): PlannedContactRead[] {
  const collectionOf = new Map<number, number>();
  call.collections.forEach((collection, index) =>
    collection.seqs.forEach((seq) => collectionOf.set(seq, index)),
  );
  const accounts = new Set([
    ...contactsNamedIn(
      call.collections.flatMap((collection) => collection.seqs),
      family,
    ),
    ...updates.flatMap((update) => update.contacts ?? []),
  ]);
  const reads: PlannedContactRead[] = [];
  for (const account of accounts) {
    const own = collectionOf.get(account);
    const standIn = linked.get(account);
    const after =
      own ??
      (standIn === undefined ? undefined : 'id' in standIn ? -1 : collectionOf.get(standIn.seq));
    if (after !== undefined) reads.push({ account, after });
  }
  return reads.sort((a, b) => a.after - b.after || a.account - b.account);
}

/** The calls that judge some rows, and the rows no call can hold with what they need. */
export interface CallPlan {
  calls: PlannedCall[];
  /** By `seq`: rows whose parents are more, or deeper, than one call holds. */
  beyond: number[];
}

/** The Collections requests the rows of one level take, at most 200 rows and ten objects each. */
function collectionsOfLevel(
  level: number,
  seqs: Iterable<number>,
  bySeq: ReadonlyMap<number, RehearsedRow>,
): PlannedCollection[] {
  const rows = [...seqs]
    .flatMap((seq) => {
      const row = bySeq.get(seq);
      return row ? [row] : [];
    })
    .sort((a, b) => a.objectApiName.localeCompare(b.objectApiName) || a.seq - b.seq);
  const collections: PlannedCollection[] = [];
  let current: PlannedCollection | undefined;
  let objects = new Set<string>();
  for (const row of rows) {
    const newObject = !objects.has(row.objectApiName);
    if (
      !current ||
      current.seqs.length >= ROWS_PER_COLLECTION ||
      (newObject && objects.size >= OBJECTS_PER_COLLECTION)
    ) {
      current = { level, seqs: [] };
      objects = new Set();
      collections.push(current);
    }
    current.seqs.push(row.seq);
    objects.add(row.objectApiName);
  }
  return collections;
}

/** The Collections requests a call's rows take, level by level. */
function collectionsOf(
  byLevel: ReadonlyMap<number, ReadonlySet<number>>,
  bySeq: ReadonlyMap<number, RehearsedRow>,
): PlannedCollection[] {
  return [...byLevel.keys()]
    .sort((a, b) => a - b)
    .flatMap((level) => collectionsOfLevel(level, byLevel.get(level) ?? [], bySeq));
}

/**
 * Pack the rows to judge into calls, each row with every row it names in the
 * same call, in an earlier request than its own: the records it needs are
 * created first, in the same transaction, and rolled back with it. A row
 * already in a call as another's parent is judged there. The deepest rows go
 * first, so their parents fill the calls they share.
 *
 * @param toJudge - The rows that still want a verdict.
 */
export function planCalls(toJudge: readonly RehearsedRow[], family: RowFamily): CallPlan {
  const level = (seq: number): number => family.levels.get(seq) ?? 0;
  const order = [...toJudge].sort((a, b) => level(b.seq) - level(a.seq) || a.seq - b.seq);
  const calls: PlannedCall[] = [];
  const beyond: number[] = [];
  const placed = new Set<number>();
  let current = new Map<number, Set<number>>();
  const withFamily = (
    byLevel: ReadonlyMap<number, ReadonlySet<number>>,
    members: readonly number[],
  ): Map<number, Set<number>> => {
    const next = new Map([...byLevel].map(([l, seqs]) => [l, new Set(seqs)]));
    for (const seq of members) {
      const at = next.get(level(seq)) ?? new Set<number>();
      at.add(seq);
      next.set(level(seq), at);
    }
    return next;
  };
  // A read of a person account's contact takes a subrequest of its own.
  const fits = (byLevel: ReadonlyMap<number, ReadonlySet<number>>): boolean => {
    const collections = collectionsOf(byLevel, family.bySeq).length;
    const reads = contactsNamedIn(
      [...byLevel.values()].flatMap((seqs) => [...seqs]),
      family,
    ).length;
    return collections <= COLLECTIONS_PER_CALL && collections + reads < SUBREQUESTS_PER_CALL;
  };
  for (const row of order) {
    if (placed.has(row.seq)) continue;
    const members = [row.seq, ...ancestorsOf(row.seq, family)];
    const alone = withFamily(new Map(), members);
    if (!fits(alone)) {
      beyond.push(row.seq);
      continue;
    }
    const together = withFamily(current, members);
    if (fits(together)) {
      current = together;
    } else {
      calls.push({ collections: collectionsOf(current, family.bySeq) });
      current = alone;
    }
    for (const seq of members) placed.add(seq);
  }
  if (current.size > 0) calls.push({ collections: collectionsOf(current, family.bySeq) });
  return { calls, beyond: beyond.sort((a, b) => a - b) };
}

/** One subrequest of a composite call. */
export interface CompositeSubrequest {
  method: 'POST' | 'PATCH' | 'GET';
  url: string;
  referenceId: string;
  /** What it sends; none for a read. */
  body?: unknown;
  httpHeaders?: Record<string, string>;
}

/** The body of `POST /composite`. */
export interface CompositeRequestBody {
  allOrNone: true;
  /**
   * Run the subrequests in the order sent. Left to the platform, it ran
   * those that name no other first: in a live trap org, the update that
   * rolls the call back ran before two of the call's updates, which were
   * never tried, and its own refusal answered in the place of the first of
   * them. A verdict is read from where a subrequest stands against the one
   * the call stopped at; out of order, that says nothing.
   */
  collateSubrequests: false;
  compositeRequest: CompositeSubrequest[];
}

/** The reference id of a call's `index`-th Collections request. */
function collectionRef(index: number): string {
  return `rows${index}`;
}

/** The reference id of a call's `index`-th update. */
function updateRef(index: number): string {
  return `update${index}`;
}

/** The reference id of the update that ends a call, and fails. */
const ROLLBACK_REF = 'rollback';

/** The reference id of a call's read of the contact of the person account of row `account`. */
function contactRef(account: number): string {
  return `contact${account}`;
}

/** What a call needs to name the contacts of the person accounts it creates. */
export interface CallContacts {
  /** The person account whose contact a value stands for, when it is the placeholder of one. */
  of: (value: unknown) => RehearsedRow | undefined;
  /** The reads the call makes of those contacts ({@link contactReadsOf}). */
  reads: readonly PlannedContactRead[];
}

/**
 * The reference ids of a call's subrequests, in the order sent: each read of
 * a contact right after the request that creates its account (or first, for
 * an account the target holds), each Collections request, then the updates,
 * then the update that rolls the call back.
 */
function subrequestOrder(
  call: PlannedCall,
  updates: number,
  reads: readonly PlannedContactRead[],
): string[] {
  const readsAfter = (index: number): string[] =>
    reads.filter((read) => read.after === index).map((read) => contactRef(read.account));
  return [
    ...readsAfter(-1),
    ...call.collections.flatMap((_, index) => [collectionRef(index), ...readsAfter(index)]),
    ...Array.from({ length: updates }, (_, index) => updateRef(index)),
    ROLLBACK_REF,
  ];
}

/**
 * The composite request of a call, all or none: each Collections request
 * creates its rows one by one (`allOrNone: false` inside, so each row gets
 * its own verdict), a lookup to a row of an earlier request reads that row's
 * new id from its answer (`@{rowsN[i].id}`); then each update the run makes
 * after its inserts of a record the call creates, one subrequest each, its
 * record and the records its values name read the same way; and the call
 * ends on an update of a record that does not exist, which fails. One
 * subrequest failing rolls back every write of the call: either a row or an
 * update is refused and the call stops there, or every write is made and the
 * last update fails on its own. The subrequests run in the order sent
 * ({@link CompositeRequestBody.collateSubrequests}).
 *
 * @param apiPath - The target's REST API path, `/services/data/vXX.X`.
 * @param headers - The headers of a Forge write, sent with each Collections
 *   request and each update, as the run sends them with its updates. Only
 *   there does a subrequest read them: in a trap org, the duplicate header
 *   sent with the composite call alone left an Alert rule refusing a twin
 *   the run would have written, and sent with the Collections request it let
 *   it through (the trap kit's probe 14).
 * @param rowOf - The row a value stands for, when it is a placeholder.
 * @param updates - The updates the call sends after its inserts.
 * @param linked - By `seq`, what a row an earlier call saw refused for a
 *   record the target holds stands for: the id its refusal named, or the row
 *   of an earlier call that holds the value it collided with. A lookup to it
 *   goes as that id, or as that row's new id, as the run's writer links what
 *   hangs from such a row to the record named.
 * @param contacts - The contacts of the person accounts the call creates,
 *   which the platform writes with each: a value that stands for one goes as
 *   the account's `PersonContactId`, read right after the request that
 *   creates the account (`@{contactN.PersonContactId}`). The run's writer
 *   sends no such contact, and links what names it to the one the platform
 *   wrote, read back from the target.
 * @throws When a row or an update names a record the run creates that the
 *   call does not hold, or the call would hold more subrequests than one may.
 */
export function compositeBody(
  call: PlannedCall,
  family: Pick<RowFamily, 'bySeq'>,
  rowOf: (value: unknown) => RehearsedRow | undefined,
  apiPath: string,
  headers: Readonly<Record<string, string>>,
  updates: readonly PlannedUpdate[] = [],
  linked: ReadonlyMap<number, LinkedTo> = new Map(),
  contacts: CallContacts = { of: () => undefined, reads: [] },
): CompositeRequestBody {
  const { reads } = contacts;
  if (updates.length > updatesRoomOf(call.collections.length, reads.length)) {
    throw new Error(
      `A rehearsal call of ${call.collections.length} Collections request(s) has no room for ` +
        `${updates.length} update(s): a call holds ${SUBREQUESTS_PER_CALL} subrequests`,
    );
  }
  const at = new Map<number, string>();
  call.collections.forEach((collection, index) =>
    collection.seqs.forEach((seq, position) =>
      at.set(seq, `@{${collectionRef(index)}[${position}].id}`),
    ),
  );
  /** What a lookup to `parent` goes as: its new id in the call, or what it is linked to. */
  const referenceTo = (parent: RehearsedRow): string | undefined => {
    const own = at.get(parent.seq);
    if (own !== undefined) return own;
    const standIn = linked.get(parent.seq);
    if (standIn === undefined) return undefined;
    return 'id' in standIn ? standIn.id : at.get(standIn.seq);
  };
  const read = new Set(reads.map((r) => r.account));
  /**
   * What a value goes as: a lookup to a row of the call its new id, one to
   * the contact of a person account of the call what the call read of it,
   * anything else itself; undefined when the call holds neither.
   */
  const valueOf = (value: unknown): { sent: unknown } | undefined => {
    const parent = rowOf(value);
    if (parent) {
      const reference = referenceTo(parent);
      return reference === undefined ? undefined : { sent: reference };
    }
    const account = contacts.of(value);
    if (account) {
      return read.has(account.seq)
        ? { sent: `@{${contactRef(account.seq)}.${PERSON_CONTACT_FIELD}}` }
        : undefined;
    }
    return { sent: value };
  };
  const rowsOf = (collection: PlannedCollection): RehearsedRow[] =>
    collection.seqs.map((seq) => {
      const row = family.bySeq.get(seq);
      if (!row) throw new Error(`Row ${seq} is not among the rows the run creates`);
      return row;
    });
  const collectionRequest = (
    collection: PlannedCollection,
    index: number,
  ): CompositeSubrequest => ({
    method: 'POST',
    url: `${apiPath}/composite/sobjects`,
    referenceId: collectionRef(index),
    body: {
      allOrNone: false,
      records: rowsOf(collection).map((row) => {
        const record: Record<string, unknown> = { attributes: { type: row.objectApiName } };
        for (const [field, value] of Object.entries(row.fields)) {
          if (field === 'attributes' || field === 'Id') continue;
          const sent = valueOf(value);
          if (sent === undefined) {
            throw new Error(
              `${row.objectApiName} row ${row.seq} names a record the run creates that its call does not hold`,
            );
          }
          record[field] = sent.sent;
        }
        return record;
      }),
    },
    httpHeaders: { ...headers },
  });
  const contactRead = ({ account }: PlannedContactRead): CompositeSubrequest => {
    const row = family.bySeq.get(account);
    const reference = row ? referenceTo(row) : undefined;
    if (reference === undefined) {
      throw new Error(
        `A read of a person account's contact names an account its call does not hold`,
      );
    }
    return {
      method: 'GET',
      url: `${apiPath}/sobjects/${ACCOUNT}/${reference}?fields=${PERSON_CONTACT_FIELD}`,
      referenceId: contactRef(account),
    };
  };
  const readsAfter = (index: number): CompositeSubrequest[] =>
    reads.filter((r) => r.after === index).map(contactRead);
  const compositeRequest: CompositeSubrequest[] = [
    ...readsAfter(-1),
    ...call.collections.flatMap((collection, index) => [
      collectionRequest(collection, index),
      ...readsAfter(index),
    ]),
  ];
  updates.forEach((update, index) => {
    const record = at.get(update.rowSeq);
    if (record === undefined) {
      throw new Error(
        `An update of ${update.objectApiName} names a record its call does not create`,
      );
    }
    const body: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(update.fields)) {
      if (field === 'attributes' || field === 'Id') continue;
      const sent = valueOf(value);
      if (sent === undefined) {
        throw new Error(
          `An update of ${update.objectApiName} names a record the run creates that its call does not hold`,
        );
      }
      body[field] = sent.sent;
    }
    compositeRequest.push({
      method: 'PATCH',
      url: `${apiPath}/sobjects/${update.objectApiName}/${record}`,
      referenceId: updateRef(index),
      body,
      httpHeaders: { ...headers },
    });
  });
  const first = call.collections[0]?.seqs[0];
  const firstRow = first === undefined ? undefined : family.bySeq.get(first);
  if (!firstRow) throw new Error('A rehearsal call holds no row');
  compositeRequest.push({
    method: 'PATCH',
    url: `${apiPath}/sobjects/${firstRow.objectApiName}/${noSuchRecord(firstRow.placeholderId)}`,
    referenceId: ROLLBACK_REF,
    body: { [NO_SUCH_FIELD]: true },
  });
  return { allOrNone: true, collateSubrequests: false, compositeRequest };
}

/**
 * An id of the object no record holds: its key prefix, then a record number
 * of zero, which no org gives.
 */
function noSuchRecord(placeholder: string): string {
  return canonicalRecordId(`${placeholder.slice(0, 3)}000000000000`) ?? '000000000000000AAA';
}

/** What one Collections request of a call came to. */
export type CollectionAnswer =
  /** Stopped, or its body lost: the call stopped at another subrequest. */
  | { kind: 'halted' }
  /** Each row's verdict, index-aligned with its rows. */
  | { kind: 'rows'; outcomes: SaveOutcome[] }
  /** Refused whole, before any row: each row gets these errors. */
  | { kind: 'refused'; errors: SaveErrorDetail[] };

/** What one update of a call came to. */
export type UpdateAnswer =
  /** Stopped, or its answer lost: the call stopped at another subrequest. */
  | { kind: 'halted' }
  /** Made: the call stopped after it, or failed on its closing update. */
  | { kind: 'saved' }
  /** Refused, with the platform's errors. */
  | { kind: 'refused'; errors: SaveErrorDetail[] };

/** What a composite call came to. */
export type CallAnswer =
  | { kind: 'rolled_back'; collections: CollectionAnswer[]; updates: UpdateAnswer[] }
  /**
   * The closing update did not fail, so the call was committed: the records
   * it created are in the target. `ids` are those its answer names.
   */
  | { kind: 'not_rolled_back'; ids: string[] };

const subresponseSchema = z
  .object({ body: z.unknown(), httpStatusCode: z.number(), referenceId: z.string().optional() })
  .loose();
const compositeAnswerSchema = z.object({ compositeResponse: z.array(subresponseSchema) }).loose();
const errorBodySchema = z.array(
  z.object({ errorCode: z.string().optional(), statusCode: z.string().optional() }).loose(),
);
const saveResultsSchema = z.array(z.object({ success: z.boolean() }).loose());

type Subresponse = z.infer<typeof subresponseSchema>;

/** Whether a subrequest was stopped because another failed: its body is lost. */
function halted(sub: Subresponse): boolean {
  const errors = errorBodySchema.safeParse(sub.body);
  return (
    sub.httpStatusCode >= 400 &&
    errors.success &&
    errors.data.length > 0 &&
    errors.data.every((e) => (e.errorCode ?? e.statusCode) === PROCESSING_HALTED)
  );
}

/**
 * Read a composite call's answer, collection by collection, then update by
 * update.
 *
 * The call stops at the first subrequest that fails. A Collections request
 * one of whose rows was refused answers with every row's verdict; one that
 * passed whole before the stop loses its body, and reads as stopped. An
 * update refused answers with its errors; one made before the stop reads as
 * stopped too. When every write was made, each reads as stopped and the
 * closing update fails on its own: every row and update would have saved. A
 * closing update that did not fail means no subrequest did, and nothing was
 * rolled back.
 *
 * A read of a person account's contact made before the stop reads as
 * stopped too; one the target refused stops the call with no verdict to read
 * past it, and is thrown.
 *
 * @param updates - How many updates the call sent after its Collections requests.
 * @param objectOf - The object of a row, by `seq`: a duplicate rule's match
 *   is kept only when it is of the object written, as the run's writer
 *   keeps it.
 * @param reads - The reads of the contacts of person accounts the call made
 *   ({@link contactReadsOf}).
 * @throws When the answer is not a composite answer of this call, or the
 *   target refused a read of a person account's contact.
 */
export function readCompositeAnswer(
  raw: unknown,
  call: PlannedCall,
  updates = 0,
  objectOf: (seq: number) => string | undefined = () => undefined,
  reads: readonly PlannedContactRead[] = [],
): CallAnswer {
  const parsed = compositeAnswerSchema.safeParse(raw);
  if (!parsed.success)
    throw new Error('The target answered the rehearsal with no composite answer');
  const subs = parsed.data.compositeResponse;
  // The platform lists the subrequests in the order it ran them: one out of
  // the order sent would have its verdict read from another's place.
  const order = subrequestOrder(call, updates, reads);
  const sent = order.length;
  const closing = subs[sent - 1];
  if (subs.length !== sent || !closing) {
    throw new Error(
      `The target answered ${subs.length} subrequests of the ${sent} the rehearsal sent`,
    );
  }
  const misplaced = subs.findIndex(
    (sub, index) => sub.referenceId !== undefined && sub.referenceId !== order[index],
  );
  if (misplaced !== -1) {
    throw new Error(
      `The target ran the rehearsal's subrequests out of the order sent (${String(
        subs[misplaced]?.referenceId,
      )} in place of ${order[misplaced]}): no verdict can be read from it`,
    );
  }
  const subOf = (ref: string): (typeof subs)[number] => subs[order.indexOf(ref)];
  for (const { account } of reads) {
    const sub = subOf(contactRef(account));
    if (sub.httpStatusCode < 400 || halted(sub)) continue;
    const errors = errorBodySchema.safeParse(sub.body);
    const code = errors.success ? (errors.data[0]?.errorCode ?? errors.data[0]?.statusCode) : '';
    throw new Error(
      `The target refused to read back the contact the platform wrote with a person account ` +
        `(status ${sub.httpStatusCode}${code ? `, ${code}` : ''}): no verdict can be read past it`,
    );
  }
  const collections = call.collections.map((collection, index): CollectionAnswer => {
    const sub = subOf(collectionRef(index));
    if (halted(sub)) return { kind: 'halted' };
    const results = saveResultsSchema.safeParse(sub.body);
    if (sub.httpStatusCode < 400 && results.success) {
      if (results.data.length !== collection.seqs.length) {
        throw new Error(
          `The target answered ${results.data.length} rows of the ${collection.seqs.length} a request sent`,
        );
      }
      return {
        kind: 'rows',
        outcomes: results.data.map((result, position) =>
          toSaveOutcome(result, objectOf(collection.seqs[position]) ?? ''),
        ),
      };
    }
    const errors = errorBodySchema.safeParse(sub.body);
    if (sub.httpStatusCode >= 400 && errors.success && errors.data.length > 0) {
      return { kind: 'refused', errors: errors.data.map(saveErrorDetail) };
    }
    throw new Error(
      `The target answered a request of the rehearsal with status ${sub.httpStatusCode}`,
    );
  });
  const updateAnswers = Array.from({ length: updates }, (_, index): UpdateAnswer => {
    const sub = subOf(updateRef(index));
    if (halted(sub)) return { kind: 'halted' };
    if (sub.httpStatusCode < 400) return { kind: 'saved' };
    const errors = errorBodySchema.safeParse(sub.body);
    if (errors.success && errors.data.length > 0) {
      return { kind: 'refused', errors: errors.data.map(saveErrorDetail) };
    }
    throw new Error(
      `The target answered an update of the rehearsal with status ${sub.httpStatusCode}`,
    );
  });
  if (closing.httpStatusCode < 400) {
    return {
      kind: 'not_rolled_back',
      ids: collections.flatMap((answer) =>
        answer.kind === 'rows' ? answer.outcomes.filter((o) => o.success).map((o) => o.id) : [],
      ),
    };
  }
  // Stopped, the closing update says a request before it failed: one that
  // names none would have every row read as created when one was refused.
  if (
    halted(closing) &&
    stopOf(collections) === -1 &&
    !updateAnswers.some((answer) => answer.kind === 'refused')
  ) {
    throw new Error('The target stopped the rehearsal at a request whose answer names no refusal');
  }
  return { kind: 'rolled_back', collections, updates: updateAnswers };
}

/** The request a call stopped at: the first one refused whole or with a row refused; -1 for none. */
function stopOf(answer: readonly CollectionAnswer[]): number {
  return answer.findIndex(
    (collection) =>
      collection.kind === 'refused' ||
      (collection.kind === 'rows' && collection.outcomes.some((o) => !o.success)),
  );
}

/**
 * A row's verdict, from one call. `linkedTo` is set on a row refused only
 * because the target holds it, naming which record: the run's writer links
 * to that record (`existingRecordOf`) and writes what hangs from it under it,
 * so the row is not a refusal that holds back its children. `sentAgainAlone`
 * is set on one a duplicate rule refused without naming the record: the
 * run's writer sends it again on its own, and may link it.
 */
export type RowVerdict =
  | { passed: true }
  | {
      passed: false;
      errors: SaveErrorDetail[];
      linkedTo?: string;
      /** Refused for a record the target holds, by a refusal that names none: see `foundByTheirKey`. */
      heldUnnamed?: true;
      sentAgainAlone?: true;
    };

/**
 * Each row's verdict from a call's answer: every row of the requests before
 * the one the call stopped at was created; the rows of that one have their
 * own verdict; the rows after it were never tried, and get none.
 *
 * A row refused because the target holds it, by a refusal that names that
 * record, is read with the rule the run's writer links by
 * (`existingRecordOf`, any language the message is in), and its verdict
 * names the record.
 *
 * @param keyPrefixOf - The target's key prefix of a row's object, by `seq`:
 *   a record named that is of another object is not linked to.
 */
export function verdictsOf(
  call: PlannedCall,
  answer: CollectionAnswer[],
  keyPrefixOf: (seq: number) => string | null | undefined = () => undefined,
): Map<number, RowVerdict> {
  const verdicts = new Map<number, RowVerdict>();
  const stop = stopOf(answer);
  call.collections.forEach((collection, index) => {
    if (stop !== -1 && index > stop) return;
    const own = answer[index];
    collection.seqs.forEach((seq, position) => {
      if (own.kind === 'refused') {
        verdicts.set(seq, { passed: false, errors: own.errors });
        return;
      }
      const outcome = own.kind === 'rows' ? own.outcomes[position] : undefined;
      if (!outcome || outcome.success) {
        verdicts.set(seq, { passed: true });
        return;
      }
      const existing = existingRecordOf(outcome, keyPrefixOf(seq));
      verdicts.set(seq, {
        passed: false,
        errors: outcome.errorDetails ?? [],
        ...(existing.kind === 'linked' ? { linkedTo: existing.id } : {}),
        ...(existing.kind === 'unidentified' ? { heldUnnamed: true as const } : {}),
        ...(refusedWithoutARecord(outcome) ? { sentAgainAlone: true as const } : {}),
      });
    });
  });
  return verdicts;
}

/**
 * Each update's verdict from a call's answer, by its `seq`: none when the
 * call stopped at a Collections request, before any update was tried; every
 * update before the one refused was made; that one has its errors; those
 * after it were never tried, and get none.
 */
export function updateVerdictsOf(
  updates: readonly PlannedUpdate[],
  answer: Extract<CallAnswer, { kind: 'rolled_back' }>,
): Map<number, RowVerdict> {
  const verdicts = new Map<number, RowVerdict>();
  if (stopOf(answer.collections) !== -1) return verdicts;
  for (const [index, update] of updates.entries()) {
    const own = answer.updates[index];
    if (own?.kind === 'refused') {
      verdicts.set(update.seq, { passed: false, errors: own.errors });
      break;
    }
    verdicts.set(update.seq, { passed: true });
  }
  return verdicts;
}
