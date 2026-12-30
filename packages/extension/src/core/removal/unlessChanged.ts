/**
 * Deletes that leave in the org the records someone changed since they were
 * read: what a pass deletes goes through it.
 *
 * A pass reads its records, says which go, then deletes them 200 at a time,
 * children before their parents, for seconds or for minutes. What someone
 * changed meanwhile was deleted with the rest, and nothing said it. A DELETE
 * takes no date the org would hold it to, as an update does
 * (`updateUnlessChanged`): sent with one, it answers 500 and deletes nothing.
 * So the records of each call are read again right before it goes, and those
 * someone changed since stay, each answered as the connection answers one
 * changed between two sends of its call ({@link CHANGED_SINCE_SENT}). What is
 * changed between that read and the delete still goes: a second or two over
 * REST, as long as the job takes to reach the record in a Bulk API job.
 *
 * Not every new date is a colleague's change. The deletes of the pass date
 * anew what they go under — an account whose contact goes, a roll-up — as the
 * pass's own user, and an org's automation reacts as one of the platform's.
 * So a change by the pass's own user is someone's, in another tab, only when
 * the org dates it before the pass first wrote: later, nothing tells the two
 * apart, and the record goes. One by a user the platform works as is nobody's.
 * An object that dates its records and names nobody is read as the pass's own
 * user is; one that dates nothing goes as it is.
 *
 * One request for each call of 200 records, which the reads that keep the
 * dates of other runs' records share ({@link PassRead.alongside}). The
 * records of a job are too many to be read by their ids: what changed in the
 * object since is read instead, 2,000 records a request. A call whose records
 * cannot be read is not sent, and says why ({@link NOT_LOOKED_AT}); a session
 * that ended, or the org's request limit reached, ends it as its delete would.
 */

import type { Connection, DmlOptions } from 'jsforce';
import { CHANGED_SINCE_SENT, NOT_LOOKED_AT } from '../common/changedSinceSent.js';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { isAuthError } from '../common/isAuthError.js';
import { ORG_SECOND_MS, OrgClock, secondOf, type TellsTime } from '../common/orgClock.js';
import { assertSoqlIdentifier } from '../common/soqlValidator.js';
import { whatTheWriteLeft } from '../common/thrownWrite.js';
import { refused } from '../connection/changedSince.js';
import { NOTHING_TO_READ } from '../connection/seenInTheOrg.js';
import { takesChanged, wentBefore } from '../engine/sameSentTwice.js';
import {
  readRecordsById,
  RECORDS_PER_CALL,
  type OrgSession,
} from '../../modules/dataops/RecordRemoval.js';
import { PLATFORM_USER_TYPES } from '../../modules/forge/changedWhileWriting.js';
import type { ChangeOfARecord } from './changedBetweenJobs.js';
import type { BulkDeleteAnswer, DeletionOrg } from './deleteRecords.js';

/** What is said of a record its delete left, someone having changed it since it was read. */
export const LEFT_AS_CHANGED =
  'Someone changed this record in the org after it was read, before its delete went: it was not ' +
  'deleted. Look at what changed, and delete it if it is to go.';

/** What is said, before why, of a record left as the org did not say whether someone changed it. */
const UNREAD =
  'Not deleted: just before its delete, the org did not say whether someone had changed it since ' +
  'it was read. Run the same again. The org said: ';

/** The same of one dated anew, by the user its delete is made as maybe. */
const BY_WHOM_UNREAD =
  'Not deleted: just before its delete, the org dated this record later than it was read, and did ' +
  'not say who it deletes as, to tell a change of someone from its own. Run the same again. The ' +
  'org said: ';

/** The links of files to records: the org dates neither their change nor their removal. */
const UNDATED = 'ContentDocumentLink';

/** Records past which what changed is read by its date, not each record by its id. */
const READ_BY_DATE_FROM = 2_000;
/** Rows one read by date answers. */
const CHANGES_READ = 2_000;
/** Reads by id sent at once. */
const READS_AT_ONCE = 4;
/** How much earlier than the pass's first read a read by date begins: the clocks are known to within a call. */
const DATED_FROM_MARGIN_MS = 10_000;
/** The same where the org does not say its clock. */
const CLOCK_UNREAD_MARGIN_MS = 5 * 60_000;
/** Further before the pass than any clock is wrong: a record dated so is not changed since. */
const LONG_BEFORE_MS = 24 * 60 * 60_000;

