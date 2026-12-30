/**
 * The rows of a backup sent back to the org.
 *
 * A DataOps backup's go over whatever the records hold: the restore was asked
 * to put back the values of the backup, over every change made since it, one
 * made in the second before the write as one made the day before.
 *
 * A Sync run's go over what the run wrote alone: what someone changed since is
 * left as it is, and named, unless the restore includes it. That was read once,
 * before the first write of an object: a record changed while the 200 before
 * it went was written over, and nothing told it. Each write is now held to
 * when the run last wrote (`updateUnlessChanged`): the org refuses, alone, a
 * record modified since. Read again, it is written after all when that was the
 * restore's own doing — a roll-up of the records given back before it —, or an
 * update of the run that landed after it; it is left otherwise.
 *
 * A record brought back from the recycle bin signs what it hangs from with the
 * restore's user, and a write to a child its parent: what a colleague typed
 * there since the restore read it was then taken for its own doing. So what
 * others change is read just before each call that signs records it does not
 * write (`changedMeanwhile.ts`), and stays theirs whoever the org names since.
 */

import type { Connection } from 'jsforce';
import { recordWriteHeaders } from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { monotonicNow } from '../../core/common/monotonic.js';
import { OrgClock } from '../../core/common/orgClock.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import {
  CHANGED_EACH_TIME,
  conditionHeaders,
  readFrom,
  updateUnlessChanged,
  type RecordRead,
} from '../../core/common/updateUnlessChanged.js';
import { changesOneByOne, OthersMeanwhile, othersUnreadWords } from '../forge/changedMeanwhile.js';
import { readRunUser } from '../sync/runUser.js';
import type { ChangesSince } from '../sync/syncRunOfBackup.js';
import { byIdReads } from './archivedActivities.js';
import type { DuplicatesWatch } from './maskingDuplicates.js';
import type { RowAnswer } from './putBackWithout.js';
import { idLists, RECORDS_PER_CALL } from './RecordRemoval.js';

type Row = Record<string, unknown>;

/** A record by its first fifteen characters, as `restoreDiff` keys it. */
const keyOf = (id: unknown): string => String(id).slice(0, 15);

/** The rows of one call. */
export interface SentRows {
  objectApiName: string;
  rows: ReadonlyArray<Row>;
}

/** What the rows go through. */
export interface RestoreWritesInput {
  conn: Pick<Connection, 'query' | 'sobject' | 'identity' | 'soap'>;
  /** What tells what changed since the Sync run the backup is of: absent, the rows go over it. */
  since?: Pick<ChangesSince, 'runEnd' | 'of'> | undefined;
  /** What reads the reports of the duplicate rules the writes set off. */
  watch: Pick<DuplicatesWatch, 'beforeWrite' | 'wrote'>;
  /** Sends a call noted while it is out, for a restore after this one to wait for (`MaskingCalls`). */
  through: <Answer>(call: SentRows, send: () => Promise<Answer>) => Promise<Answer>;
  /** The objects of the backup: what others change in them is read as the restore writes. */
  objects: readonly string[];
  /** The describes the restore reads: what ties those objects. */
  describe(objectApiName: string): Promise<unknown>;
}

/** See the module's comment. */
export class RestoreWrites {
  private readonly clock: OrgClock;
  private user: Promise<string | undefined> | undefined;
  /** The records left since the last {@link takeLeft}, changed since the Sync run. */
  private left = new Set<string>();
  /** What others change as the restore writes; none is told apart without `since`. */
  private readonly others: OthersMeanwhile | undefined;

  constructor(private readonly input: RestoreWritesInput) {
    const { conn, objects, since } = input;
    this.clock = new OrgClock({
      serverTime: async () => (await conn.soap.getServerTimestamp()).timestamp,
    });
    if (!since) return;
    const { clock } = this;
    const began = monotonicNow();
    this.others = new OthersMeanwhile({
      reads: changesOneByOne({ query: async (soql) => conn.query(soql) }),
      describe: (objectApiName) => input.describe(objectApiName),
      own: async () => {
        const user = await this.me();
        return user === undefined ? [] : [user];
      },
      objects: () => objects,
      since: async () => (await clock.at(began)) ?? since.runEnd,
      // Whose a change made before that is, the read of the records tells.
      known: (_, at) => at <= since.runEnd,
      now: async () => (await clock.now()) ?? since.runEnd,
    });
  }

  /** The user the restore writes as; undefined when the org does not say. */
  private me(): Promise<string | undefined> {
    this.user ??= readRunUser(() => this.input.conn.identity(), 'dataops:rollback');
    return this.user;
  }

  /** `send`, which brings records of an object back, what others changed in what that signs read just before. */
  bringingBack<Answer>(objectApiName: string, send: () => Promise<Answer>): Promise<Answer> {
    return this.others ? this.others.around({ objectApiName, does: 'undelete' }, send) : send();
  }

