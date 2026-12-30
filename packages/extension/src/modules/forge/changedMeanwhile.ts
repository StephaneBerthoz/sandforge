/**
 * What others change in an org while an act that gives values back, or brings
 * records back, writes to it, read before each of its writes that signs
 * records it does not write.
 *
 * A record brought back from the recycle bin dates its parent anew, and signs
 * it with the user that brought it back, its values left as they were; so do
 * a record deleted, a roll-up recalculated, a lookup the platform clears or
 * puts back, an account given another owner, for the records under it. From
 * then on the org names the act itself as the last to have changed that
 * parent. What a colleague had typed in it a moment before, once the act had
 * read it, was taken for the act's own doing: written over, or deleted with
 * the record, and nothing said so.
 *
 * What a delete dates anew of the records still to be deleted is read with the
 * records it takes (`core/removal/unlessChanged.ts`). Here is the rest: before
 * a write that is no delete, or for records that are to be given their values
 * back, the org is asked for those of the objects it may sign
 * (`datedAnewBy`) that someone else changed since the last time it was asked,
 * one statement an object, whatever the number of its records. What a person
 * changed then stays theirs, whoever the org names from there on, and the
 * deletes the act makes after are told of it (`ChangesAhead`). While the write
 * lasts, minutes for a Bulk API job, it is asked again every half minute.
 *
 * What stays is the moment between that read and the write itself, the one the
 * org takes to answer: an edit saved in it leaves no trace in the dates.
 *
 * Ids, dates and users, never a value.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import {
  datedAnewBy,
  tiesOnce,
  type ChangesAhead,
  type TiesOf,
} from '../../core/removal/changesAhead.js';
import { nothingToRead, READ_WHILE_IT_LASTS_MS } from '../../core/removal/unlessChanged.js';
import { ID_RE, keyOf } from './changedAtResume.js';
import { PLATFORM_USER_TYPES } from './changedWhileWriting.js';
import { DUPLICATE_SET_OBJECT } from './duplicateRecordSets.js';
import type { RemovalOrg } from './ForgeRunRemoval.js';
import { settledWithin } from './resumeStamps.js';

/** How long before the last read each one asks from: a change shows once its transaction ends, dated before. */
export const ASKED_AGAIN_MS = 5 * 60_000;

/** Records a statement asks at once, of an org read a statement a call. */
const RECORDS_ASKED = 2_000;

type Row = Record<string, unknown>;

/** A write about to go, and what it does to the records it goes to. */
export interface SigningWrite {
  objectApiName: string;
  does: 'write' | 'delete' | 'undelete';
  /** Of a write, the fields it sends. */
  fields?: Iterable<string>;
  /**
   * Set for a write that would go over whatever its own records hold: no date
   * of theirs holds it back (`updateUnlessChanged`), and it signs them.
   */
  unheld?: boolean;
}

/** The last change someone else made to a record, by whom, and when. */
export interface TheirChange {
  by: string;
  at: number;
}

/** What a give-back asks before it takes a record for one nobody changed. */
export interface OthersChanges {
  /** The last change someone else was seen to make to the record, whoever the org names since. */
  changeOf(id: string): TheirChange | undefined;
  /** Why it is not known what others changed in an object; undefined while it is. */
  unreadOf(objectApiName: string): string | undefined;
}

/** A statement, whose every row is wanted. */
export interface ChangesRead {
  objectApiName: string;
  /** Its columns, and its object. */
  select: string;
  where: string;
}

/**
 * Why the records of an object are left as they are, what others changed in
 * them not read: they may hold what someone typed.
 */
export function othersUnreadWords(objectApiName: string, reason: string): string {
  return (
    `What others change in ${objectApiName} as SandForge writes could not be read (${reason}), so ` +
    'none of these records was written over or deleted: what they hold now may be someone else’s. ' +
    'Run the same again to have them read again.'
  );
}

/** Answers each of `reads` with every row, or with why the org did not give them all. */
export type ReadsChanges = (
  reads: readonly ChangesRead[],
) => Promise<Array<{ rows: Row[] } | { unread: string }>>;

/** Reads of an org that answers one statement a call, each to its end. */
export function changesOneByOne(org: Pick<RemovalOrg, 'query'>): ReadsChanges {
  return (reads) =>
    Promise.all(
      reads.map(async ({ select, where }) => {
        const rows: Row[] = [];
        try {
          for (let last = ''; ;) {
            const after = last === '' ? '' : ` AND Id > '${last}'`;
            const { records } = await org.query(
              `${select} WHERE ${where}${after} ORDER BY Id LIMIT ${RECORDS_ASKED}`,
            );
            const page = records as Row[];
            rows.push(...page);
            const { Id: end } = page.at(-1) ?? {};
            if (page.length < RECORDS_ASKED || typeof end !== 'string') return { rows };
            last = end;
          }
        } catch (err: unknown) {
          // An object that dates none of its changes, or names nobody for them, has none to tell.
          return nothingToRead(err) ? { rows: [] } : { unread: extractErrorMessage(err) };
        }
      }),
    );
}