/** Requests the look at the records of a job takes beside its reads: the org's clock, and who its user is. */
export const LOOK_AT_JOBS_REQUESTS = 2;

/**
 * The reads before the delete of `records` of one object, in a call or in a
 * job: by their ids, or by the date of their change, a page unless more of
 * the object changed meanwhile than it holds.
 */
export function readsBefore(records: number): number {
  return records > READ_BY_DATE_FROM ? 1 : Math.ceil(records / RECORDS_PER_CALL);
}

/** What dates a change and names who made it, as far as an object keeps them. */
const DATED_BY: ReadonlyArray<readonly string[]> = [
  ['LastModifiedDate', 'LastModifiedById'],
  ['LastModifiedDate'],
  ['SystemModstamp'],
];
const BY_NOBODY: ReadonlyArray<readonly string[]> = DATED_BY.slice(2);

/** A jsforce connection, as far as it tells the org's clock and who it is signed in as. */
interface ToldBySoap {
  soap: {
    getServerTimestamp(): Promise<{ timestamp: string }>;
    getUserInfo(): Promise<{ userId: string }>;
  };
}

/** What a look asks of a jsforce connection beside its reads: the org's clock, and the user it deletes as. */
export function whenAndWho(conn: ToldBySoap): Required<Pick<LookedAtOrg, 'serverTime' | 'userId'>> {
  return {
    serverTime: async () => (await conn.soap.getServerTimestamp()).timestamp,
    userId: async () => (await conn.soap.getUserInfo()).userId,
  };
}

/** An org whose deletes are looked at first. */
export interface LookedAtOrg extends Pick<OrgSession, 'query' | 'destroy'>, TellsTime {
  /** The user the deletes are made as: one that does not say has no change taken for its own. */
  userId?(): Promise<string>;
  bulkDestroy?: DeletionOrg['bulkDestroy'];
  bulkHardDestroy?: DeletionOrg['bulkHardDestroy'];
}

/** What a pass knows of the records it deletes. */
export interface PassRead {
  /** When it began to read them, on this machine's clock. */
  readonly from: number;
  /** Set when {@link from} is a date the org gave: compared with its own as it is. */
  readonly onTheOrgsClock?: true;
  /**
   * The date the org gave a record as the pass read it, by the first fifteen
   * characters of its id: any later one is a change. Where the pass kept
   * none, a change is one the org dates since {@link from}.
   */
  readonly dated?: (key: string) => number | undefined;
  /** The column those dates were read from, by object: a later one is told by the same alone. */
  readonly datedBy?: (objectApiName: string) => string | undefined;
  /** When the pass first asked the org to write anything, on this machine's clock, by another call than those looked at. */
  readonly wroteFrom?: () => number | undefined;
  /** Whether a change is the org's own answer to the run whose records these are. */
  readonly itsOwn?: (objectApiName: string, key: string, change: ChangeOfARecord) => boolean;
  /** The org's clock, when the pass has read it already. */
  readonly clock?: OrgClock;
  /** What else a delete reads of its records right before it goes, read with their dates. */
  readonly alongside?: {
    fieldsOf(objectApiName: string): Promise<readonly string[]>;
    took(objectApiName: string, rows: ReadonlyArray<Record<string, unknown>>): void;
  };
}

/** What is known of records written a moment ago as the pass's own user: whatever another person changed of them is new. */
export const JUST_WRITTEN: PassRead = { from: 0, onTheOrgsClock: true };

/** A record no delete takes, and what its row is answered with. */
export interface Staying {
  readonly code: string;
  readonly reason: string;
  /** What was changed, of a record someone changed. */
  readonly change?: ChangeOfARecord;
}

/** Reads, before each delete of a pass, who changed its records since the pass read them. */
export interface LookBefore {
  /**
   * Of the records `ids` of a delete about to go, those that stay, by id. One
   * the org does not tell of stays too; a session that ended, or the org's
   * request limit reached, is thrown.
   */
  staying(objectApiName: string, ids: readonly string[]): Promise<ReadonlyMap<string, Staying>>;
  /** Told that a delete goes: what its own user changes from then on may be of its making. */
  sending(): void;
}

