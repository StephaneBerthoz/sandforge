/**
 * The dates runs and removals move on records of other runs, kept so that a
 * removal reads each record by the date it had before.
 *
 * A removal tells a record someone changed since its run by
 * `LastModifiedDate`, and the org moves that date for more than a change of
 * the record: a contact role or a line deleted dates its opportunity anew, a
 * line created does too, an opportunity its account where a roll-up sums it,
 * and a record deleted, those a lookup named it from. Seen live: two passages
 * of a sync taken back newest first, as the help says, the second whole; the
 * first then kept the opportunity whose contact role the second had made, and
 * its account with it, as changed since the run, when nobody had touched
 * either. The way out it named, `--include-changed`, takes what a person
 * changed too.
 *
 * So each write that may move such a date reads the records it goes under
 * before it goes and once it is answered, and keeps of each one dated anew by
 * its own user the date it had, and the date it left. The list is one per org
 * on this machine, whatever wrote: a clone, a Sync run, a seed, a load, in the
 * panel or from a terminal, and the removals of each. A removal reads the org
 * through it (`asGivenBack`): as long as the org still says the last date
 * kept, the record is read by its first. Changed by someone before the write,
 * its first date is theirs; changed after it, the org says a later one: that
 * change stays a change either way.
 *
 * Changed while the write goes, minutes for a Bulk API job, by the login the
 * run writes as at times, a record is dated as the write dates it. So a date
 * is kept only where a row of the write was saved then under the record
 * ({@link WriteSaves}), and what others and that login changed is read every
 * half minute as it lasts. An edit the write covers sooner than that shows
 * nowhere: the guides say so.
 *
 * A run whose removal brings back what it deleted (`bringsBack`) also keeps
 * those of the records its deletes take along: the contacts, the
 * opportunities of an account go with it, and come back with it, dated anew
 * twice and named by no run but the one that made them.
 *
 * What it costs is held to the writes themselves: nothing where no other run
 * of this machine is known to have written to the org; else, per object and
 * write, the lookups of the records deleted, 200 at a time, and as many reads
 * of the records they name, before and after, one level up, further up where
 * the platform sums children; where one of them was dated anew, the rows
 * written, 200 at a time. An object that 200 records of show the writes of
 * another leave as it is is read no more for it, and past
 * {@link READS_AT_MOST} requests nothing is: a record not read is read as the
 * org dates it, and a removal keeps it as changed. These requests go through
 * the run's or the removal's own session, and are counted with its others.
 *
 * Ids and dates, never a value. Best effort throughout: a read the org
 * refuses, or a list that cannot be written, leaves a removal as careful as
 * it was without.
 */

import { appendFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as z from 'zod';
import { fileLines } from '../../core/common/fileLines.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { makeOwnerOnlyDirSync, OWNER_ONLY_FILE_MODE } from '../../core/storage/ownerOnlyFiles.js';
import { sayUnknownLine } from '../../core/storage/unreadKept.js';
import { asGivenBack, GivenBack, jsonOf, type GivenBackLine } from '../checkpoint/givenBack.js';
import {
  idLists,
  readRecordsById,
  RECORDS_PER_CALL,
  recordsPerRead,
} from '../dataops/RecordRemoval.js';
import type { SeedInsert } from '../seed/seedInsert.js';
import { ID_RE, keyOf } from './changedAtResume.js';
import type { PassRead } from '../../core/removal/unlessChanged.js';
import type { RecordKeys, RemovalOrg } from './ForgeRunRemoval.js';
import { changesOfOthersWhile, type ChangedByOthers, type StampOf } from './resumeStamps.js';
import {
  orgFileKey,
  othersNotedIn,
  storageWrittenDirOf,
  type OthersNoted,
} from './storageWritten.js';
import { SAME_SAVE_MS } from './sweepTies.js';
import { WriteSaves } from './writeSaves.js';

/** The folder the lists are kept in, beside the notes of what runs wrote. */
export const MOVED_DATES_FOLDER = 'moved-dates';

/** How far above what a write goes to it reads: a line, its quote or its opportunity, the account of that. */
const LEVELS_READ = 3;

/** Records of an object the writes of another left as they were, past which they are read no more for it. */
const LEFT_ALONE = 200;

/** What one write that left them all alone counts for, at least: five such writes, and the object is read no more. */
const LEFT_ALONE_BY_A_WRITE = 40;

/** The requests one run or removal spends on these reads at most. */
export const READS_AT_MOST = 200;

/**
 * The requests a run or a removal spends at most on the records that go with
 * those a run deletes, or come back with them: beside the others, its deletes
 * being the last thing a run sends.
 */
export const ALONG_READS_AT_MOST = 100;

/** Reads of one object's records sent at once. */
const READS_AT_ONCE = 4;

/** Records a read not made by their ids answers at most. */
const RECORDS_ANSWERED = 2_000;

/** What the org's clock is read back by: what it takes to say it, and the second it rounds a date to. */
const CLOCK_MARGIN_MS = 10_000;

/** The same where the org does not say its clock: further than this machine's is off it. */
const CLOCK_UNREAD_MS = 5 * 60_000;

/** Said to {@link changesOfOthersWhile} of a read these may not spend. */
const NO_REQUEST_LEFT = 'No request left for these reads.';

/**
 * What a lookup names that no write under it dates anew: the users, queues and
 * settings of the org.
 */
const SETTINGS: ReadonlySet<string> = new Set([
  'User',
  'Group',
  'RecordType',
  'Profile',
  'UserRole',
  'Organization',
  'BusinessHours',
  'Network',
  'PermissionSet',
]);

/** The standard objects a run writes under, by the prefix of their ids, the same in every org. */
const STANDARD_PREFIXES: Readonly<Record<string, string>> = {
  '001': 'Account',
  '003': 'Contact',
  '006': 'Opportunity',
  '00Q': 'Lead',
  '00T': 'Task',
  '00U': 'Event',
  '01s': 'Pricebook2',
  '01t': 'Product2',
  '02i': 'Asset',
  '0Q0': 'Quote',
  '0QL': 'QuoteLineItem',
  '0WO': 'WorkOrder',
  '1WL': 'WorkOrderLineItem',
  '00k': 'OpportunityLineItem',
  '500': 'Case',
  '550': 'Entitlement',
  '701': 'Campaign',
  '800': 'Contract',
  '801': 'Order',
  '802': 'OrderItem',
  '810': 'ServiceContract',
};

/**
 * The lookups of standard objects the platform sums a record through though
 * its describe does not say so: an account its opportunities, an opportunity
 * the quote it is synced with. Of a custom object, the describe names its
 * masters.
 */
const SUMMED_THROUGH: Readonly<Record<string, readonly string[]>> = {
  Opportunity: ['AccountId'],
  Quote: ['OpportunityId'],
  QuoteLineItem: ['QuoteId'],
  OpportunityLineItem: ['OpportunityId'],
  OrderItem: ['OrderId'],
  WorkOrderLineItem: ['WorkOrderId'],
};

/** The columns that say when a record was last changed, and by whom. */
const DATES = ['LastModifiedDate', 'LastModifiedById'] as const;

/** A file, and the object its links to records are in. */
const DOCUMENT = 'ContentDocument';
const DOCUMENT_LINK = 'ContentDocumentLink';

const describedSchema = z
  .object({
    fields: z
      .array(
        z
          .object({
            name: z.string(),
            type: z.string().optional(),
            referenceTo: z.array(z.string()).nullish(),
            relationshipOrder: z.number().nullish(),
            cascadeDelete: z.boolean().nullish(),
          })
          .loose(),
      )
      .nullish(),
    childRelationships: z
      .array(
        z
          .object({
            childSObject: z.string(),
            field: z.string().nullish(),
            cascadeDelete: z.boolean().nullish(),
            restrictedDelete: z.boolean().nullish(),
          })
          .loose(),
      )
      .nullish(),
  })
  .loose();

/** Beside its dates, what a line keeps of a record whose lookup a delete cleared: what it named. */
const clearedSchema = z.object({
  id: z.string().regex(ID_RE),
  /** Its object. */
  of: z.string(),
  /** The record deleted, that its lookup named, or that it went with. */
  named: z.string().regex(ID_RE),
  /** Set for one that went with it: it is in the recycle bin until that comes back. */
  along: z.literal(true).optional(),
});
type ClearedLine = Pick<z.infer<typeof clearedSchema>, 'of' | 'named' | 'along'>;

/** A lookup of an object, as its describe gives it. */
interface Lookup {
  name: string;
  to: readonly string[];
  /** Whether it names a master, which may sum the object. */
  master: boolean;
}

/** A record read beside a write: how the org dates it, and what ties it to the write. */
interface Beside extends StampOf {
  /** The object written and this one, as {@link MovedDates} counts those left alone. */
  pair: string;
  /** The record deleted that a lookup of this one named, or that it went with. */
  named?: string;
}

/** A record to read by its id. */
type Read = Pick<StampOf, 'id' | 'objectApiName'>;

/** The records a write may date anew beside those it goes to, and what ties the two. */
interface BesideWrite {
  /** How the org dates each of them, by key. */
  found: Map<string, Beside>;
  /** The same of those that go with the records deleted, of a run whose removal brings these back. */
  along: Map<string, Beside>;
  /** What the rows written hang from, and, once they are, when each was saved. */
  saves: WriteSaves;
  /** The lookups they hang by, each with the objects it names. */
  through: Map<string, readonly string[]>;
}

/** What an object's describe says of what its records name, and of what names them. */
interface Ties {
  lookups: Lookup[];
  /** The lookups a delete of one of its records clears, by the object that holds them. */
  cleared: Map<string, string[]>;
  /** The lookups by which a record goes with the one of its own it names. */
  along: Map<string, string[]>;
}

const NO_TIES: Ties = { lookups: [], cleared: new Map(), along: new Map() };

/** The org, as these reads ask it. */
export type DatesOrg = Pick<RemovalOrg, 'query' | 'describe' | 'userId'> &
  Partial<Pick<RemovalOrg, 'queryDeleted' | 'serverTime'>>;

/** A write that may move the dates of records beside those it goes to. */
export type WriteBeside =
  | {
      objectApiName: string;
      does: 'delete' | 'undelete';
      ids: readonly string[];
      /** Of a run's deletes, that its removal brings them back: what goes with them is read too. */
      bringsBack?: boolean;
    }
  /** A row with an Id changes that record: what it hangs from is read too, beside what the row names. */
  | { objectApiName: string; does: 'write'; rows: ReadonlyArray<Record<string, unknown>> };

/**
 * What a run writes to an org through: the object first, then its records or
 * their ids, after the field an upsert matches them by.
 */
interface RunWriter {
  insert?: unknown;
  create?: unknown;
  upsert?: unknown;
  update?: unknown;
  delete?: unknown;
  destroy?: unknown;
}

/** What each write of a {@link RunWriter} is, and where its records are among what it is given. */
const RUN_WRITES: ReadonlyMap<
  PropertyKey,
  { does: 'insert' | 'write' | 'delete'; records: number }
> = new Map([
  ['insert', { does: 'insert', records: 1 }],
  ['create', { does: 'insert', records: 1 }],
  ['upsert', { does: 'write', records: 2 }],
  ['update', { does: 'write', records: 1 }],
  ['delete', { does: 'delete', records: 1 }],
  ['destroy', { does: 'delete', records: 1 }],
]);

/** What a removal tells the list of the org it writes to (`RemovalOrg.dates`). */
export interface DatesOfRemoval {
  /** The records it takes: what it does to those is its run's, and is not kept here. */
  taking(records: RecordKeys): void;
  /** That other runs are known to have written records of `objects` to the org, however long ago. */
  besideOthers(objects: Iterable<string>): void;
  /** Whether another run is known to have written to the org: nothing is kept otherwise. */
  keeps(): boolean;
  /**
   * What these read of the records of a delete right before it goes, which
   * the removal reads with their dates (`unlessChanged`): the fields, none
   * where they read nothing, and the rows it read them in, asked no more.
   */
  readonly readsOfDelete?: NonNullable<PassRead['alongside']>;
  /** Bring records back from the recycle bin, the dates it moves kept as a write's are. */
  undeleting<A>(objectApiName: string, ids: readonly string[], send: () => Promise<A>): Promise<A>;
  /**
   * Records it gave back the values they had before its run wrote over them:
   * read by the date the org gave them then, `was`, by whom.
   */
  gaveBack(
    records: ReadonlyArray<{ id: string; was: string; wasBy?: string; now: string }>,
  ): Promise<void>;
}

/** Whose dates these are, and what is known beside them. */
export interface MovedDatesOptions {
  /** The org written to, by its Organization Id: of any other name, nothing is read nor kept. */
  orgId: string;
  /** The run that writes, or the one removed, by the id it is noted under (`RunNoted.id`). */
  itself?: string;
  /** The folder of the lists; the one beside the journals when not told. */
  dir?: string;
}

/** The dates one run or removal moves, and the list it reads them by. */
export class MovedDates {
  private readonly file: string | undefined;
  private list: Promise<GivenBack> | undefined;
  private others: OthersNoted | undefined;
  /** The objects the runs known beside the notes wrote ({@link DatesOfRemoval.besideOthers}). */
  private readonly besides = new Set<string>();
  /** The records that are the run's own: it made them, or its removal takes them. */
  private own: RecordKeys = { has: () => false };
  private readonly made = new Set<string>();
  /** Per object written and object read for it, the records left as they were; -1 once one was not. */
  private readonly leftAlone = new Map<string, number>();
  private readonly ties = new Map<string, Promise<Ties>>();
  /** How far ahead of this machine's clock the org is asked from: {@link clockOf}. */
  private clock: Promise<number> | undefined;
  private reads = 0;
  private alongReads = 0;
  /** The records of the delete about to go, by key, when what they name was read with their dates. */
  private taken: ReadonlyMap<string, Record<string, unknown>> | undefined;

  constructor(private readonly options: MovedDatesOptions) {
    const key = orgFileKey(options.orgId);
    const dir = options.dir ?? join(dirname(storageWrittenDirOf()), MOVED_DATES_FOLDER);
    this.file = key === undefined ? undefined : join(dir, `${key}.ndjson`);
  }

  /** `org`, each record whose date a run or a removal moved read by the one it had: what a preview reads by. */
  reading<T extends Pick<RemovalOrg, 'query' | 'queryDeleted'>>(org: T): T {
    const { file } = this;
    if (file === undefined) return org;
    return asGivenBack(org, () => (this.list ??= GivenBack.gathered(file)).catch(() => undefined));
  }

  /** `org` as a removal reads it and writes to it: {@link reading}, the dates its writes move kept. */
  watching<T extends RemovalOrg>(org: T): T {
    if (this.file === undefined) return org;
    const asked = onceEach(org);
    const deleting = <A>(
      objectApiName: string,
      ids: readonly string[],
      send: () => Promise<A>,
    ): Promise<A> => this.around(asked, { objectApiName, does: 'delete', ids }, send);
    const bulkDestroy = org.bulkDestroy?.bind(org);
    const dates: DatesOfRemoval = {
      taking: (records) => {
        this.own = records;
      },
      besideOthers: (objects) => {
        for (const objectApiName of objects) this.besides.add(objectApiName);
      },
      keeps: () => this.keeps(),
      readsOfDelete: {
        fieldsOf: async (objectApiName) =>
          this.keeps() && objectApiName !== DOCUMENT
            ? (await this.lookupsNamed(asked, objectApiName)).map(({ name }) => name)
            : [],
        took: (_, rows) => {
          this.taken = new Map(rows.map((row) => [keyOf(String(row.Id)), row]));
        },
      },
      undeleting: (objectApiName, ids, send) =>
        this.around(asked, { objectApiName, does: 'undelete', ids }, send),
      gaveBack: (records) => this.keepGivenBack(asked, records),
    };
    const own = new Map<PropertyKey, unknown>([
      ['describe', asked.describe],
      ['userId', asked.userId],
      [
        'destroy',
        (...sent: Parameters<RemovalOrg['destroy']>) =>
          deleting(sent[0], sent[1], () => org.destroy(...sent)),
      ],
      [
        'update',
        (...sent: Parameters<RemovalOrg['update']>) =>
          this.around(asked, { objectApiName: sent[0], does: 'write', rows: sent[1] }, () =>
            org.update(...sent),
          ),
      ],
      ...(bulkDestroy
        ? [
            [
              'bulkDestroy',
              (...sent: Parameters<NonNullable<RemovalOrg['bulkDestroy']>>) =>
                deleting(sent[0], sent[1], () => bulkDestroy(...sent)),
            ] as const,
          ]
        : []),
      ['dates', dates],
    ]);
    return new Proxy(this.reading(org), {
      get(target, name) {
        if (own.has(name)) return own.get(name);
        const value: unknown = Reflect.get(target, name, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  /**
   * The requests these reads take, for the gate that prices a run by the
   * records of each object it writes: none where no other run is known to
   * have written to the org; else, a describe of each object and, per call of
   * 200 records, the reads before and after it of what it goes under, every
   * level up, and the one of its rows, no more than {@link READS_AT_MOST} in
   * all. As many again for an object whose operation is a delete, of what goes
   * with its records, no more than {@link ALONG_READS_AT_MOST}. Those of the
   * deletions a delta carries over are priced nowhere: how many there are is
   * told once the rest is written, and the gate says they are not counted
   * (`deletionsNotCounted`).
   */
  readsAtMost(objects: ReadonlyArray<{ rows: number; operation?: string }>): number {
    if (!this.keeps()) return 0;
    const requestsOf = (some: ReadonlyArray<{ rows: number }>): number =>
      some
        .filter(({ rows }) => rows > 0)
        .reduce(
          (sum, { rows }) => sum + 1 + (2 * LEVELS_READ + 1) * Math.ceil(rows / RECORDS_PER_CALL),
          0,
        );
    const deleted = objects.filter(({ operation }) => operation === 'delete');
    return (
      Math.min(READS_AT_MOST, requestsOf(objects)) +
      Math.min(ALONG_READS_AT_MOST, requestsOf(deleted))
    );
  }

  /**
   * `writer`, through which a run writes to `org`, the dates its writes move kept.
   *
   * @param run.bringsBack - Whether the run's removal brings back what it
   *   deletes, as a sync's does: what goes with it is then kept too.
   */
  writing<W extends RunWriter>(org: DatesOrg, writer: W, run: { bringsBack?: boolean } = {}): W {
    if (this.file === undefined) return writer;
    const asked = onceEach(org);
    return new Proxy(writer, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name, target);
        if (typeof value !== 'function') return value;
        const write = RUN_WRITES.get(name);
        if (!write) return value.bind(target) as unknown;
        return (...sent: unknown[]): Promise<unknown> => {
          const [objectApiName] = sent;
          const records = sent[write.records];
          const send = async (): Promise<unknown> => Reflect.apply(value, target, sent) as unknown;
          if (typeof objectApiName !== 'string' || !Array.isArray(records)) return send();
          return this.around(
            asked,
            write.does === 'delete'
              ? { objectApiName, does: 'delete', ids: records.filter(isId), ...run }
              : { objectApiName, does: 'write', rows: records.filter(isRow) },
            send,
            // An upsert may have written over another run's record: not its own.
            write.does === 'insert' ? madeIn : undefined,
            madeIn,
          );
        };
      },
    });
  }

  /** `insert`, a seed's into `org` (`seedInsert`), the dates its inserts move kept. */
  inserting(org: DatesOrg, insert: SeedInsert): SeedInsert {
    if (this.file === undefined) return insert;
    const asked = onceEach(org);
    return (...sent) =>
      this.around(
        asked,
        { objectApiName: sent[1], does: 'write', rows: sent[2] },
        () => insert(...sent),
        ({ successIds }) => successIds,
      );
  }

  /**
   * Make a write, and keep the dates it moves on the records beside those it
   * goes to.
   *
   * @param made - The ids of the records it made, told from its answer: the
   *   run's own, whose dates tell nothing of another's.
   * @param wrote - The ids of those it wrote, made or not.
   */
  async around<A>(
    org: DatesOrg,
    write: WriteBeside,
    send: () => Promise<A>,
    made?: (answer: A) => Iterable<string>,
    wrote = made,
  ): Promise<A> {
    /** The rows it wrote, not known of a write that threw. */
    let written: string[] | undefined;
    const learning = async (): Promise<A> => {
      const answer = await send();
      if (made) for (const id of made(answer)) this.made.add(keyOf(id));
      written = [...(wrote?.(answer) ?? [])];
      return answer;
    };
    if (!this.keeps()) return learning();
    const readFrom = Date.now();
    const beside = await this.beside(org, write).catch(nothingBeside);
    if (write.does === 'delete' && write.bringsBack) {
      await this.goingAlong(org, write, beside).catch(() => undefined);
    }
    const { found, along, saves } = beside;
    const watched = new Map([...along, ...found]);
    const user = watched.size > 0 ? await org.userId().catch(() => undefined) : undefined;
    if (user === undefined || !ID_RE.test(user)) return learning();
    const sent = learning();
    /** Whether one more request may be spent on `watched`. */
    const mayAsk = (): boolean => this.spend(1) || (along.size > 0 && this.spend(1, 1, true));
    /** The dates its own login gave them as it lasted, by key. */
    const seen = new Map<string, string[]>();
    const others = await changesOfOthersWhile(sent, watched, {
      query: async (soql) => {
        if (!mayAsk()) throw new Error(NO_REQUEST_LEFT);
        return (await org.query(soql)).records as Array<Record<string, unknown>>;
      },
      user,
      readFrom,
      alongside: (since, known) =>
        this.readOwnDates(org, user, watched, since, known, seen, mayAsk),
    });
    try {
      return await sent;
    } finally {
      const dated = (await this.datesOf(org, found.values())).filter(
        ({ id, at }) => at !== found.get(keyOf(id))?.at,
      );
      const asItself = dated.filter(
        ({ id, by, objectApiName }) =>
          keyOf(by) === keyOf(user) &&
          !others.records.has(keyOf(id)) &&
          !others.unknownOf.has(objectApiName),
      );
      if (asItself.length > 0) {
        await this.readSaves(org, write, beside, written, asItself, user).catch(() => undefined);
      }
      const moved = asItself.filter(({ id, at }) =>
        [at, ...(seen.get(keyOf(id)) ?? [])].every((one) => saves.explain(id, one)),
      );
      const keys = new Set(moved.map(({ id }) => keyOf(id)));
      this.keep([
        ...moved.map(({ id, objectApiName: of, at: now, by: nowBy }) => {
          const { at: was = now, by: wasBy = nowBy, named } = found.get(keyOf(id)) ?? {};
          return { id, was, wasBy, now, nowBy, ...(named ? { named, of } : {}) };
        }),
        ...(await this.goneAlong(org, along, user, others, seen)),
      ]);
      // Dated by an edit, or by whom is not known: it tells nothing of these writes.
      for (const { id } of dated) if (!keys.has(keyOf(id))) found.delete(keyOf(id));
      for (const [key, { objectApiName: of }] of found) {
        if (others.records.has(key) || others.unknownOf.has(of)) found.delete(key);
      }
      this.learn(found, keys);
    }
  }

  /**
   * Whether any date is kept: another run of this machine is known to have
   * written to the org, and the org is named by its id.
   */
  private keeps(): boolean {
    return this.file !== undefined && (this.besides.size > 0 || this.noted().any);
  }

  /** What the other runs noted in the org wrote there. */
  private noted(): OthersNoted {
    return (this.others ??= othersNotedIn(this.options.orgId, this.options.itself));
  }

  /** Whether a run is known to have records of an object. */
  private namedOfARun(objectApiName: string): boolean {
    return this.besides.has(objectApiName) || this.noted().objects.has(objectApiName);
  }

  /** Whether a run may have records of an object: no date is kept of another's. */
  private ofARun(objectApiName: string): boolean {
    return !this.noted().every || this.namedOfARun(objectApiName);
  }

  /** Whether a write under a record of one of `objects` may date a run's, that record or one it is summed in. */
  private reachesARun(objects: readonly string[]): boolean {
    return objects.some(
      (objectApiName) =>
        this.ofARun(objectApiName) ||
        objectApiName in SUMMED_THROUGH ||
        objectApiName.endsWith('__c'),
    );
  }

  /**
   * Add to `beside.along` the records of other runs' objects that go with
   * those a run deletes, three levels down, each through objects of other
   * runs, as the org dates them, with the record of the call each goes with:
   * that one brings it back. Read for 200 records of the call at a time, the
   * read of the recycle bin after it counted with theirs ({@link goneAlong}):
   * past what a run may spend, those read are kept.
   */
  private async goingAlong(
    org: DatesOrg,
    { objectApiName, ids }: Extract<WriteBeside, { ids: readonly string[] }>,
    { along: found }: BesideWrite,
  ): Promise<void> {
    const itself = new Set(ids.map(keyOf));
    for (let at = 0; at < ids.length; at += RECORDS_PER_CALL) {
      /** The records whose own are read, by object, each with the one of the call it goes with. */
      let above = new Map([
        [objectApiName, new Map(ids.slice(at, at + RECORDS_PER_CALL).map((id) => [keyOf(id), id]))],
      ]);
      for (let level = 0; level < LEVELS_READ && above.size > 0; level++) {
        const below = new Map<string, Map<string, string>>();
        for (const [parent, goingWith] of above) {
          const { along } = await this.tiesOf(org, parent, true);
          for (const [child, fields] of along) {
            if (!this.namedOfARun(child)) continue;
            const parents = [...goingWith.keys()];
            if (!this.spend(parents.length * fields.length, 1, true)) return;
            // An object the org will not read so leaves the others read.
            const naming = await this.naming(org, child, fields, parents).catch(() => []);
            if (!this.spend(naming.length, DATES.length, true)) return;
            const roots = below.get(child) ?? new Map<string, string>();
            for (const { named, ...stamp } of naming) {
              const key = keyOf(stamp.id);
              const root = goingWith.get(keyOf(named));
              if (root === undefined || itself.has(key) || found.has(key)) continue;
              if (this.isOwn(key)) continue;
              found.set(key, { ...stamp, pair: `${objectApiName} takes ${child}`, named: root });
              roots.set(key, root);
            }
            if (roots.size > 0) below.set(child, roots);
          }
        }
        above = below;
      }
    }
  }

  /**
   * The lines to keep of `along` once the delete is answered: of those the
   * recycle bin holds, dated by it alone. One a person had changed since it
   * was read, the run's own login included, or that stayed with a record the
   * org refused to delete, has none.
   *
   * @param seen - The dates that login gave them as the delete lasted, by key.
   */
  private async goneAlong(
    org: DatesOrg,
    along: ReadonlyMap<string, Beside>,
    user: string,
    others: ChangedByOthers,
    seen: ReadonlyMap<string, readonly string[]>,
  ): Promise<Array<GivenBackLine & ClearedLine>> {
    const bin = binOf(org);
    if (along.size === 0 || !bin) return [];
    return (await this.datesOf(bin, along.values())).flatMap(
      ({ id, objectApiName: of, at: now, by: nowBy }) => {
        const before = along.get(keyOf(id));
        if (before?.named === undefined || seen.has(keyOf(id))) return [];
        if (others.records.has(keyOf(id)) || others.unknownOf.has(of)) return [];
        if (now !== before.at && keyOf(nowBy) !== keyOf(user)) return [];
        const { at: was, by: wasBy, named } = before;
        return [{ id, was, wasBy, now, nowBy, of, named, along: true as const }];
      },
    );
  }

  /** The dates of records a removal gave back their values: see {@link DatesOfRemoval.gaveBack}. */
  private async keepGivenBack(
    org: DatesOrg,
    records: Parameters<DatesOfRemoval['gaveBack']>[0],
  ): Promise<void> {
    if (records.length === 0 || !this.keeps()) return;
    const user = await org.userId().catch(() => undefined);
    if (user === undefined || !ID_RE.test(user)) return;
    this.keep(records.map((record) => ({ ...record, nowBy: user })));
  }

  /** Add to the org's list, a line a record: one that cannot be written leaves its record as the org dates it. */
  private keep(lines: ReadonlyArray<GivenBackLine & Partial<ClearedLine>>): void {
    if (this.file === undefined || lines.length === 0) return;
    try {
      makeOwnerOnlyDirSync(dirname(this.file));
      appendFileSync(this.file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''), {
        encoding: 'utf8',
        mode: OWNER_ONLY_FILE_MODE,
      });
    } catch {
      // Not kept: a removal reads those records as changed, as it did.
    }
  }

  /** The records a write may date anew beside those it goes to, as the org dates them before it. */
  private async beside(org: DatesOrg, write: WriteBeside): Promise<BesideWrite> {
    const written = write.objectApiName;
    const sent = idsOf(write);
    const itself = new Set(sent.map(keyOf));
    const found = new Map<string, Beside>();
    const beside: BesideWrite = { ...nothingBeside(), found };
    let named = await this.namedBy(org, write, sent, beside);
    for (let level = 0; level < LEVELS_READ && named.size > 0; level++) {
      const above = new Map<string, Set<string>>();
      for (const [objectApiName, ids] of named) {
        const summed = (await this.lookupsOf(org, objectApiName)).filter(
          ({ to }) => this.reachesARun(to) && !this.leavesAlone(written, to),
        );
        const alone = !this.ofARun(objectApiName) || this.leavesAlone(written, [objectApiName]);
        const wanted = [...ids].filter((id) => {
          const key = keyOf(id);
          // Its own are read for what they hang from alone.
          return (
            !itself.has(key) &&
            !found.has(key) &&
            (summed.length > 0 || !(alone || this.isOwn(key)))
          );
        });
        if (wanted.length === 0) continue;
        const { stamps, rows } = await this.read(org, objectApiName, wanted, summed);
        const pair = `${written} > ${objectApiName}`;
        for (const stamp of stamps) {
          if (!alone && !this.isOwn(keyOf(stamp.id)))
            found.set(keyOf(stamp.id), { ...stamp, pair });
        }
        gather(above, rows, summed, beside);
      }
      named = above;
    }
    if (write.does === 'delete') await this.addThoseCleared(org, write, itself, beside);
    if (write.does === 'undelete') await this.addThoseClearedBefore(org, write, itself, beside);
    return beside;
  }

  /** The records a write's rows name, by object: read from the org, but for those the rows themselves hold. */
  private async namedBy(
    org: DatesOrg,
    write: WriteBeside,
    ids: readonly string[],
    beside: BesideWrite,
  ): Promise<Map<string, Set<string>>> {
    const named = new Map<string, Set<string>>();
    const { objectApiName } = write;
    if (write.does === 'write') {
      const naming = write.rows.some((row) =>
        Object.entries(row).some(([field, value]) => field !== 'Id' && isId(value)),
      );
      if (naming) {
        gather(named, write.rows, await this.lookupsOf(org, objectApiName, true), beside);
      }
    }
    if (ids.length === 0) return named;
    if (objectApiName === DOCUMENT) {
      const links = await this.linksOf(org, ids);
      gather(named, links, [{ name: 'LinkedEntityId', to: [], master: false }], beside);
      return named;
    }
    const lookups = await this.lookupsNamed(org, objectApiName);
    if (lookups.length === 0) return named;
    const columns = lookups.map(({ name }) => name);
    const known = write.does === 'delete' ? this.takenOf(ids, columns) : undefined;
    if (known) {
      gather(named, known, lookups, beside);
      return named;
    }
    const reads = write.does === 'undelete' ? binOf(org) : org;
    if (reads && this.spend(ids.length, columns.length)) {
      const rows = await readRecordsById(reads, objectApiName, columns, ids, READS_AT_ONCE);
      gather(named, rows, lookups, beside);
    }
    return named;
  }

  /** The lookups of an object's records that may name one a write under it dates anew. */
  private async lookupsNamed(org: DatesOrg, objectApiName: string): Promise<Lookup[]> {
    return (await this.lookupsOf(org, objectApiName, true)).filter(
      ({ to }) => this.reachesARun(to) && !this.leavesAlone(objectApiName, to),
    );
  }

  /** The rows just read of the records `ids`, their dates looked at before their delete, when they hold `columns`. */
  private takenOf(
    ids: readonly string[],
    columns: readonly string[],
  ): Array<Record<string, unknown>> | undefined {
    const { taken } = this;
    this.taken = undefined;
    const rows: Array<Record<string, unknown>> = [];
    for (const id of ids) {
      const row = taken?.get(keyOf(id));
      if (!row || !columns.every((column) => column in row)) return undefined;
      rows.push(row);
    }
    return rows;
  }

  /** What the links of files to records name, each as of its file. */
  private async linksOf(
    org: DatesOrg,
    documents: readonly string[],
  ): Promise<Array<Record<string, unknown>>> {
    if (!this.spend(documents.length)) return [];
    const rows: Array<Record<string, unknown>> = [];
    for (const list of idLists(documents, RECORDS_PER_CALL)) {
      const { records } = await org.query(
        `SELECT ContentDocumentId, LinkedEntityId FROM ${DOCUMENT_LINK} ` +
          `WHERE ContentDocumentId IN (${list})`,
      );
      for (const row of records as Array<Record<string, unknown>>) {
        rows.push({ Id: row.ContentDocumentId, LinkedEntityId: row.LinkedEntityId });
      }
    }
    return rows;
  }

  /**
   * Add to those found the records of other runs' objects a lookup names those
   * deleted from: the org clears the lookup, and dates them anew.
   */
  private async addThoseCleared(
    org: DatesOrg,
    { objectApiName: deleted, ids }: Extract<WriteBeside, { ids: readonly string[] }>,
    itself: ReadonlySet<string>,
    { found, saves }: BesideWrite,
  ): Promise<void> {
    const { cleared } = await this.tiesOf(org, deleted);
    for (const [objectApiName, fields] of cleared) {
      if (!this.namedOfARun(objectApiName)) continue;
      const pair = `${deleted} < ${objectApiName}`;
      if (this.isAlone(pair) || !this.spend(2 * ids.length * fields.length)) continue;
      let count = 0;
      try {
        for (const { named, ...stamp } of await this.naming(org, objectApiName, fields, ids)) {
          const key = keyOf(stamp.id);
          if (itself.has(key) || this.isOwn(key)) continue;
          count++;
          saves.hangs(named, stamp.id);
          if (!found.has(key)) found.set(key, { ...stamp, pair, named });
        }
      } catch {
        // A lookup the org will not filter by: asked no more.
        this.leftAlone.set(pair, LEFT_ALONE);
        continue;
      }
      if (count === 0) this.countAlone(pair, ids.length);
    }
  }

  /** The records of an object whose `fields` name one of `ids`: how the org dates each, and which it names. */
  private async naming(
    org: DatesOrg,
    objectApiName: string,
    fields: readonly string[],
    ids: readonly string[],
  ): Promise<Array<StampOf & { named: string }>> {
    const object = assertSoqlIdentifier(objectApiName);
    const found: Array<StampOf & { named: string }> = [];
    for (const field of fields.map(assertSoqlIdentifier)) {
      for (const list of idLists(ids, RECORDS_PER_CALL)) {
        const { records } = await org.query(
          `SELECT Id, LastModifiedDate, LastModifiedById, ${field} FROM ${object} ` +
            `WHERE ${field} IN (${list})`,
        );
        for (const row of records as Array<Record<string, unknown>>) {
          for (const stamp of stampsOf(objectApiName, [row])) {
            found.push({ ...stamp, named: String(row[field]) });
          }
        }
      }
    }
    return found;
  }

  /**
   * Add to those found the records whose lookup the delete of those brought back
   * had cleared, as the list kept them then: the org puts the lookup back,
   * and dates them anew. And those that went with them, as the recycle bin
   * dates them until they are back.
   */
  private async addThoseClearedBefore(
    org: DatesOrg,
    { objectApiName, ids }: Extract<WriteBeside, { ids: readonly string[] }>,
    itself: ReadonlySet<string>,
    { found, saves }: BesideWrite,
  ): Promise<void> {
    if (this.file === undefined || !existsSync(this.file)) return;
    const back = new Set(ids.map(keyOf));
    const byObject = new Map<string, Map<string, string>>();
    const alongOf = new Map<string, Map<string, string>>();
    for await (const line of fileLines(this.file)) {
      if (!line.includes('"named"')) continue;
      const said = jsonOf(line);
      const read = clearedSchema.safeParse(said);
      if (!read.success) sayUnknownLine(this.file, said);
      if (!read.success || !back.has(keyOf(read.data.named))) continue;
      const { id, of, named, along } = read.data;
      if (itself.has(keyOf(id)) || this.isOwn(keyOf(id)) || found.has(keyOf(id))) continue;
      const into = along ? alongOf : byObject;
      into.set(of, (into.get(of) ?? new Map<string, string>()).set(id, named));
      saves.hangs(named, id);
    }
    const bin = binOf(org);
    for (const [of, goneWith] of bin ? alongOf : []) {
      // Counted with the read once they are back.
      if (!bin || !this.spend(2 * goneWith.size, DATES.length, true)) continue;
      const gone = [...goneWith.keys()].map((id) => ({ id, objectApiName: of }));
      for (const stamp of await this.datesOf(bin, gone)) {
        const pair = `${objectApiName} brings ${of}`;
        found.set(keyOf(stamp.id), { ...stamp, pair, named: goneWith.get(stamp.id) });
      }
    }
    for (const [of, naming] of byObject) {
      const { stamps } = await this.read(org, of, [...naming.keys()]);
      const pair = `${objectApiName} < ${of}`;
      for (const stamp of stamps) {
        found.set(keyOf(stamp.id), { ...stamp, pair, named: naming.get(stamp.id) });
      }
    }
  }

  /** The records `ids` as the org dates them, and what they name through `lookups`; none of an object it refuses. */
  private async read(
    org: DatesOrg,
    objectApiName: string,
    ids: readonly string[],
    lookups: readonly Lookup[] = [],
  ): Promise<{ stamps: StampOf[]; rows: Array<Record<string, unknown>> }> {
    // Counted with the read once the write is answered.
    const columns = [...DATES, ...lookups.map(({ name }) => name)];
    if (!this.spend(2 * ids.length, columns.length)) return { stamps: [], rows: [] };
    try {
      const rows = await readRecordsById(org, objectApiName, columns, ids, READS_AT_ONCE);
      return { stamps: stampsOf(objectApiName, rows), rows };
    } catch {
      return { stamps: [], rows: [] };
    }
  }

  /** How the org, or its recycle bin ({@link binOf}), dates `records` now. */
  private async datesOf(org: Pick<DatesOrg, 'query'>, records: Iterable<Read>): Promise<StampOf[]> {
    const byObject = new Map<string, string[]>();
    for (const { id, objectApiName } of records) {
      byObject.set(objectApiName, [...(byObject.get(objectApiName) ?? []), id]);
    }
    const now: StampOf[] = [];
    for (const [objectApiName, ids] of byObject) {
      const rows = await readRecordsById(org, objectApiName, DATES, ids, READS_AT_ONCE).catch(
        () => [],
      );
      now.push(...stampsOf(objectApiName, rows));
    }
    return now;
  }

  /**
   * Read when the rows of a write were saved, for the dates its own login gave
   * `dated` as it went: one made, or changed, by its dates, one deleted by its
   * delete, which the recycle bin dates, one brought back by its return.
   *
   * By their ids; or, of rows whose ids no answer gave, or of an object the
   * org reads by none, among those of that login under the records dated.
   */
  private async readSaves(
    org: DatesOrg,
    write: WriteBeside,
    beside: BesideWrite,
    written: readonly string[] | undefined,
    dated: readonly StampOf[],
    user: string,
  ): Promise<void> {
    const reads = write.does === 'delete' ? binOf(org) : org;
    if (!reads) return;
    const ids = [...new Set([...idsOf(write), ...(written ?? [])])];
    // Those of the object written alone, not of the records above its rows.
    const itsOwn = new Set(
      (await this.lookupsOf(org, write.objectApiName, true)).map(({ name }) => name),
    );
    const through = [...beside.through].filter(([lookup]) => itsOwn.has(lookup));
    const lookups = write.does === 'write' ? through.map(([lookup]) => lookup) : [];
    const take = (rows: ReadonlyArray<Record<string, unknown>>, columns: readonly string[]) => {
      for (const row of rows) {
        const { Id: id } = row;
        if (!isId(id)) continue;
        for (const column of columns) beside.saves.saved(id, row[column]);
        for (const [lookup] of through) {
          const above = row[lookup];
          if (isId(above)) beside.saves.hangs(id, above);
        }
      }
    };
    /** The dates asked of a row: those of its last change, or the one the org keeps of any record. */
    const asked = [
      write.does === 'write' ? ['CreatedDate', 'LastModifiedDate'] : ['LastModifiedDate'],
      ['SystemModstamp'],
    ];
    let answered = ids.length === 0;
    for (const columns of asked) {
      if (answered || !this.spend(ids.length, columns.length + lookups.length)) break;
      try {
        const fields = [...columns, ...lookups];
        take(
          await readRecordsById(reads, write.objectApiName, fields, ids, READS_AT_ONCE),
          columns,
        );
        answered = true;
      } catch {
        // It keeps no such date, or is read by no id: asked another way.
      }
    }
    const told = write.does !== 'write' || written || ids.length === write.rows.length;
    if (told && answered) return;
    const object = assertSoqlIdentifier(write.objectApiName);
    const first = Math.min(...dated.map(({ at }) => Date.parse(at)).filter(Number.isFinite));
    if (!Number.isFinite(first)) return;
    const from = new Date(first - SAME_SAVE_MS).toISOString();
    for (const [lookup, to] of through) {
      const named = dated.filter(({ objectApiName }) => to.includes(objectApiName));
      for (const list of idLists(named.map(({ id }) => id))) {
        for (const columns of asked) {
          if (!this.spend(1)) return;
          // What keeps no date but that one keeps no user either.
          const own = !columns.includes('SystemModstamp');
          try {
            const { records } = await reads.query(
              `SELECT Id, ${columns.join(', ')}, ${assertSoqlIdentifier(lookup)} FROM ${object} ` +
                `WHERE ${lookup} IN (${list}) AND SystemModstamp >= ${from}` +
                `${own ? ` AND LastModifiedById = '${user}'` : ''} LIMIT ${RECORDS_ANSWERED}`,
            );
            take(records as Array<Record<string, unknown>>, columns);
            break;
          } catch {
            // As above.
          }
        }
      }
    }
  }

  /**
   * Add to `seen` the dates the run's own login gave the records of `found`
   * since `since`, on this machine's clock, by its rows or by hand: what a row
   * saved after a hand edit would leave no trace of. An object whose dates
   * could not all be read is one none is kept of, as with what others changed.
   */
  private async readOwnDates(
    org: DatesOrg,
    user: string,
    found: ReadonlyMap<string, Beside>,
    since: number,
    { unknownOf }: ChangedByOthers,
    seen: Map<string, string[]>,
    mayAsk: () => boolean,
  ): Promise<void> {
    const from = new Date(since + (await this.clockOf(org))).toISOString();
    for (const objectApiName of new Set([...found.values()].map((one) => one.objectApiName))) {
      if (unknownOf.has(objectApiName)) continue;
      const read =
        `SELECT Id, LastModifiedDate FROM ${assertSoqlIdentifier(objectApiName)} ` +
        `WHERE SystemModstamp >= ${from} AND LastModifiedById = '${user}'`;
      try {
        for (let last: unknown = ''; last !== undefined;) {
          if (!mayAsk()) throw new Error(NO_REQUEST_LEFT);
          const { records } = await org.query(
            `${read}${isId(last) ? ` AND Id > '${last}'` : ''} ORDER BY Id LIMIT ${RECORDS_ANSWERED}`,
          );
          const rows = records as Array<Record<string, unknown>>;
          for (const { Id: id, LastModifiedDate: at } of rows) {
            const before = typeof id === 'string' ? found.get(keyOf(id)) : undefined;
            if (!before || typeof at !== 'string' || at === before.at) continue;
            seen.set(keyOf(before.id), [...(seen.get(keyOf(before.id)) ?? []), at]);
          }
          last = rows.length < RECORDS_ANSWERED ? undefined : rows.at(-1)?.Id;
        }
      } catch {
        unknownOf.add(objectApiName);
      }
    }
  }

  /** The org's clock ahead of this machine's, in milliseconds, less what it may be off by. */
  private clockOf(org: DatesOrg): Promise<number> {
    const read = async (): Promise<number> => {
      if (!org.serverTime || !this.spend(1)) return -CLOCK_UNREAD_MS;
      const now = Date.parse(await org.serverTime());
      return Number.isFinite(now) ? now - Date.now() - CLOCK_MARGIN_MS : -CLOCK_UNREAD_MS;
    };
    return (this.clock ??= read().catch(() => -CLOCK_UNREAD_MS));
  }

  /**
   * Whether the reads of `records` records are within what a run may spend: counted when they are.
   *
   * @param along - Of records that go with others, or come back with them.
   */
  private spend(records: number, columns = 1, along = false): boolean {
    const requests = Math.ceil(records / recordsPerRead(columns));
    if (along) {
      if (this.alongReads + requests > ALONG_READS_AT_MOST) return false;
      this.alongReads += requests;
      return true;
    }
    if (this.reads + requests > READS_AT_MOST) return false;
    this.reads += requests;
    return true;
  }

  private isOwn(key: string): boolean {
    return this.made.has(key) || this.own.has(key);
  }

  /** Whether the writes of `written` were seen to leave the records of every object of `read` as they are. */
  private leavesAlone(written: string, read: readonly string[]): boolean {
    return read.length > 0 && read.every((object) => this.isAlone(`${written} > ${object}`));
  }

  private isAlone(pair: string): boolean {
    return (this.leftAlone.get(pair) ?? 0) >= LEFT_ALONE;
  }

  private countAlone(pair: string, records: number): void {
    const known = this.leftAlone.get(pair) ?? 0;
    if (known >= 0) this.leftAlone.set(pair, known + Math.max(records, LEFT_ALONE_BY_A_WRITE));
  }

  /** Count, for each object read, the records a write left as they were. */
  private learn(before: ReadonlyMap<string, Beside>, moved: ReadonlySet<string>): void {
    const left = new Map<string, number>();
    for (const [key, { pair }] of before) {
      const known = left.get(pair) ?? 0;
      left.set(pair, known < 0 || moved.has(key) ? -1 : known + 1);
    }
    for (const [pair, count] of left) {
      if (count < 0) this.leftAlone.set(pair, -1);
      else this.countAlone(pair, count);
    }
  }

  /** The lookups of an object to records a write may date anew: those that name its masters, or every one. */
  private async lookupsOf(org: DatesOrg, objectApiName: string, every = false): Promise<Lookup[]> {
    const known = SUMMED_THROUGH[objectApiName];
    // A standard object has no other master: nothing is asked of its describe.
    if (!every && (known || !objectApiName.endsWith('__c'))) {
      return (known ?? []).map((name) => ({ name, to: [objectOfId(name)], master: true }));
    }
    const { lookups } = await this.tiesOf(org, objectApiName);
    return every ? lookups : lookups.filter(({ master }) => master);
  }

  private async tiesOf(org: DatesOrg, objectApiName: string, along = false): Promise<Ties> {
    let ties = this.ties.get(objectApiName);
    if (!ties) {
      if (!this.spend(1, 1, along)) return NO_TIES;
      ties = org.describe(objectApiName).then(tiesIn, () => NO_TIES);
      this.ties.set(objectApiName, ties);
    }
    return ties;
  }
}

/**
 * {@link MovedDates} of an org, for the run or the removal of `itself`; not
 * told for one whose record does not say the id it was noted under — a load
 * of a dataset, a clone of a command line —, whose own note then counts as
 * another's.
 */
export function datesIn(orgId: string, itself?: string): MovedDates {
  return new MovedDates({ orgId, ...(itself !== undefined ? { itself } : {}) });
}

/** The object a standard lookup's name says it names: `AccountId`, `Account`. */
function objectOfId(field: string): string {
  return field.replace(/Id$/, '');
}

function isRow(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The ids of the records an insert answers it made. */
export function madeIn(answer: unknown): string[] {
  return (Array.isArray(answer) ? answer : [answer]).flatMap((one: unknown) =>
    isRow(one) && one.success === true && isId(one.id) ? [one.id] : [],
  );
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

/** What a describe says an object's records name, and what names them. */
function tiesIn(described: unknown): Ties {
  const read = describedSchema.safeParse(described);
  if (!read.success) return NO_TIES;
  const lookups = (read.data.fields ?? []).flatMap(
    ({ name, type, referenceTo, relationshipOrder, cascadeDelete }) => {
      const to = (referenceTo ?? []).filter((object) => !SETTINGS.has(object));
      if (type !== 'reference' || to.length === 0) return [];
      return [
        { name, to, master: typeof relationshipOrder === 'number' || cascadeDelete === true },
      ];
    },
  );
  const cleared = new Map<string, string[]>();
  const along = new Map<string, string[]>();
  for (const child of read.data.childRelationships ?? []) {
    const { childSObject, field, cascadeDelete, restrictedDelete } = child;
    if (!field || (restrictedDelete && !cascadeDelete)) continue;
    const into = cascadeDelete ? along : cleared;
    into.set(childSObject, [...(into.get(childSObject) ?? []), field]);
  }
  return { lookups, cleared, along };
}

/** What is beside a write before anything is read. */
function nothingBeside(): BesideWrite {
  return { found: new Map(), along: new Map(), saves: new WriteSaves(), through: new Map() };
}

/** The records a write names by their ids. */
function idsOf(write: WriteBeside): readonly string[] {
  return write.does === 'write' ? write.rows.map(({ Id: id }) => id).filter(isId) : write.ids;
}

/** `org`, whose reads are of its recycle bin; undefined where it is not read. */
function binOf(org: DatesOrg): Pick<RemovalOrg, 'query'> | undefined {
  const inBin = org.queryDeleted?.bind(org);
  return (
    inBin && {
      query: async (soql) => {
        const { records } = await inBin(soql.replace(/( LIMIT \d+)?$/, ' AND IsDeleted = true$1'));
        return { totalSize: records.length, records };
      },
    }
  );
}

/**
 * Add to `named`, by object, the ids `rows` hold in `lookups`, and to `beside`
 * what hangs from what; an id whose object cannot be told is left out.
 */
function gather(
  named: Map<string, Set<string>>,
  rows: ReadonlyArray<Record<string, unknown>>,
  lookups: readonly Lookup[],
  { saves, through }: BesideWrite,
): void {
  const byName = new Map(lookups.map((lookup) => [lookup.name, lookup]));
  for (const row of rows) {
    for (const [field, value] of Object.entries(row)) {
      const lookup = byName.get(field);
      if (!lookup || !isId(value)) continue;
      const object = lookup.to.length === 1 ? lookup.to[0] : STANDARD_PREFIXES[value.slice(0, 3)];
      if (object === undefined) continue;
      named.set(object, (named.get(object) ?? new Set()).add(value));
      through.set(field, [...new Set([...(through.get(field) ?? []), object])]);
      if (isId(row.Id)) saves.hangs(row.Id, value);
    }
  }
}

/** How the org dates the records of `rows`, those it dates and says who last changed. */
function stampsOf(objectApiName: string, rows: readonly unknown[]): StampOf[] {
  return rows.flatMap((row) => {
    const { Id: id, LastModifiedDate: at, LastModifiedById: by } = row as Record<string, unknown>;
    return typeof id === 'string' && typeof at === 'string' && typeof by === 'string'
      ? [{ id, objectApiName, at, by }]
      : [];
  });
}

/** `org`, each object described once, and its user asked once, for the removal and for these reads. */
export function onceEach(org: DatesOrg): Required<DatesOrg> {
  const described = new Map<string, Promise<unknown>>();
  let user: Promise<string> | undefined;
  return {
    query: (...asked) => org.query(...asked),
    queryDeleted: (soql) =>
      org.queryDeleted?.(soql) ?? Promise.reject(new Error('The recycle bin is not read here.')),
    serverTime: () =>
      org.serverTime?.() ?? Promise.reject(new Error('Its clock is not read here.')),
    describe: (objectApiName) => {
      let answer = described.get(objectApiName);
      if (!answer) {
        answer = org.describe(objectApiName);
        described.set(objectApiName, answer);
        answer.catch(() => described.delete(objectApiName));
      }
      return answer;
    },
    userId: () => {
      if (!user) {
        user = org.userId();
        user.catch(() => (user = undefined));
      }
      return user;
    },
  };
}