/** What {@link OthersMeanwhile} asks the org with, and about. */
export interface MeanwhileOptions {
  reads: ReadsChanges;
  /** What an org's describe says of an object; absent, each write is taken to sign records of them all. */
  describe?(objectApiName: string): Promise<unknown>;
  /** The users the act writes as: what they change is its own doing. Nothing is read when none is known. */
  own: readonly string[] | (() => Promise<readonly string[]>);
  /** The objects of the records it has yet to take for its own: to give values back to, or to delete. */
  objects(): Iterable<string>;
  /** Where the deletes the act makes after look for what someone changed: see `unlessChanged`. */
  ahead?: ChangesAhead;
  /** When it first read the records, on the org's clock; NaN when that one was not read. */
  since: number | (() => Promise<number>);
  /** Whether the act knows of a change of that date already: its own write made it, or its first read found it. */
  known?(id: string, at: number): boolean;
  /** The org's clock now, or a little before; NaN when it was not read. */
  now(): number | Promise<number>;
  /** Told each change someone else made, the first time it is read. */
  onChange?(id: string, change: TheirChange): void;
  /** Told the first time what others changed in an object could not be read. */
  onUnread?(objectApiName: string, reason: string): void;
}

/** What an org is written through: the object first, then its records, or their ids. */
interface Writes {
  update?: unknown;
  create?: unknown;
  destroy?: unknown;
  bulkDestroy?: unknown;
}

const WRITES: ReadonlyMap<PropertyKey, SigningWrite['does']> = new Map([
  ['update', 'write'],
  ['create', 'write'],
  ['destroy', 'delete'],
  ['bulkDestroy', 'delete'],
]);

/** See the module's comment. */
export class OthersMeanwhile implements OthersChanges {
  private readonly changes = new Map<string, TheirChange>();
  private readonly unread = new Map<string, string>();
  /** When each object is asked from next. */
  private readonly from = new Map<string, number>();
  /** By key, whether a user is one the platform itself works as. */
  private readonly platform = new Map<string, boolean>();
  /** The users the act writes as, by key, and when it first read the records: asked with the first read. */
  private act: Promise<{ own: ReadonlySet<string>; since: number }> | undefined;
  private readonly tiesOf: TiesOf;

  constructor(private readonly options: MeanwhileOptions) {
    this.tiesOf = tiesOnce(options.describe?.bind(options));
  }

  changeOf(id: string): TheirChange | undefined {
    return this.changes.get(keyOf(id));
  }

  unreadOf(objectApiName: string): string | undefined {
    return this.unread.get(objectApiName);
  }

  private actOf(): Promise<{ own: ReadonlySet<string>; since: number }> {
    const { own, since } = this.options;
    return (this.act ??= (async () => ({
      own: new Set(
        (typeof own === 'function' ? await own().catch(() => []) : own)
          .filter((id) => ID_RE.test(id))
          .map(keyOf),
      ),
      since: typeof since === 'function' ? await since() : since,
    }))());
  }

  /**
   * `org`, what others changed read before each of its writes, and while it
   * lasts; `given` stands for what it has of the same name.
   */
  over<T extends Writes>(org: T, given: Partial<T> = {}): T {
    return new Proxy(org, {
      get: (target, name) => {
        if (Object.hasOwn(given, name)) return given[name as keyof T];
        const value: unknown = Reflect.get(target, name, target);
        if (typeof value !== 'function') return value;
        const send = value.bind(target) as (...sent: unknown[]) => Promise<unknown>;
        const does = WRITES.get(name);
        if (does === undefined) return send;
        return (objectApiName: string, records: readonly unknown[], ...rest: unknown[]) => {
          const write = does === 'write' ? { fields: fieldsOf(records) } : {};
          // An update comes with the date its records are held to, when they are.
          const unheld = name === 'update' && rest[0] === undefined;
          return this.around({ objectApiName, does, ...write, unheld }, () =>
            send(objectApiName, records, ...rest),
          );
        };
      },
    });
  }

  /** Read what others changed in what `write` may sign, then `send` it, and read again while it lasts. */
  async around<A>(write: SigningWrite, send: () => Promise<A>): Promise<A> {
    const objects = await this.signedBy(write);
    await this.look(objects);
    const sent = send();
    if (objects.size > 0) {
      while (!(await settledWithin(sent, READ_WHILE_IT_LASTS_MS))) await this.look(objects);
    }
    return sent;
  }

  /**
   * The objects, among those asked about, of the records `write` may sign
   * beside those it goes to: a record brought back signs what its delete did.
   */
  async signedBy(write: SigningWrite): Promise<ReadonlySet<string>> {
    const { objectApiName, does, fields = [], unheld } = write;
    // A set of duplicates lists records, and signs none of them.
    if (objectApiName === DUPLICATE_SET_OBJECT) return new Set();
    const asked = new Map<string, number>();
    for (const name of this.options.objects()) {
      if (!this.unread.has(name)) asked.set(name, Number.POSITIVE_INFINITY);
    }
    const owner = [...fields].some((field) => field.toLowerCase() === 'ownerid');
    const { through, byDate, naming } = await datedAnewBy(
      objectApiName,
      0,
      asked,
      this.tiesOf,
      does === 'write' ? { owner } : undefined,
    );
    const signed = new Set([...through.map((to) => to.objectApiName), ...byDate]);
    if (naming !== undefined || (unheld && asked.has(objectApiName))) signed.add(objectApiName);
    return signed;
  }