const keyOf = (id: unknown): string => String(id).slice(0, 15);

/** Whether the org said it has no such column or object to read. */
function nothingToRead(err: unknown): boolean {
  const { errorCode, name } = (err ?? {}) as { errorCode?: unknown; name?: unknown };
  return NOTHING_TO_READ.has(errorCode ?? name);
}

/** Whether a delete sent now would meet the same end as a read refused so: its caller expects it said by the delete. */
function endsThePass(err: unknown): boolean {
  return isAuthError(err) || whatTheWriteLeft(err) === 'request-limit';
}

/** A record's change as a read tells it, before whose it is is known. */
interface Redated extends ChangeOfARecord {
  key: string;
  /** Whether the pass kept the date it had: what its own user did is told by it alone. */
  known: boolean;
}

/** Who the pass deletes as: its key, unless the org does not say, or why it did not. */
interface Itself {
  key?: string;
  untold?: string;
}

/** Of a record dated anew, what someone changed, or why it is not known whose the change is. */
type Theirs = { change: ChangeOfARecord } | { untold: string };

/** Reads the records of each delete before it goes, for one pass over one org. */
class LooksFirst implements LookBefore {
  private readonly clock: OrgClock;
  /** What each object is dated by, once read: none for one that dates nothing. */
  private readonly datedBy = new Map<string, readonly string[]>();
  /** Whether each user is one the platform works as, by key. */
  private readonly platform = new Map<string, boolean>();
  /** The user of the pass, by key, once the org said it, or that it has none to say. */
  private user: Itself | undefined;
  /** When the first delete looked at went, on this machine's clock. */
  private sentFrom: number | undefined;
  /** The changes found of the records of jobs the org took none of, by key: those records go over REST next. */
  private readonly found = new Map<string, ChangeOfARecord>();
  /** The requests its reads took. */
  requests = 0;

  constructor(
    private readonly org: Omit<LookedAtOrg, 'destroy'>,
    private readonly read: PassRead,
  ) {
    this.clock = read.clock ?? new OrgClock(org);
  }

  /** A delete goes: what its own user changes from now on may be of its making. */
  sending(): void {
    this.sentFrom ??= Date.now();
  }

  /** Keep what someone changed of the records of `left`, of a job the org took nothing of. */
  keep(left: ReadonlyMap<string, Staying>): void {
    for (const [id, { change }] of left) if (change) this.found.set(keyOf(id), change);
  }

  async staying(
    objectApiName: string,
    ids: readonly string[],
  ): Promise<ReadonlyMap<string, Staying>> {
    const staying = new Map<string, Staying>();
    try {
      const changed = wentBefore() ? this.foundBefore(ids) : await this.changed(objectApiName, ids);
      for (const id of ids) {
        const theirs = changed.get(keyOf(id));
        if (theirs === undefined) continue;
        staying.set(
          id,
          'untold' in theirs
            ? { code: NOT_LOOKED_AT, reason: `${BY_WHOM_UNREAD}${theirs.untold}` }
            : { code: CHANGED_SINCE_SENT, reason: LEFT_AS_CHANGED, ...theirs },
        );
      }
    } catch (err: unknown) {
      if (endsThePass(err)) throw err;
      const reason = `${UNREAD}${extractErrorMessage(err)}`;
      for (const id of ids) staying.set(id, { code: NOT_LOOKED_AT, reason });
    }
    return staying;
  }

  /** Of the records `ids`, those found changed before, in a job the org took nothing of. */
  private foundBefore(ids: readonly string[]): ReadonlyMap<string, Theirs> {
    if (this.found.size === 0 || takesChanged()) return new Map();
    return new Map(
      ids.flatMap((id) => {
        const change = this.found.get(keyOf(id));
        return change ? [[keyOf(id), { change }] as const] : [];
      }),
    );
  }

  private query: OrgSession['query'] = (soql) => {
    this.requests++;
    return this.org.query(soql);
  };