  /**
   * Send `rows` of an object, 200 at most, and answer row by row; one left as
   * it is, changed since the run, is answered as refused, and is one of
   * {@link takeLeft}. Throws when no answer came for any.
   */
  async send(objectApiName: string, rows: Row[]): Promise<RowAnswer[]> {
    const { since } = this.input;
    if (!since) return this.call(objectApiName, rows, 'upsert', undefined);
    const outcomes = await updateUnlessChanged<Row, RowAnswer, 'changed since'>({
      rows,
      clock: this.clock,
      givesBack: true,
      // Read before the first write of the object: none of them was modified
      // since the run, but by an update of it that landed later.
      read: {
        began: monotonicNow(),
        of: new Map(
          rows.map((row) => {
            const landed = Date.parse(since.of.late?.[String(row.Id)] ?? '');
            return [row, { at: landed > since.runEnd ? landed : since.runEnd }];
          }),
        ),
      },
      readAgain: (again, told) =>
        readFrom(() => this.changedSince(objectApiName, again, since, told)),
      send: (sent, condition) => this.call(objectApiName, sent, 'update', condition),
    });
    const failed = [...outcomes.values()].flatMap((out) => ('failed' in out ? [out.failed] : []));
    if (failed.length === rows.length) throw failed[0];
    return rows.map((row): RowAnswer => {
      const outcome = outcomes.get(row);
      if (outcome === undefined) return { success: false };
      if ('answer' in outcome) return outcome.answer;
      if ('theirs' in outcome) {
        this.left.add(keyOf(row.Id));
        return { success: false };
      }
      if ('changing' in outcome) return { success: false, errors: [CHANGED_EACH_TIME] };
      return {
        success: false,
        errors: [extractErrorMessage('failed' in outcome ? outcome.failed : outcome.unread)],
      };
    });
  }

  /**
   * Of the rows of one write, those refused for what is no change of someone's;
   * the others are added to `kept`, the records left as they are of each object.
   */
  takeLeft<T extends { row: Row }>(
    objectApiName: string,
    refused: readonly T[],
    kept: Array<{ objectApiName: string; count: number }>,
  ): T[] {
    const { left } = this;
    this.left = new Set();
    addKept(kept, objectApiName, left.size);
    return refused.filter(({ row }) => !left.has(keyOf(row.Id)));
  }

  /** One call of `rows`, the duplicate rules' reports of it watched for. */
  private async call(
    objectApiName: string,
    rows: readonly Row[],
    verb: 'upsert' | 'update',
    condition: Parameters<typeof conditionHeaders>[0],
  ): Promise<RowAnswer[]> {
    const { conn, watch, through } = this.input;
    const named = rows as Array<Row & { Id: string }>;
    const dated = conditionHeaders(condition);
    watch.beforeWrite(objectApiName);
    let results: RowAnswer | RowAnswer[];
    try {
      const sobject = conn.sobject(objectApiName);
      const send = async (): Promise<unknown> =>
        verb === 'update'
          ? sobject.update(named, { headers: { ...recordWriteHeaders(), ...dated } })
          : sobject.upsert(named, 'Id', { headers: { ...recordWriteHeaders(), ...dated } });
      const { others } = this;
      const fields = new Set(rows.flatMap((row) => Object.keys(row)));
      results = (await (others
        ? others.around({ objectApiName, does: 'write', fields }, () =>
            through({ objectApiName, rows }, send),
          )
        : through({ objectApiName, rows }, send))) as RowAnswer | RowAnswer[];
    } catch (err: unknown) {
      // No answer came: the org may have put back any row of it, and a
      // duplicate rule reported it.
      if (whatTheWriteLeft(err) === 'may-have-written') {
        watch.wrote(
          objectApiName,
          rows.map((row) => row.Id),
        );
      }
      throw err;
    }
    const answers = Array.isArray(results) ? results : [results];
    watch.wrote(
      objectApiName,
      answers.flatMap((answer, at) => (answer.success ? [rows[at]?.Id] : [])),
    );
    return answers;
  }

  /** `rows` as the org dates them now, those someone changed since the run told from the rest. */
  private async changedSince(
    objectApiName: string,
    rows: readonly Row[],
    { runEnd, of }: Pick<ChangesSince, 'runEnd' | 'of'>,
    told: ReadonlySet<Row>,
  ): Promise<Map<Row, RecordRead<'changed since'>>> {
    const { conn } = this.input;
    const object = assertSoqlIdentifier(objectApiName);
    const [list] = idLists(
      rows.map((row) => String(row.Id)),
      RECORDS_PER_CALL,
    );
    const byId = byIdReads(
      async (soql, options) => (await conn.query<Row>(soql, options)).records,
      objectApiName,
    );
    const read = async (columns: string): Promise<Row[]> =>
      byId.query(`SELECT Id, ${columns} FROM ${object} WHERE Id IN (${list})`);
    // Of an object that does not say who changed its records, when they were alone.
    const found = await read('LastModifiedDate, LastModifiedById').catch(() =>
      read('LastModifiedDate'),
    );
    const user = await this.me();
    const { others } = this;
    const unread = others?.unreadOf(objectApiName);
    if (unread !== undefined) throw new Error(othersUnreadWords(objectApiName, unread));
    const byKey = new Map(rows.map((row) => [keyOf(row.Id), row]));
    return new Map(
      found.flatMap((held) => {
        const row = byKey.get(keyOf(held.Id));
        if (!row) return [];
        const at = Date.parse(String(held.LastModifiedDate));
        const landed = at <= Date.parse(of.late?.[String(held.Id)] ?? '');
        const own =
          user !== undefined &&
          typeof held.LastModifiedById === 'string' &&
          keyOf(held.LastModifiedById) === keyOf(user);
        const theirs =
          told.has(row) ||
          !(at <= runEnd || landed || own) ||
          others?.changeOf(String(held.Id)) !== undefined;
        return [[row, { at, ...(theirs ? { theirs: 'changed since' as const } : {}) }]];
      }),
    );
  }
}

/** Count `count` more records of an object left as they are, each object once. */
export function addKept(
  kept: Array<{ objectApiName: string; count: number }>,
  objectApiName: string,
  count: number,
): void {
  if (count === 0) return;
  const known = kept.find((object) => object.objectApiName === objectApiName);
  if (known) known.count += count;
  else kept.push({ objectApiName, count });
}