  /** Read what others changed in `objects` since each was last asked. Never throws: see {@link unreadOf}. */
  private async look(objects: Iterable<string>): Promise<void> {
    const { options, unread } = this;
    let asked = [...objects].filter((name) => !unread.has(name));
    if (asked.length === 0) return;
    const { own, since } = await this.actOf();
    if (own.size === 0) return;
    // Twice: a network cut between two calls is no reason to leave an object as it is.
    for (let left = 2; asked.length > 0 && left > 0; left--) {
      const at = await options.now();
      const reads = asked.map((name) => this.readOf(name, own, since));
      const answers = await options
        .reads(reads)
        .catch((err: unknown) => asked.map(() => ({ unread: extractErrorMessage(err) })));
      const failed: string[] = [];
      for (const [place, answer] of answers.entries()) {
        const name = asked[place];
        if ('rows' in answer) {
          await this.take(answer.rows, own, since);
          this.from.set(name, at - ASKED_AGAIN_MS);
        } else {
          failed.push(name);
          if (left === 1) {
            unread.set(name, answer.unread);
            options.ahead?.couldNotRead(name, answer.unread);
            options.onUnread?.(name, answer.unread);
          }
        }
      }
      asked = failed;
    }
  }

  private readOf(objectApiName: string, own: ReadonlySet<string>, since: number): ChangesRead {
    const from = this.from.get(objectApiName) ?? since - ASKED_AGAIN_MS;
    // The org's clock not read, from the day before by that clock itself.
    const asked = Number.isFinite(from) ? new Date(from).toISOString() : 'YESTERDAY';
    const others = [...own].map((id) => `'${id}'`);
    return {
      objectApiName,
      select: `SELECT Id, LastModifiedDate, LastModifiedById FROM ${assertSoqlIdentifier(objectApiName)}`,
      where: `SystemModstamp >= ${asked} AND LastModifiedById NOT IN (${others.join(', ')})`,
    };
  }

  /**
   * Keep what `rows` say others changed since the act first read the records,
   * what the platform's own users did left out. One stamped anew under the
   * date of a change from before that read, a roll-up recalculated say, holds
   * no other: that read found it.
   */
  private async take(rows: readonly Row[], own: ReadonlySet<string>, since: number): Promise<void> {
    const theirs = rows.flatMap(({ Id: id, LastModifiedDate: date, LastModifiedById: by }) => {
      const at = Date.parse(String(date ?? ''));
      // The org names who last changed each record it dates.
      if (typeof id !== 'string' || typeof by !== 'string' || !Number.isFinite(at)) return [];
      if (own.has(keyOf(by)) || at < since - ASKED_AGAIN_MS) return [];
      if (this.options.known?.(id, at) === true) return [];
      if (at <= (this.changes.get(keyOf(id))?.at ?? Number.NEGATIVE_INFINITY)) return [];
      return [{ id, change: { at, by } }];
    });
    await this.learn(theirs.map(({ change: { by } }) => by));
    for (const { id, change } of theirs) {
      if (this.platform.get(keyOf(change.by)) === true) continue;
      this.changes.set(keyOf(id), change);
      this.options.ahead?.keep(keyOf(id), change);
      this.options.onChange?.(id, change);
    }
  }

  /** Read once which of `users` the platform itself works as: untold, each is taken for someone. */
  private async learn(users: readonly string[]): Promise<void> {
    const unknown = new Map(
      users.filter((id) => ID_RE.test(id)).map((id) => [keyOf(id), id] as const),
    );
    for (const key of this.platform.keys()) unknown.delete(key);
    if (unknown.size === 0) return;
    for (const key of unknown.keys()) this.platform.set(key, false);
    const ids = [...unknown.values()].map((id) => `'${id}'`).join(', ');
    const [answer] = await this.options
      .reads([
        {
          objectApiName: 'User',
          select: 'SELECT Id, UserType FROM User',
          where: `Id IN (${ids})`,
        },
      ])
      .catch(() => []);
    if (!answer || !('rows' in answer)) return;
    for (const { Id: id, UserType: type } of answer.rows) {
      if (typeof id === 'string') {
        this.platform.set(keyOf(id), PLATFORM_USER_TYPES.has(String(type)));
      }
    }
  }
}

/** The fields the records of a write send, each once. */
function fieldsOf(records: readonly unknown[]): Set<string> {
  const fields = new Set<string>();
  for (const record of records) {
    if (typeof record !== 'object' || record === null) continue;
    for (const field of Object.keys(record)) fields.add(field);
  }
  return fields;
}