  /**
   * Of the records `ids`, those someone changed since the pass read them, by
   * key, and those dated anew by whom is not known.
   *
   * @throws When the org does not answer: nothing is known of them.
   */
  private async changed(
    objectApiName: string,
    ids: readonly string[],
  ): Promise<ReadonlyMap<string, Theirs>> {
    const changed = new Map<string, Theirs>();
    if (ids.length === 0 || objectApiName === UNDATED || takesChanged()) return changed;
    const redated: Redated[] = [];
    for (const row of await this.rowsOf(objectApiName, ids)) {
      const at = Date.parse(String(row.LastModifiedDate ?? row.SystemModstamp));
      const key = keyOf(row.Id);
      const was = this.read.dated?.(key);
      const known = was !== undefined && Number.isFinite(was);
      if (!(known ? at > was : await this.sinceRead(at))) continue;
      const by = typeof row.LastModifiedById === 'string' ? row.LastModifiedById : undefined;
      redated.push({ key, at, known, ...(by === undefined ? {} : { by }) });
    }
    if (redated.length === 0) return changed;
    const itself = await this.itself();
    await this.askWhoThePlatformIs(redated, itself);
    for (const { key, known, ...change } of redated) {
      const theirs = await this.theirs(objectApiName, key, change, known, itself);
      if (theirs) changed.set(key, theirs);
    }
    return changed;
  }

  /** Whether the org dated a record, whose date the pass did not keep, since it began to read. */
  private async sinceRead(at: number): Promise<boolean> {
    if (!(at >= this.read.from - LONG_BEFORE_MS)) return false;
    return at >= (await this.dateOfRead(ORG_SECOND_MS));
  }

  /**
   * When the pass began to read, as the org dates it, less `marginMs`: how far
   * apart the two clocks are is known to within a call.
   */
  private async dateOfRead(marginMs: number): Promise<number> {
    const { from, onTheOrgsClock } = this.read;
    return secondOf(onTheOrgsClock ? from : from + (await this.clock.aheadMs()) - marginMs);
  }

  /** Whether the org dated a change before the pass had it write anything. */
  private async beforeItWrote(at: number): Promise<boolean> {
    const wrote = Math.min(this.read.wroteFrom?.() ?? Infinity, this.sentFrom ?? Infinity);
    if (wrote === Infinity) return true;
    return at < secondOf(wrote + (await this.clock.aheadMs()) - ORG_SECOND_MS);
  }

  /** `change` when it is someone's, or why that is not known; nothing when it is the pass's or the platform's. */
  private async theirs(
    objectApiName: string,
    key: string,
    change: ChangeOfARecord,
    known: boolean,
    itself: Itself,
  ): Promise<Theirs | undefined> {
    const { by, at } = change;
    if (this.read.itsOwn?.(objectApiName, key, change) === true) return undefined;
    if (by === undefined) return (await this.beforeItWrote(at)) ? { change } : undefined;
    if (keyOf(by) === itself.key) {
      return known && (await this.beforeItWrote(at)) ? { change } : undefined;
    }
    if (this.platform.get(keyOf(by)) === true) return undefined;
    // Its own user's, maybe: said to be someone's, it had every record it dated anew refused so.
    return itself.untold === undefined ? { change } : { untold: itself.untold };
  }

  /** Who the pass deletes as: asked again at the next delete when the org did not answer. */
  private async itself(): Promise<Itself> {
    if (this.user) return this.user;
    try {
      const id = await this.org.userId?.();
      return (this.user = typeof id === 'string' && id !== '' ? { key: keyOf(id) } : {});
    } catch (err: unknown) {
      if (endsThePass(err)) throw err;
      return { untold: extractErrorMessage(err) };
    }
  }

  /** Read which of the users who made `changes` the platform works as; one it does not tell is a person. */
  private async askWhoThePlatformIs(
    changes: readonly ChangeOfARecord[],
    itself: Itself,
  ): Promise<void> {
    const users = new Set(
      changes.flatMap(({ by }) =>
        by === undefined || keyOf(by) === itself.key || this.platform.has(keyOf(by)) ? [] : [by],
      ),
    );
    if (users.size === 0) return;
    for (const user of users) this.platform.set(keyOf(user), false);
    try {
      const rows = await readRecordsById({ query: this.query }, 'User', ['UserType'], [...users]);
      for (const { Id, UserType } of rows) {
        this.platform.set(keyOf(Id), PLATFORM_USER_TYPES.has(String(UserType)));
      }
    } catch {
      // Not told: taken for people, whose changes stay.
    }
  }

