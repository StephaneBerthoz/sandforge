/**
 * The records an undo of a rewind leaves as someone changed them since, or
 * while the rewind was still writing: which, and who last changed each.
 *
 * An undo takes no flag to take what someone else changed: it is theirs. Said
 * by its count alone, "kept 1 record(s) changed since the rewind" left nobody
 * to ask and nothing to look at: the record had to be found by hand among all
 * the rewind wrote.
 *
 * Who last changed a record is what the org said of it before the undo wrote:
 * a lookup the org puts back as a record comes back from the bin dates the one
 * that holds it as the undo's user. The next undo finds that date and no
 * other: read as it stands, the undo named its own user for a colleague's
 * change. So each undo keeps in the journal who had changed those it named,
 * and where neither that nor the org tells an undo's date from its user's own
 * change, the record is named by its id alone. So are those of an object that
 * does not say who changed its records.
 */
import type { UndoKeptRecords } from '@sandforge/shared';
import type { OrgSession } from '../dataops/RecordRemoval.js';
import { userNamesOf } from '../forge/changedWhileWriting.js';
import type { UndoKeptAs } from './rewindJournal.js';
import { RecordKeySet } from './spooledRunRecords.js';

/** Records named per object at most: the count says how many there are. */
export const KEPT_NAMED = 50;

/** A record, or a user, by its first fifteen characters. */
const recordKey = (id: string): string => id.slice(0, 15);

/** Who last modified a record, where the org says, and when, on its clock: NaN when it gave no date. */
export interface LastTouch {
  by?: unknown;
  at: number;
}

/** A record named so far; `own` when the undo itself may have dated it so. */
interface NamedRecord {
  id: string;
  by?: string;
  own?: number;
}

/** The users who wrote, and the undos before: what tells an undo's date from a person's change. */
export interface UndoWriters {
  /** The users the rewind wrote as. */
  rewind: readonly string[];
  /** Those this undo writes as; the rewind's when it was not told them. */
  own?: readonly string[];
  /** The undos of the same rewind before this one, in turn. */
  before: ReadonlyArray<{ keptAs?: UndoKeptAs }>;
}

/** See the module's comment. */
export class KeptByAnUndo {
  /** Per object, the key of each record it leaves, which its count is of, and the first of them. */
  private readonly objects = new Map<string, { keys: RecordKeySet; records: NamedRecord[] }>();
  /** The records read before the undo's first write, by who had last changed them; '' for nobody told. */
  private readonly seen = new Map<string, RecordKeySet>();
  /** The users whose date on a record may be an undo's doing. */
  private readonly writers: ReadonlySet<string>;
  private readonly own: ReadonlySet<string>;
  /** Up to when an undo before this one may have dated a record, on the org's clock. */
  private readonly undoneUntil: number;
  /** Who had changed the records the undos before named, by key. */
  private readonly told = new Map<string, string>();

  constructor({ rewind, own = rewind, before }: UndoWriters) {
    this.own = new Set(own.map(recordKey));
    this.writers = new Set(
      [...rewind, ...own, ...before.flatMap(({ keptAs }) => keptAs?.as ?? [])].map(recordKey),
    );
    const until = Date.parse(before.at(-1)?.keptAs?.until ?? '');
    this.undoneUntil =
      before.length === 0
        ? Number.NEGATIVE_INFINITY
        : Number.isFinite(until)
          ? until
          : Number.POSITIVE_INFINITY;
    for (const { keptAs } of before) {
      for (const [user, ids] of Object.entries(keptAs?.by ?? {})) {
        for (const id of ids) this.told.set(recordKey(id), user);
      }
    }
  }

  /** Who last changed a record the org says `last` of, an undo before this one aside. */
  private authorOf(id: string, { by, at }: LastTouch): string | undefined {
    if (typeof by !== 'string') return undefined;
    if (!this.writers.has(recordKey(by)) || at > this.undoneUntil) return by;
    return this.told.get(recordKey(id));
  }

  /** Told who had last changed a record that is to stay, before anything of the undo dates it. */
  changedBy(id: string, last: LastTouch): void {
    const user = this.authorOf(id, last) ?? '';
    let records = this.seen.get(user);
    if (!records) this.seen.set(user, (records = new RecordKeySet()));
    records.add(id);
  }

  /**
   * Told each record the undo leaves as someone changed it: twice of one it
   * was to give its values back and to send to the bin, which counts once.
   *
   * @param last - What the org says of it, `sinceItWrote` when the undo had
   *   begun to write as it was read. What {@link changedBy} was told of the
   *   record holds over it.
   */
  kept(objectApiName: string, id: string, last: LastTouch, sinceItWrote = false): void {
    let object = this.objects.get(objectApiName);
    if (!object) {
      this.objects.set(objectApiName, (object = { keys: new RecordKeySet(), records: [] }));
    }
    if (!object.keys.add(id) || object.records.length >= KEPT_NAMED) return;
    const seen = [...this.seen].find(([, records]) => records.has(id))?.[0];
    if (seen !== undefined) {
      object.records.push({ id, ...(seen !== '' ? { by: seen } : {}) });
      return;
    }
    const by = this.authorOf(id, last);
    const own = sinceItWrote && by !== undefined && this.own.has(recordKey(by));
    object.records.push({
      id,
      ...(by !== undefined ? { by } : {}),
      ...(own ? { own: last.at } : {}),
    });
  }

  /** Whether it left a record so. */
  get any(): boolean {
    return this.objects.size > 0;
  }

  /**
   * Name nobody of the records the undo may have dated itself, once it is
   * through.
   *
   * @param began - When it began, on the org's clock; absent, any date of its
   *   own users may be its doing.
   */
  settle(began = Number.NEGATIVE_INFINITY): void {
    for (const { records } of this.objects.values()) {
      for (const record of records) {
        if (record.own !== undefined && !(record.own < began)) delete record.by;
        delete record.own;
      }
    }
  }

  /**
   * What the journal keeps for the next undo; nothing when it could only say
   * that this one ended.
   *
   * @param until - When it ended, on the org's clock, where that is known.
   */
  forTheNext(until: number | undefined): UndoKeptAs | undefined {
    const by: Record<string, string[]> = {};
    for (const { records } of this.objects.values()) {
      for (const record of records) if (record.by) (by[record.by] ??= []).push(record.id);
    }
    if (until === undefined && Object.keys(by).length === 0) return undefined;
    return {
      ...(until !== undefined ? { until: new Date(until).toISOString() } : {}),
      as: [...this.own],
      by,
    };
  }

  /** What the undo's result says of them, once {@link settle}d. */
  said(): UndoKeptRecords[] | undefined {
    if (!this.any) return undefined;
    return [...this.objects].map(([objectApiName, { keys, records }]) => ({
      objectApiName,
      count: keys.size,
      records: records.map(({ id, by }) => ({ id, ...(by !== undefined ? { by } : {}) })),
    }));
  }

  /** The names of the users it names, asked of the org only when it names one. */
  async userNames(org: Pick<OrgSession, 'query'>): Promise<Record<string, string> | undefined> {
    const users = [...this.objects.values()].flatMap(({ records }) =>
      records.flatMap(({ by }) => by ?? []),
    );
    const names = await userNamesOf(org, users);
    return Object.keys(names).length > 0 ? names : undefined;
  }
}
