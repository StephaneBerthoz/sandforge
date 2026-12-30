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
 * So what a delete dates anew among the records still to go is read before it
 * goes, with who changed it last, and what someone changed there is kept until
 * the record's own turn ({@link ChangesAhead}): once a line had gone, its
 * opportunity said the pass's own user, and what a colleague had typed in it a
 * moment before went with it. While a Bulk API job deletes, for minutes, that
 * is read again every half minute.
 *
 * One request for each call of 200 records, which reads what they hang from
 * too, and which the reads that keep the dates of other runs' records share
 * ({@link PassRead.alongside}); one more for each object read by the date of
 * its changes. The records of a job are too many to be read by their ids: what
 * changed in the object since is read instead, 2,000 records a request, and in
 * each of those they hang from. A call whose records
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
import { settledWithin } from '../../modules/forge/resumeStamps.js';
import {
  ChangesAhead,
  datedAnewBy,
  tiesOnce,
  type DatedAnew,
  type ReadByDate,
  type RecordsToGo,
  type TiesOf,
} from './changesAhead.js';
import type { ChangeOfARecord } from './changedBetweenJobs.js';
import type { BulkDeleteAnswer, DeletionOrg } from './deleteRecords.js';

/** What is said of a record its delete left, someone having changed it since it was read. */
export const LEFT_AS_CHANGED =
  'Someone changed this record in the org after it was read, before its delete went: it was not ' +
  'deleted. Look at what changed, and delete it if it is to go.';

/** What is said, before why, of a record left as the org did not say whether someone changed it. */
const UNREAD =
  'Not deleted: just before its delete, the org did not say whether someone had changed it since ' +
  'it was read, or one its delete dates anew. Run the same again. The org said: ';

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
/** How often what a job dates anew is read again while it lasts. */
export const READ_WHILE_IT_LASTS_MS = 30_000;
/** Further before the pass than any clock is wrong: a record dated so is not changed since. */
const LONG_BEFORE_MS = 24 * 60 * 60_000;

/** Requests the look at the records of a job takes beside its reads: the org's clock, and who its user is. */
export const LOOK_AT_JOBS_REQUESTS = 2;

/**
 * The reads before the delete of `records` of one object, in a call or in a
 * job: by their ids, or by the date of their change, a page unless more of
 * the object changed meanwhile than it holds; and one of each object `ahead`
 * counts, whose records still to go it may date anew (`readByDateOf`).
 */
export function readsBefore(records: number, ahead: ReadByDate = { call: 0, job: 0 }): number {
  return records > READ_BY_DATE_FROM
    ? 1 + ahead.job
    : Math.ceil(records / RECORDS_PER_CALL) + ahead.call;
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
  /** What an object names and what names it, asked once: without it, all that is still to go is read by date. */
  describe?(objectApiName: string): Promise<unknown>;
  bulkDestroy?: DeletionOrg['bulkDestroy'];
  bulkHardDestroy?: DeletionOrg['bulkHardDestroy'];
}

/** What a pass knows of the records it deletes. */
export interface PassRead {
  /** When it began to read them, on this machine's clock. */
  readonly from: number;
  /**
   * By object, the records it has yet to delete, those of the delete about to
   * go among them: what someone changed there is read before another delete
   * dates it anew ({@link ChangesAhead}).
   */
  readonly toGo: () => RecordsToGo;
  /** Where that is kept, when another pass over the org dates its records anew, or it those of another. */
  readonly ahead?: ChangesAhead;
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
  /** An object's describe, when the pass has read some already. */
  readonly describe?: LookedAtOrg['describe'];
  /** What else a delete reads of its records right before it goes, read with their dates. */
  readonly alongside?: {
    fieldsOf(objectApiName: string): Promise<readonly string[]>;
    took(objectApiName: string, rows: ReadonlyArray<Record<string, unknown>>): void;
  };
}

/** What is known of records written a moment ago as the pass's own user: whatever another person changed of them is new. */
export const JUST_WRITTEN: PassRead = { from: 0, onTheOrgsClock: true, toGo: () => new Map() };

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
  /**
   * Of the records `ids`, those someone changed, or may have, as the looks at
   * other records told before their deletes dated them anew, by the first
   * fifteen characters of their ids: the org is asked nothing of them.
   */
  seenChanged(objectApiName: string, ids: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * Keep what someone changed of the records still to go that a write of
   * records of an object, about to go, may date anew. Never throws: an object
   * the org does not answer of is kept as unread ({@link ChangesAhead.unreadOf}),
   * and none of its records goes from then on.
   */
  beforeWriting(objectApiName: string): Promise<void>;
  /**
   * `sent`, a job that deletes `records` records of an object: what it may date
   * anew is read again every half minute until it ends, and what someone
   * changed there kept.
   */
  whileItLasts<A>(objectApiName: string, records: number, sent: Promise<A>): Promise<A>;
  /** Told that a delete goes: what its own user changes from then on may be of its making. */
  sending(): void;
  /**
   * What it keeps of what someone changed of the records still to go: told by
   * its caller what those are, where the pass did not say it as it began.
   */
  readonly ahead: ChangesAhead;
}