  /** The records `ids` that may have changed, as the org dates them now; none of an object it dates nothing of. */
  private async rowsOf(
    objectApiName: string,
    ids: readonly string[],
  ): Promise<ReadonlyArray<Record<string, unknown>>> {
    const known = this.datedBy.get(objectApiName);
    const tried = known
      ? [known]
      : this.read.datedBy?.(objectApiName) === 'SystemModstamp'
        ? BY_NOBODY
        : DATED_BY;
    if (ids.length > READ_BY_DATE_FROM && tried[0].includes('LastModifiedById')) {
      const rows = await this.readByDate(objectApiName, ids);
      if (rows) return rows;
    }
    const { alongside } = this.read;
    const beside =
      alongside && ids.length <= RECORDS_PER_CALL
        ? await alongside.fieldsOf(objectApiName).catch(() => [])
        : [];
    if (alongside && beside.length > 0) {
      const [columns] = tried;
      try {
        const rows = await this.readById(objectApiName, [...columns, ...beside], ids);
        this.datedBy.set(objectApiName, columns);
        alongside.took(objectApiName, rows);
        return rows;
      } catch {
        // One of the fields refused: the dates alone, then.
      }
    }
    for (const columns of tried) {
      if (columns.length === 0) return [];
      try {
        const rows = await this.readById(objectApiName, columns, ids);
        this.datedBy.set(objectApiName, columns);
        return rows;
      } catch (err: unknown) {
        if (!nothingToRead(err)) throw err;
      }
    }
    this.datedBy.set(objectApiName, []);
    return [];
  }

  private readById(
    objectApiName: string,
    columns: readonly string[],
    ids: readonly string[],
  ): Promise<Array<Record<string, unknown>>> {
    return readRecordsById({ query: this.query }, objectApiName, columns, ids, READS_AT_ONCE);
  }

  /**
   * The records of the object others than the pass's own user changed since it
   * began to read, or that user before it wrote; nothing when the org will not
   * be read so, or when that would take as many reads as by their ids.
   */
  private async readByDate(
    objectApiName: string,
    ids: readonly string[],
  ): Promise<Array<Record<string, unknown>> | undefined> {
    const object = assertSoqlIdentifier(objectApiName);
    const told = this.read.onTheOrgsClock || (await this.clock.now()) !== undefined;
    const from = new Date(
      await this.dateOfRead(told ? DATED_FROM_MARGIN_MS : CLOCK_UNREAD_MARGIN_MS),
    ).toISOString();
    const wrote = Math.min(this.read.wroteFrom?.() ?? Infinity, this.sentFrom ?? Infinity);
    const own = wrote === Infinity ? undefined : (await this.itself()).key;
    let others = '';
    if (own !== undefined) {
      const wroteAt = new Date(secondOf(wrote + (await this.clock.aheadMs()))).toISOString();
      others = ` AND (LastModifiedById != '${own}' OR LastModifiedDate < ${wroteAt})`;
    }
    const wanted = new Set(ids.map(keyOf));
    const found: Array<Record<string, unknown>> = [];
    let after = '';
    try {
      for (let reads = 0; reads * RECORDS_PER_CALL < ids.length; reads++) {
        const { records } = await this.query(
          `SELECT Id, LastModifiedDate, LastModifiedById FROM ${object} ` +
            `WHERE SystemModstamp >= ${from} AND LastModifiedDate >= ${from}${others}${after} ` +
            `ORDER BY Id LIMIT ${CHANGES_READ}`,
        );
        const rows = records as Array<Record<string, unknown>>;
        for (const row of rows) if (wanted.has(keyOf(row.Id))) found.push(row);
        if (rows.length < CHANGES_READ) return found;
        after = ` AND Id > '${String(rows[rows.length - 1].Id)}'`;
      }
    } catch {
      // Read by their ids: that says why, when the org reads neither.
    }
    return undefined;
  }
}

/** The answers of `going`, among `ids`, with those of the records that stay in their places. */
function inTheirPlaces<A>(
  ids: readonly string[],
  staying: ReadonlyMap<string, A>,
  going: readonly string[],
  answers: readonly A[],
): A[] {
  const gave = new Map(going.map((id, at) => [id, answers[at]]));
  return ids.map((id) => staying.get(id) ?? (gave.get(id) as A));
}

/** What looks at the records of `org` before each delete of a pass that read them as `read` says. */
export function lookBefore(org: Omit<LookedAtOrg, 'destroy'>, read: PassRead): LookBefore {
  return new LooksFirst(org, read);
}

/**
 * What looks at the records of the org `conn` reaches before each delete of a
 * run that begins to read them now; its `destroy` deletes them through `conn`,
 * one call, once looked at.
 */
export function lookOver(conn: Connection): LookBefore & {
  destroy(objectApiName: string, ids: string[], options?: DmlOptions): Promise<unknown>;
} {
  const looks = new LooksFirst(
    { query: async (soql) => conn.query<Record<string, unknown>>(soql), ...whenAndWho(conn) },
    { from: Date.now() },
  );
  return {
    staying: (objectApiName, ids) => looks.staying(objectApiName, ids),
    sending: () => looks.sending(),
    destroy: (objectApiName, ids, options) =>
      destroyLookedAt(looks, objectApiName, ids, (going) =>
        conn.sobject(objectApiName).destroy(going, ...(options ? [options] : [])),
      ),
  };
}

/** Send `ids` to be deleted by `send`, one call, but for those that stay: an answer each, in their order. */
export async function destroyLookedAt(
  look: LookBefore,
  objectApiName: string,
  ids: string[],
  send: (ids: string[]) => Promise<unknown>,
): Promise<unknown> {
  const staying = new Map(
    [...(await look.staying(objectApiName, ids))].map(([id, { code, reason, change }]) => [
      id,
      refused(id, code, reason, {
        ...(change ? { changedAt: change.at } : {}),
        ...(change?.by === undefined ? {} : { changedBy: change.by }),
      }),
    ]),
  );
  const going = ids.filter((id) => !staying.has(id));
  if (staying.size > 0 && going.length === 0) return [...staying.values()];
  look.sending();
  const answer = await send(staying.size === 0 ? ids : going);
  if (staying.size === 0) return answer;
  return inTheirPlaces(ids, staying, going, Array.isArray(answer) ? answer : [answer]);
}

/**
 * `org`, whose deletes leave the records someone changed since `read`, and
 * those the org does not tell of, each answered so in its place: see the
 * module's comment. Under `takingChanged` it deletes as `org` does. A call
 * that went before is not read here: the connection reads its records itself,
 * from that send on (`connection/deletedAgain.ts`).
 */
export function unlessChanged<T extends LookedAtOrg>(org: T, read: PassRead): T {
  const looks = new LooksFirst(org, read);
  const destroy = (objectApiName: string, ids: string[]): Promise<unknown> =>
    destroyLookedAt(looks, objectApiName, ids, (going) => org.destroy(objectApiName, going));

  type Job = NonNullable<DeletionOrg['bulkDestroy']>;
  type Row = Extract<BulkDeleteAnswer, { kind: 'answered' }>['rows'][number];
  const byJob =
    (job: Job): Job =>
    async (objectApiName, ids, ...rest) => {
      const before = looks.requests;
      const left = await looks.staying(objectApiName, ids);
      const staying = new Map(
        [...left].map(([id, { code, reason, change }]): [string, Row] => [
          id,
          { success: false, error: `${code}:${reason}`, ...(change ? { changed: change } : {}) },
        ]),
      );
      const going = ids.filter((id) => !staying.has(id));
      const reads = looks.requests - before;
      if (staying.size > 0 && going.length === 0) {
        return { kind: 'answered', rows: [...staying.values()], requests: reads };
      }
      looks.sending();
      const answer = await job(objectApiName, staying.size === 0 ? ids : going, ...rest);
      const requests = (answer.requests ?? 1) + reads;
      if (answer.kind === 'untouched') looks.keep(left);
      if (answer.kind !== 'answered' || staying.size === 0) return { ...answer, requests };
      return { ...answer, rows: inTheirPlaces(ids, staying, going, answer.rows), requests };
    };

  const own = new Map<PropertyKey, unknown>([
    ['destroy', destroy],
    ...(org.bulkDestroy ? [['bulkDestroy', byJob(org.bulkDestroy.bind(org))] as const] : []),
    ...(org.bulkHardDestroy
      ? [['bulkHardDestroy', byJob(org.bulkHardDestroy.bind(org))] as const]
      : []),
  ]);
  return new Proxy(org, {
    get(target, name) {
      if (own.has(name)) return own.get(name);
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