/** What an org whose deletes are looked at first tells of its records. */
export type Looked = Pick<LookBefore, 'staying' | 'seenChanged' | 'beforeWriting'>;

const keyOf = (id: unknown): string => String(id).slice(0, 15);

/** Whether the org said it has no such column or object to read. */
export function nothingToRead(err: unknown): boolean {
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
  /** Set for one seen before the delete of another record could date it anew. */
  ahead?: true;
}

type Row = Record<string, unknown>;

/** The columns that say when a record a relation leads to was last changed, and by whom. */
const datesThrough = (relation: string): string[] =>
  ['Id', 'LastModifiedDate', 'LastModifiedById'].map((column) => `${relation}.${column}`);

/** The record `relation` leads to from `row`, as the org answered it. */
function through(row: Row, relation: string): Row | undefined {
  let found: unknown = row;
  for (const name of relation.split('.')) {
    if (typeof found !== 'object' || found === null) return undefined;
    found = (found as Row)[name];
  }
  return typeof found === 'object' && found !== null ? (found as Row) : undefined;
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
  readonly ahead: ChangesAhead;
  private readonly tiesOf: TiesOf;
  /** The objects whose relations the org does not read: what they lead to is read by date. */
  private readonly unrelated = new Set<string>();
  /** The requests its reads took. */
  requests = 0;

  constructor(
    private readonly org: Omit<LookedAtOrg, 'destroy'>,
    private readonly read: PassRead,
  ) {
    this.clock = read.clock ?? new OrgClock(org);
    this.ahead = read.ahead ?? new ChangesAhead();
    this.ahead.deletes(read.toGo);
    this.tiesOf = tiesOnce(read.describe ?? org.describe?.bind(org));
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
    const unread = this.ahead.unreadOf(objectApiName);
    if (unread !== undefined) {
      const left = { code: NOT_LOOKED_AT, reason: `${UNREAD}${unread}` };
      return new Map(ids.map((id) => [id, left]));
    }
    try {
      const changed = await this.changed(objectApiName, ids);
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

  async beforeWriting(objectApiName: string): Promise<void> {
    const dated = await datedAnewBy(objectApiName, 0, this.ahead.toGo(), this.tiesOf, {});
    for (const [name, reason] of await this.readAhead(dated)) this.ahead.couldNotRead(name, reason);
  }

  async whileItLasts<A>(objectApiName: string, records: number, sent: Promise<A>): Promise<A> {
    while (!(await settledWithin(sent, READ_WHILE_IT_LASTS_MS))) {
      const toGo = this.ahead.toGo();
      const dated = await datedAnewBy(objectApiName, records, toGo, this.tiesOf);
      // Not answered, the read before the job stands, and the next one tells.
      await this.readAhead(dated, objectApiName);
    }
    return sent;
  }

  /**
   * Keep what someone changed in the objects of `dated`, each read by the date
   * of its changes; those the org did not answer of, with why.
   */
  private async readAhead(dated: DatedAnew, objectApiName?: string): Promise<Map<string, string>> {
    const unread = new Map<string, string>();
    const names = [...dated.through.map((to) => to.objectApiName), ...dated.byDate];
    if (dated.naming !== undefined && objectApiName !== undefined) names.push(objectApiName);
    for (const name of new Set(names)) {
      try {
        for (const row of await this.changesOf(name)) await this.seen(row);
      } catch (err: unknown) {
        unread.set(name, extractErrorMessage(err));
      }
    }
    return unread;
  }

  private query: OrgSession['query'] = (soql) => {
    this.requests++;
    return this.org.query(soql);
  };

  /**
   * Of the records `ids`, those someone changed since the pass read them, by
   * key, and those dated anew by whom is not known; what the delete dates anew
   * of the records still to go read with them, and kept.
   *
   * Of a call that went before, the connection reads the records itself, from
   * that send on: those alone are said here that were found changed before.
   *
   * @throws When the org does not answer: nothing is known of them.
   */
  private async changed(
    objectApiName: string,
    ids: readonly string[],
  ): Promise<ReadonlyMap<string, Theirs>> {
    const changed = new Map<string, Theirs>();
    if (ids.length === 0 || objectApiName === UNDATED || takesChanged()) return changed;
    const again = wentBefore();
    const dated = await datedAnewBy(objectApiName, ids.length, this.ahead.toGo(), this.tiesOf);
    const { rows, theOnly } = await this.rowsOf(objectApiName, ids, dated, again);
    const going = new Set(ids.map(keyOf));
    const redated: Redated[] = [];
    for (const row of rows) {
      const key = keyOf(row.Id);
      if (!going.has(key)) await this.seen(row);
      if (!going.has(key) || again) continue;
      const at = Date.parse(String(row.LastModifiedDate ?? row.SystemModstamp));
      const known = this.known(key);
      if (!(await this.since(key, at))) continue;
      const by = typeof row.LastModifiedById === 'string' ? row.LastModifiedById : undefined;
      redated.push({ key, at, known, ...(by === undefined ? {} : { by }) });
    }
    const there = theOnly ? new Set(rows.map((row) => keyOf(row.Id))) : going;
    for (const key of going) {
      if (!again && !there.has(key)) continue;
      const found = again ? this.found.get(key) : undefined;
      if (found) changed.set(key, { change: found });
      redated.push(...(await this.seenOf(key)));
    }
    // The last change someone made is the one said, over one by whom is not known.
    for (const [key, theirs] of await this.someones(objectApiName, redated)) {
      if ('change' in theirs || !changed.has(key)) changed.set(key, theirs);
    }
    return changed;
  }

  async seenChanged(objectApiName: string, ids: readonly string[]): Promise<ReadonlySet<string>> {
    if (this.ahead.unreadOf(objectApiName) !== undefined) return new Set(ids.map(keyOf));
    const redated: Redated[] = [];
    for (const id of ids) redated.push(...(await this.seenOf(keyOf(id))));
    return new Set((await this.someones(objectApiName, redated)).keys());
  }

  /** What was seen changed of the record `key`, since the pass read it, before other deletes. */
  private async seenOf(key: string): Promise<Redated[]> {
    const seen: Redated[] = [];
    for (const change of this.ahead.of(key)) {
      if (!(await this.since(key, change.at))) continue;
      seen.push({ key, ...change, known: this.known(key), ahead: true });
    }
    return seen;
  }

  /** Of `redated`, records dated anew, what someone changed, by key, or why it is not known whose the change is. */
  private async someones(
    objectApiName: string,
    redated: Redated[],
  ): Promise<ReadonlyMap<string, Theirs>> {
    const changed = new Map<string, Theirs>();
    if (redated.length === 0) return changed;
    const itself = await this.itself();
    await this.askWhoThePlatformIs(redated, itself);
    for (const one of redated.sort((a, b) => a.at - b.at)) {
      const theirs = await this.theirs(objectApiName, one, itself);
      if (theirs && ('change' in theirs || !changed.has(one.key))) changed.set(one.key, theirs);
    }
    return changed;
  }

  /** Whether the pass kept the date it read a record by. */
  private known(key: string): boolean {
    return Number.isFinite(this.read.dated?.(key) ?? NaN);
  }

  /** Whether the org dates a record `at` later than the pass read it. */
  private async since(key: string, at: number): Promise<boolean> {
    const was = this.read.dated?.(key) ?? NaN;
    return Number.isFinite(was) ? at > was : this.sinceRead(at);
  }

  /**
   * Keep what `row`, a record still to go, says someone changed of it since
   * the pass began to read. What its own user did from its first write on is
   * its own doing, and nothing tells it from the rest.
   */
  private async seen(row: Row): Promise<void> {
    const at = Date.parse(String(row.LastModifiedDate));
    if (typeof row.Id !== 'string' || !(at >= this.read.from - LONG_BEFORE_MS)) return;
    if (at < (await this.dateOfFirstRead())) return;
    const by = typeof row.LastModifiedById === 'string' ? row.LastModifiedById : undefined;
    const itsOwn = by === undefined || keyOf(by) === (await this.itself()).key;
    if (itsOwn && !(await this.beforeItWrote(at))) return;
    this.ahead.keep(keyOf(row.Id), { at, ...(by === undefined ? {} : { by }) });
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

  /** The date a read by date begins from: a little before the pass's first read. */
  private async dateOfFirstRead(): Promise<number> {
    const told = this.read.onTheOrgsClock || (await this.clock.now()) !== undefined;
    return this.dateOfRead(told ? DATED_FROM_MARGIN_MS : CLOCK_UNREAD_MARGIN_MS);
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
    { key, known, ahead, ...change }: Redated,
    itself: Itself,
  ): Promise<Theirs | undefined> {
    const { by, at } = change;
    if (this.read.itsOwn?.(objectApiName, key, change) === true) return undefined;
    if (by === undefined) return (await this.beforeItWrote(at)) ? { change } : undefined;
    if (keyOf(by) === itself.key) {
      // Seen from another record, a date is the org's own, whatever the pass
      // reads it by (`asGivenBack`): from before it began, no change since.
      const since = ahead === undefined || at >= (await this.dateOfRead(0));
      return known && since && (await this.beforeItWrote(at)) ? { change } : undefined;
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

  /**
   * The records `ids` that may have changed, as the org dates them now, none
   * of an object it dates nothing of; and, kept as they are read, those still
   * to go that their delete dates anew ({@link seen}).
   *
   * @param again - Whether the call went before: the second alone is read.
   * @returns The rows read, others of the object among them, and whether each
   *   of `ids` still in the org is one of them.
   */
  private async rowsOf(
    objectApiName: string,
    ids: readonly string[],
    dated: DatedAnew,
    again: boolean,
  ): Promise<{ rows: readonly Row[]; theOnly: boolean }> {
    const known = this.datedBy.get(objectApiName);
    const tried = known
      ? [known]
      : this.read.datedBy?.(objectApiName) === 'SystemModstamp'
        ? BY_NOBODY
        : DATED_BY;
    const byDate = new Set(dated.byDate);
    const { naming } = dated;
    let rows: readonly Row[] | undefined;
    let theOnly = true;
    const byChange = ids.length > READ_BY_DATE_FROM;
    if (byChange && !again && tried[0].includes('LastModifiedById')) {
      rows = await this.readByDate(objectApiName, ids.length);
      theOnly = rows === undefined;
    }
    const related = !byChange && !this.unrelated.has(objectApiName);
    const leading = related ? dated.through : [];
    if (!related) {
      for (const to of dated.through) byDate.add(to.objectApiName);
      if (naming !== undefined && (again || theOnly)) byDate.add(objectApiName);
    }
    const { alongside } = this.read;
    const beside =
      alongside && !again && ids.length <= RECORDS_PER_CALL
        ? await alongside.fieldsOf(objectApiName).catch(() => [])
        : [];
    if (!rows && (beside.length > 0 || leading.length > 0 || (related && naming !== undefined))) {
      const [columns] = tried;
      const wanted = [...columns, ...beside, ...leading.flatMap((to) => datesThrough(to.relation))];
      const named = related && columns.includes('LastModifiedDate') ? naming : undefined;
      try {
        rows = await this.readById(objectApiName, wanted, ids, named);
        this.datedBy.set(objectApiName, columns);
        if (beside.length > 0) alongside?.took(objectApiName, rows);
      } catch (err: unknown) {
        if (endsThePass(err)) throw err;
        // One of the fields refused: the dates alone, then, and what the relations lead to by its own.
        if (nothingToRead(err)) this.unrelated.add(objectApiName);
        for (const to of leading) byDate.add(to.objectApiName);
        if (naming !== undefined) byDate.add(objectApiName);
      }
    }
    for (const row of rows ?? []) {
      for (const { relation } of leading) {
        const to = through(row, relation);
        if (to) await this.seen(to);
      }
    }
    for (const name of byDate) {
      for (const row of await this.changesOf(name)) await this.seen(row);
    }
    if (rows || again) return { rows: rows ?? [], theOnly };
    for (const columns of tried) {
      if (columns.length === 0) return { rows: [], theOnly };
      try {
        const read = await this.readById(objectApiName, columns, ids);
        this.datedBy.set(objectApiName, columns);
        return { rows: read, theOnly };
      } catch (err: unknown) {
        if (!nothingToRead(err)) throw err;
      }
    }
    this.datedBy.set(objectApiName, []);
    return { rows: [], theOnly };
  }

  /**
   * @param naming - The lookup by which other records of the object name
   *   those: the ones changed since the pass began to read are read too.
   */
  private async readById(
    objectApiName: string,
    columns: readonly string[],
    ids: readonly string[],
    naming?: string,
  ): Promise<Row[]> {
    if (naming === undefined) {
      return readRecordsById({ query: this.query }, objectApiName, columns, ids, READS_AT_ONCE);
    }
    const lookup = assertSoqlIdentifier(naming);
    const from = new Date(await this.dateOfFirstRead()).toISOString();
    const whole: OrgSession['query'] = async (soql) => {
      const answer = await this.query(soql);
      // The first page alone: the records asked for may be on another.
      if (answer.records.length < answer.totalSize) throw new Error('More records than a page.');
      return answer;
    };
    return readRecordsById(
      { query: whole },
      objectApiName,
      columns,
      ids,
      READS_AT_ONCE,
      (list) => `${lookup} IN (${list}) AND LastModifiedDate >= ${from}`,
    );
  }

  /**
   * The records of the object others than the pass's own user changed since it
   * began to read, or that user before it wrote; nothing when the org will not
   * be read so, or when that would take as many reads as by the ids of `records`.
   */
  private async readByDate(objectApiName: string, records: number): Promise<Row[] | undefined> {
    try {
      return await this.changesByDate(objectApiName, Math.ceil(records / RECORDS_PER_CALL));
    } catch {
      // Read by their ids: that says why, when the org reads neither.
      return undefined;
    }
  }

  /** The same of an object whose records a delete of another dates anew: none of one it dates nothing of. */
  private async changesOf(objectApiName: string): Promise<Row[]> {
    try {
      return (await this.changesByDate(objectApiName)) ?? [];
    } catch (err: unknown) {
      if (nothingToRead(err)) return [];
      throw err;
    }
  }

  /** @param readsAtMost - The requests it may take: past them, nothing is answered. */
  private async changesByDate(
    objectApiName: string,
    readsAtMost = Number.POSITIVE_INFINITY,
  ): Promise<Row[] | undefined> {
    const object = assertSoqlIdentifier(objectApiName);
    const from = new Date(await this.dateOfFirstRead()).toISOString();
    const wrote = Math.min(this.read.wroteFrom?.() ?? Infinity, this.sentFrom ?? Infinity);
    const own = wrote === Infinity ? undefined : (await this.itself()).key;
    let others = '';
    if (own !== undefined) {
      const wroteAt = new Date(secondOf(wrote + (await this.clock.aheadMs()))).toISOString();
      others = ` AND (LastModifiedById != '${own}' OR LastModifiedDate < ${wroteAt})`;
    }
    const found: Row[] = [];
    let after = '';
    for (let reads = 0; reads < readsAtMost; reads++) {
      const { records } = await this.query(
        `SELECT Id, LastModifiedDate, LastModifiedById FROM ${object} ` +
          `WHERE SystemModstamp >= ${from} AND LastModifiedDate >= ${from}${others}${after} ` +
          `ORDER BY Id LIMIT ${CHANGES_READ}`,
      );
      const rows = records as Row[];
      for (const row of rows) found.push(row);
      if (rows.length < CHANGES_READ) return found;
      after = ` AND Id > '${String(rows[rows.length - 1].Id)}'`;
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
    {
      query: async (soql) => conn.query<Record<string, unknown>>(soql),
      describe: async (objectApiName) => conn.describe(objectApiName),
      ...whenAndWho(conn),
    },
    { from: Date.now(), toGo: () => new Map() },
  );
  return {
    staying: (objectApiName, ids) => looks.staying(objectApiName, ids),
    seenChanged: (objectApiName, ids) => looks.seenChanged(objectApiName, ids),
    beforeWriting: (objectApiName) => looks.beforeWriting(objectApiName),
    whileItLasts: (objectApiName, records, sent) =>
      looks.whileItLasts(objectApiName, records, sent),
    sending: () => looks.sending(),
    ahead: looks.ahead,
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
 * from that send on (`connection/deletedAgain.ts`). Asked of records the pass
 * is about to write to before it deletes them, `staying` tells those to leave
 * out of it: written, they would be dated as its own. Of those it leaves,
 * `seenChanged` tells the ones whose date is its own doing but not its last
 * change.
 */
export function unlessChanged<T extends LookedAtOrg>(org: T, read: PassRead): T & Looked {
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
      if (staying.size > 0 && going.length === 0) {
        const requests = looks.requests - before;
        return { kind: 'answered', rows: [...staying.values()], requests };
      }
      looks.sending();
      const sent = staying.size === 0 ? ids : going;
      const answer = await looks.whileItLasts(
        objectApiName,
        sent.length,
        job(objectApiName, sent, ...rest),
      );
      const requests = (answer.requests ?? 1) + looks.requests - before;
      if (answer.kind === 'untouched') looks.keep(left);
      if (answer.kind !== 'answered' || staying.size === 0) return { ...answer, requests };
      return { ...answer, rows: inTheirPlaces(ids, staying, going, answer.rows), requests };
    };

  const own = new Map<PropertyKey, unknown>([
    ['destroy', destroy],
    ['staying', looks.staying.bind(looks)],
    ['seenChanged', looks.seenChanged.bind(looks)],
    ['beforeWriting', looks.beforeWriting.bind(looks)],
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
  }) as T & Looked;
}
