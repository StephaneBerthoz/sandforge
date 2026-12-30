/**
 * The records of a masking's snapshot that hold something else once the run
 * comes to them: whoever changed them is about to see their value written
 * over, and the snapshot holds the one before it.
 *
 * A masking that stopped is taken up hours or days later. What people typed in
 * the meantime on the records it left was masked with the rest, as asked, and
 * kept nowhere: the restore gave the values of the first run's snapshot back,
 * and called them all restored. So before a row goes, what it holds is
 * compared with what the snapshot holds of it, and what differs is kept beside
 * it (`keptSince.ts`), for the restore to give back in place of the first.
 *
 * What the run wrote itself is no one's value. A call whose answer was lost may
 * have landed before someone changed one field of the record: the digest of
 * each value sent tells the others apart. And where the org runs automation as
 * records are updated, a masked account can write its new phone on its
 * contacts: given back, that would put a made-up number in place of a real
 * one. Whoever saves such a contact next is the last author of every field of
 * it, so each field is told apart by itself: a value a masking may have made up
 * (`valuesSent.ts`) is in doubt, kept and said, and the first one is given
 * back. Any other is typed when another person changed the record last, or when
 * the run's own user did while no run of the masking was writing: before its
 * first write, or between two of its runs. Of the fields another masking of
 * the object wrote since, nothing is told.
 */

import type { ForgeTargetAutomation } from '@sandforge/shared';
import { mayHoldWhatWasSent } from '../../core/common/changedSinceSent.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { PLATFORM_USER_TYPES } from '../forge/changedWhileWriting.js';
import { idKey } from '../forge/sample/sampleRank.js';
import { keptSinceIn, withLine, type SentValues, type SinceLine } from './keptSince.js';
import {
  comparable,
  MAX_NOT_IN_SNAPSHOT_NAMED,
  sentValuesDigest,
  valueDigest,
  type UnconfirmedRow,
} from './MaskingCheckpointStore.js';
import type { MaskingTally } from './maskingTally.js';
import type { ContactOfPerson, PersonMaskedTwice } from './personMaskedTwice.js';
import type { BackupSlice } from './slices/backupSet.js';
import type { ValuesSent } from './valuesSent.js';

type Row = Record<string, unknown>;

/** Who last changed a record, and when, as the org says it. */
export interface LastChangeOf {
  by?: string;
  /** Whether that user is the platform itself. */
  platform?: boolean;
  /** On the org's clock, in milliseconds since the epoch. */
  at: number;
}

/** What a masking that carries another on knows of when the runs before it wrote. */
export interface ResumedMasking {
  /** When the run it carries on stopped, by this machine's clock. */
  stoppedAt?: string;
  /**
   * Whether where the run stopped is not known, so that this one reads the
   * records it masked again: what they hold is that run's.
   */
  rebuilt: boolean;
  /**
   * The fields of the object, in lower case, another masking run from this
   * machine since the snapshot was read may have written: `every` when it
   * cannot be said which, none without one.
   */
  maskedByAnother: (objectApiName: string) => ReadonlySet<string> | 'every' | undefined;
}

/** What {@link ChangedSinceSnapshot} is given of a run. */
export interface ChangesOfARun {
  /** The lines kept of an object of a snapshot, by the runs before it. */
  lines: (snapshotId: string, objectApiName: string) => Promise<AsyncIterable<readonly Row[]>>;
  /** Keep lines beside a snapshot's rows of an object. */
  keep: (snapshotId: string, objectApiName: string, lines: readonly SinceLine[]) => Promise<void>;
  /**
   * Whether something could write other records as the run updates its own:
   * what the org runs, or the run itself, of a person account.
   */
  automated: boolean;
  /** What the runs of the masking sent. */
  sent: ValuesSent;
  /** Who last changed these records, by {@link idKey}; undefined when the run may not ask, or the org would not say. */
  lastChanges: (
    objectApiName: string,
    ids: readonly string[],
  ) => Promise<ReadonlyMap<string, LastChangeOf> | undefined>;
  /** The user the run writes as; undefined when the org does not say. */
  runUser: () => Promise<string | undefined>;
  /** When it began to write, by this machine's clock: its snapshot was read before, or, of slices, the first. */
  startedAt: number;
  /** How far the org's clock is ahead of this machine's. */
  aheadMs: () => Promise<number>;
  /** Of a resume alone. */
  resumed?: ResumedMasking;
  /** Set when it masks the person accounts of its org as contacts, and as accounts. */
  people?: PersonMaskedTwice;
}

/** How long after a run stopped what its writes started may still write: the org's asynchronous work. */
const STILL_RUNNING_MS = 60_000;

/** Whose a change is: typed by someone, or not to be told. */
type Whose = 'typed' | 'unsure';

/** A row that holds something else than the snapshot does. */
interface Changed {
  row: Row;
  /** The fields that do, but for those that hold what the run sent. */
  fields: string[];
  /** What it had sent, of the fields that hold it. */
  sent: SentValues;
  /** Set when nothing says what the run had sent of it: an earlier version kept none. */
  untold?: true;
}

/** See the module's comment. */
export class ChangedSinceSnapshot {
  private snapshotId = '';
  private objectApiName = '';
  private fieldsOf: (row: Row) => readonly string[] = () => [];
  /** The fields the snapshot holds of the object: a rule added since names one it does not. */
  private held: ReadonlySet<string> = new Set();
  /** Per record, {@link digestOf} of what the snapshot holds of it: a million of them being held. */
  private standing = new Map<string, number | string>();
  /** The rows of the snapshot known in advance to be read again. */
  private asked = new Map<string, Row | undefined>();
  /** The records the runs before were refused, of which no line says what those may have left there. */
  private unsaid = new Set<string>();
  /** The rows of the batch being written, as they were read. */
  private last = new Map<string, Row>();
  /** What the runs before, and this one, kept of the records. */
  private noted = new Map<string, SinceLine>();
  /** The records counted by this run. */
  private counted = { typed: new Set<string>(), unsure: new Set<string>() };

  constructor(private readonly run: ChangesOfARun) {}

  /**
   * An object, or a slice of one, is about to be masked against `snapshotId`.
   *
   * @param fieldsOf - The fields the run writes of a row of it.
   * @param ids - The records it tries again by Id, whatever its pages hold.
   * @returns What the snapshot's rows are told to as they are read; `whole`
   *   when every record of the object is compared, not those of `ids` alone.
   */
  async of(
    snapshotId: string,
    objectApiName: string,
    fieldsOf: (row: Row) => readonly string[],
    ids: readonly string[],
    whole: boolean,
  ): Promise<(rows: readonly Row[]) => void> {
    if (objectApiName !== this.objectApiName) {
      this.counted = { typed: new Set(), unsure: new Set() };
    }
    await this.run.people?.sayTheRest();
    if (whole) await this.run.people?.load(objectApiName);
    this.snapshotId = snapshotId;
    this.objectApiName = objectApiName;
    this.fieldsOf = fieldsOf;
    this.held = new Set();
    this.standing = new Map();
    this.last = new Map();
    this.noted = new Map(await keptSinceIn(await this.run.lines(snapshotId, objectApiName)));
    this.asked = new Map(ids.map((id) => [idKey(id), undefined]));
    this.unsaid = new Set(
      this.run.resumed ? [...this.asked.keys()].filter((key) => !this.noted.has(key)) : [],
    );
    for (const [key, { sent }] of this.noted) if (sent) this.asked.set(key, undefined);
    return (rows) => {
      for (const row of rows) {
        if (this.held.size === 0) this.held = new Set(Object.keys(row));
        const key = idKey(String(row.Id));
        if (this.asked.has(key)) this.asked.set(key, row);
        if (!whole) continue;
        const compared = this.compared(row, this.contactOf(row));
        this.standing.set(key, digestOf(row, compared, this.run.automated));
      }
    };
  }

  /** The same for the records of a slice tried again by Id: its rows are read for them alone, and none without one. */
  async ofSlice(
    rowsOf: { of: (slice: BackupSlice) => AsyncIterable<readonly Row[]> },
    slice: BackupSlice | undefined,
    objectApiName: string,
    fieldsOf: (row: Row) => readonly string[],
    ids: readonly string[],
  ): Promise<void> {
    if (!slice || ids.length === 0) return;
    const read = await this.of(slice.snapshotId, objectApiName, fieldsOf, ids, false);
    for await (const rows of rowsOf.of(slice)) read(rows);
  }

  /**
   * What the org holds now of a record a snapshot's file is masked from.
   *
   * @param now - The records of the slice that changed since, by {@link idKey}.
   */
  latest(row: Row, now: ReadonlyMap<string, Row>): Row {
    const key = idKey(String(row.Id));
    const held = now.get(key);
    if (!held) return row;
    if (this.held.size === 0) this.held = new Set(Object.keys(row));
    this.asked.set(key, row);
    return held;
  }

  /**
   * Before `rows` are written over, keep what they hold that the snapshot
   * does not, and count them.
   *
   * @param sent - Of rows read back because the answer to their update was lost, what it sent.
   * @param only - Of those rows, the ones that do not hold it: none other is kept.
   * @throws When it could not be kept: nothing is to be written over them.
   */
  async keep(
    tally: MaskingTally,
    rows: readonly Row[],
    sent: readonly UnconfirmedRow[] = [],
    only?: readonly string[],
  ): Promise<void> {
    if (this.held.size === 0) this.held = new Set(rows.flatMap((row) => Object.keys(row)));
    const { snapshotId, objectApiName } = this;
    const { people } = this.run;
    if (only) {
      const [left, done] = [true, false].map((of) =>
        rows.filter(({ Id }) => only.includes(String(Id)) === of),
      );
      await people?.readBack(snapshotId, objectApiName, done, (row) => this.compared(row));
      return this.keep(tally, left, sent);
    }
    // Read again while they are written, rows are those of the batch before still.
    const again = rows.some((row) => this.last.has(idKey(String(row.Id))));
    if (!again) this.last = new Map();
    await people?.load(objectApiName, rows);
    const sentOf = new Map(sent.map((row) => [idKey(row.id), row]));
    const changed = rows.flatMap((row) => this.changeOf(row, sentOf.get(idKey(String(row.Id)))));
    const whose = await this.whose(changed.filter(({ fields }) => fields.length > 0));
    const lines = changed.flatMap((one): SinceLine[] => {
      const { row, sent: own } = one;
      const heldAs = (as: Whose): Row =>
        Object.fromEntries(
          one.fields.flatMap((field) =>
            whose(one, field) === as ? [[field, row[field] ?? null]] : [],
          ),
        );
      const kept = Object.entries({ now: heldAs('typed'), unsure: heldAs('unsure'), sent: own });
      const some = kept.filter(([, values]) => Object.keys(values).length > 0);
      return some.length > 0 ? [{ Id: String(row.Id), ...Object.fromEntries(some) }] : [];
    });
    // Those that hold nothing of a call whose answer was lost are tried again: a run after this one is told so.
    const said = new Set(lines.map(({ Id }) => Id));
    for (const { Id } of rows) {
      const of = sentOf.get(idKey(String(Id)));
      if (of?.each !== undefined && !said.has(String(Id))) lines.push({ Id: String(Id), sent: {} });
    }
    if (lines.length > 0) await this.write(lines);
    this.count(tally, lines);
    const rowOf = new Map(changed.map(({ row }) => [String(row.Id), row]));
    for (const line of lines) {
      const contact = this.contactOf(rowOf.get(line.Id) ?? {});
      if (contact) await people?.alsoOnContact(contact, line);
    }
    await people?.read(snapshotId, objectApiName, rows, (row) => this.compared(row), again);
    for (const row of rows) this.last.set(idKey(String(row.Id)), row);
  }

  /**
   * An update of `rows` is about to go: what it sends is noted, for a copy of
   * it found on another record not to be taken for typed.
   *
   * @throws When it could not be noted: nothing is to be sent.
   */
  async sends(rows: readonly Row[]): Promise<void> {
    const line = this.run.sent.noting(rows);
    if (!line) return;
    try {
      await this.run.keep(this.snapshotId, this.objectApiName, [line]);
    } catch (err: unknown) {
      throw new Error(
        `What this masking writes on ${rows.length} ${this.objectApiName} record(s) could not be ` +
          `noted beside snapshot ${this.snapshotId} (${extractErrorMessage(err)}), and nothing ` +
          'could tell a copy of it from what someone types: the masking stopped before it wrote ' +
          'them. Resume it once this machine can write its store again.',
      );
    }
  }

  /**
   * The org took these values of a batch in a call of their own, and may refuse
   * the others: read again before the batch is over, they are the run's.
   */
  tookAlone(rows: readonly Row[]): void {
    for (const row of rows) {
      const key = idKey(String(row.Id));
      const last = this.last.get(key);
      if (last) this.last.set(key, { ...last, ...row });
    }
  }

  /**
   * Of an update the org answered, the rows it refused: those that may hold
   * what it sent all the same have it kept, field by field, for the resume that
   * reads them again to know it from what someone typed, and of the others it
   * is said that they hold nothing of it. Of contacts, what each one holds is
   * kept, for its person account to be told by.
   *
   * @param answers - The org's, row by row.
   * @param halves - The records a text alone of which it wrote.
   */
  async mayHold(
    sentRows: readonly Row[],
    answers: ReadonlyArray<{ success?: boolean; errors?: unknown } | undefined>,
    halves: readonly string[],
  ): Promise<void> {
    const may = ({ Id }: Row, at: number): boolean =>
      mayHoldWhatWasSent(answers[at]?.errors) || halves.includes(String(Id));
    await this.run.people?.answered(
      this.objectApiName,
      sentRows,
      (at) => {
        const done = answers[at]?.success === true;
        return { done, wrote: done || may(sentRows[at], at) };
      },
      (id) => this.last.get(idKey(id)),
    );
    const lines = sentRows.flatMap((row, at): SinceLine[] => {
      const { Id, ...values } = row;
      if (may(row, at)) {
        const each = Object.entries(values).map(([field, value]) => [field, valueDigest(value)]);
        return [{ Id: String(Id), sent: Object.fromEntries(each) }];
      }
      return answers[at]?.success === false ? [{ Id: String(Id), sent: {} }] : [];
    });
    if (lines.length > 0) await this.write(lines);
  }

  /**
   * The fields of a row that are compared: those the run writes, that the
   * snapshot holds. Of a person whose contact is given, those the run left
   * nothing in under its other name.
   */
  private compared(row: Row, contact?: ContactOfPerson): string[] {
    const fields = this.fieldsOf(row).filter((field) => this.held.has(field));
    return contact ? fields.filter((field) => contact.left(field) === undefined) : fields;
  }

  private contactOf(row: Row): ContactOfPerson | undefined {
    return this.run.people?.contactOf(this.objectApiName, row);
  }

  /** What `row` holds that the snapshot does not, nor a line kept since; nothing when nothing does. */
  private changeOf(row: Row, unconfirmed: UnconfirmedRow | undefined): Changed[] {
    const key = idKey(String(row.Id));
    const again = this.last.get(key);
    const before = again ?? this.asked.get(key);
    const digest = this.standing.get(key);
    const contact = again ? undefined : this.contactOf(row);
    const compared = this.compared(row, contact);
    const known = digest === undefined ? [] : unlike(digest, row, compared);
    const ofPerson = contact
      ? this.compared(row).filter((field) => {
          const left = contact.left(field);
          return left !== undefined && left !== valueDigest(row[field]);
        })
      : [];
    const differ = [
      ...(before ? compared.filter((field) => !same(before[field], row[field])) : known),
      ...ofPerson,
    ];
    if (differ.length === 0) return [];
    const noted = this.noted.get(key);
    const sent = { ...noted?.sent, ...sentIn(unconfirmed) };
    const own = differ.filter((field) => sent[field] === valueDigest(row[field]));
    const fields = differ
      .filter((field) => !own.includes(field))
      .filter(
        (field) => !(field in (noted?.unsure ?? {})) || !same(noted?.unsure?.[field], row[field]),
      );
    if (fields.length === 0 && own.length === 0) return [];
    const newly = own.filter((field) => noted?.sent?.[field] !== sent[field]);
    const unsaid = !again && !unconfirmed && this.unsaid.has(key);
    return [
      {
        row,
        fields,
        sent: Object.fromEntries(newly.map((field) => [field, sent[field]])),
        ...(unsaid ||
        (unconfirmed && unconfirmed.each === undefined) ||
        (!contact && !again && this.run.people?.mayBeTheRuns(this.objectApiName, row, fields))
          ? { untold: true as const }
          : {}),
      },
    ];
  }

  /** Whose what each field holds is, the org asked only when it has to be. */
  private async whose(
    changed: readonly Changed[],
  ): Promise<(one: Changed, field: string) => Whose> {
    const { automated, resumed, sent } = this.run;
    const { objectApiName } = this;
    const others = changed.length > 0 ? resumed?.maskedByAnother(objectApiName) : undefined;
    // Of a run that reads again what it masked, what a record holds may be its own, whoever changed it.
    if (resumed?.rebuilt || others === 'every') return () => 'unsure';
    const mayBeTyped = (one: Changed, field: string): boolean =>
      !one.untold && others?.has(field.toLowerCase()) !== true;
    if (changed.length === 0 || !automated) {
      return (one, field) => (mayBeTyped(one, field) ? 'typed' : 'unsure');
    }
    await sent.read();
    const noneMadeUp = (one: Changed, field: string): boolean =>
      mayBeTyped(one, field) && !sent.mayBe(one.row[field]);
    const some = changed.filter((one) => one.fields.some((field) => noneMadeUp(one, field)));
    const typed = await this.changedByAPerson(some.map(({ row }) => String(row.Id)));
    return (one, field) =>
      typed(String(one.row.Id)) && noneMadeUp(one, field) ? 'typed' : 'unsure';
  }

  /** Whether a person changed these records last, not something the org runs as a run writes. */
  private async changedByAPerson(ids: readonly string[]): Promise<(id: string) => boolean> {
    const read = ids.length > 0 && (await this.run.lastChanges(this.objectApiName, ids));
    const user = read ? await this.run.runUser() : undefined;
    if (!read || user === undefined) return () => false;
    const quiet = await quietOf(this.run);
    return (id) => {
      const last = read.get(idKey(id));
      if (!last) return false;
      if (last.by !== undefined && !last.platform && idKey(last.by) !== idKey(user)) return true;
      return quiet !== undefined && last.at > quiet.from && last.at < quiet.to;
    };
  }

  private async write(lines: readonly SinceLine[]): Promise<void> {
    try {
      await this.run.keep(this.snapshotId, this.objectApiName, lines);
    } catch (err: unknown) {
      throw new Error(
        `What ${lines.length} ${this.objectApiName} record(s) hold since snapshot ` +
          `${this.snapshotId} read them could not be kept (${extractErrorMessage(err)}), and ` +
          'nothing could give it back once written over: the masking stopped before it wrote ' +
          'them. Resume it once this machine can write its store again.',
      );
    }
    for (const line of lines) {
      const key = idKey(line.Id);
      this.noted.set(key, withLine(this.noted.get(key), line));
      const row = this.asked.get(key);
      if (row && line.now) this.asked.set(key, { ...row, ...line.now });
    }
  }

  private count(tally: MaskingTally, lines: readonly SinceLine[]): void {
    const { typed, unsure } = this.counted;
    for (const { Id, now, unsure: inDoubt } of lines) {
      const key = idKey(Id);
      if (now) typed.add(key);
      if (inDoubt) unsure.add(key);
      // Told in the end, a field is no longer in doubt.
      else if (now && !this.noted.get(key)?.unsure) unsure.delete(key);
    }
    if (typed.size > 0) tally.changedSince = typed.size;
    if (unsure.size > 0) tally.changedUnsure = unsure.size;
    else delete tally.changedUnsure;
    const named = lines.filter(({ now }) => now).map(({ Id }) => Id);
    if (named.length === 0) return;
    const ids = new Set([...(tally.changedSinceIds ?? []), ...named]);
    tally.changedSinceIds = [...ids].slice(0, MAX_NOT_IN_SNAPSHOT_NAMED);
  }
}

/** While no run of the masking wrote, on the org's clock: from when the last one stopped, if one did, to when this began. */
async function quietOf({
  startedAt,
  aheadMs,
  resumed,
}: ChangesOfARun): Promise<{ from: number; to: number } | undefined> {
  const stopped = resumed ? Date.parse(resumed.stoppedAt ?? '') : Number.NEGATIVE_INFINITY;
  if (Number.isNaN(stopped)) return undefined;
  const ahead = await aheadMs();
  // The org dates a record to the second: one of this run's first could read as just before it.
  return { from: stopped + ahead + STILL_RUNNING_MS, to: startedAt + ahead - 1_000 };
}

/** What an update whose answer was lost sent of a row, by field. */
function sentIn(row: UnconfirmedRow | undefined): SentValues {
  const { each } = row ?? {};
  if (row === undefined || each === undefined) return {};
  return Object.fromEntries(
    row.fields.map((field, at) => [field, each.slice(at * 8, (at + 1) * 8)]),
  );
}

const same = (a: unknown, b: unknown): boolean => comparable(a) === comparable(b);

/** How many characters {@link digestOf} gives a field: four bytes, a character each. */
const OF_A_FIELD = 4;

/**
 * A digest of what a row holds in `fields`, a million of which take little
 * room: a whole number, or, with `each`, a few bytes a field, where the fields
 * that changed are to be told from the others.
 */
function digestOf(row: Row, fields: readonly string[], each: boolean): number | string {
  if (!each) return Number.parseInt(sentValuesDigest(row, fields).slice(0, 12), 16);
  const digests = fields.map((field) => valueDigest(row[field])).join('');
  return Buffer.from(digests, 'hex').toString('latin1');
}

/** The fields a row holds something else in than the one of this digest: all of them when it does not say which. */
function unlike(digest: number | string, row: Row, fields: readonly string[]): string[] {
  const now = digestOf(row, fields, typeof digest === 'string');
  if (now === digest) return [];
  if (typeof now === 'number' || typeof digest === 'number' || now.length !== digest.length) {
    return [...fields];
  }
  return fields.filter((_field, i) => {
    const [from, to] = [i * OF_A_FIELD, (i + 1) * OF_A_FIELD];
    return now.slice(from, to) !== digest.slice(from, to);
  });
}

/** The parts of what the org runs that write records, as the read of it names what it could not read. */
const WRITERS: ReadonlySet<string> = new Set([
  'flows',
  'triggers',
  'conditions',
  'processes',
  'workflowRules',
  'definitions',
]);

/** Whether what the org runs as records are updated could write others: a rule that only checks does not. */
export function mayWriteOthers(automation: ForgeTargetAutomation): boolean {
  return (
    automation.unread.some(({ part }) => WRITERS.has(part)) ||
    automation.objects.some(
      ({ flows, triggers, processes = [], workflowRules = [] }) =>
        flows.length + triggers.length + processes.length + workflowRules.length > 0,
    )
  );
}

/** What tells who last changed a record. */
const WHO = 'Id, LastModifiedById, LastModifiedDate, LastModifiedBy.UserType';

/** Ids a statement names at most; past it, a page's records are read between its first and its last. */
const NAMED_AT_MOST = 400;

/** The statement that reads who last changed `ids`, in the order the org gave them. */
export function lastChangesStatement(
  objectApiName: string,
  ids: readonly string[],
  since: string | undefined,
): string {
  if (ids.length <= NAMED_AT_MOST) {
    return `SELECT ${WHO} FROM ${objectApiName} WHERE Id IN (${ids.map((id) => `'${id}'`).join(', ')})`;
  }
  const dated = since === undefined ? '' : ` AND LastModifiedDate >= ${since}`;
  return (
    `SELECT ${WHO} FROM ${objectApiName} WHERE Id >= '${ids[0]}' AND Id <= '${ids.at(-1)}'${dated} ` +
    'ORDER BY Id LIMIT 2000'
  );
}

/** The rows of {@link lastChangesStatement}, by {@link idKey}. */
export function lastChangesIn(rows: readonly Row[]): ReadonlyMap<string, LastChangeOf> {
  return new Map(
    rows.map((row) => {
      const by = row.LastModifiedById;
      const type = (row.LastModifiedBy as { UserType?: unknown } | null | undefined)?.UserType;
      return [
        idKey(String(row.Id)),
        {
          ...(typeof by === 'string' ? { by } : {}),
          platform: PLATFORM_USER_TYPES.has(String(type)),
          at: Date.parse(String(row.LastModifiedDate)),
        },
      ];
    }),
  );
}

/** Per object, a count of `tallies`: `Contact 1, Lead 2`. */
function perObject(
  tallies: readonly MaskingTally[],
  count: (tally: MaskingTally) => number | undefined,
): { records: number; named: string } {
  const some = tallies.flatMap((t) => (count(t) ? [`${t.objectApiName} ${count(t)}`] : []));
  return { records: tallies.reduce((sum, t) => sum + (count(t) ?? 0), 0), named: some.join(', ') };
}

/**
 * What a masking's end says of the records that had changed when it came to
 * them. Empty when there are none, and begun with a space.
 *
 * @param keptIn - The snapshot, or the set of slices, their values are kept with.
 */
export function changedSinceSentence(tallies: readonly MaskingTally[], keptIn: string): string {
  const typed = perObject(tallies, (t) => t.changedSince);
  const unsure = perObject(tallies, (t) => t.changedUnsure);
  return (
    (typed.records > 0
      ? ` ${typed.records} record(s) had changed since ${keptIn} read them (${typed.named}): the ` +
        'values they held last are kept with it, and a restore gives those back in place of the ' +
        'first ones.'
      : '') +
    (unsure.records > 0
      ? ` ${unsure.records} record(s) hold, in some fields, other values than ${keptIn} read ` +
        `(${unsure.named}), and nothing tells whether someone typed them or a masking put them ` +
        'there, itself or through what the org runs: those values are kept with it too, for its ' +
        'export to show, and a restore gives those fields their first ones back.'
      : '')
  );
}

/** What the values of a masking are kept with, as {@link changedSinceSentence} names it. */
export function keptWith(
  copies: { snapshotId: string } | undefined,
  set: { setId: string } | undefined,
): string {
  return set ? `the snapshots of set ${set.setId}` : `snapshot ${copies?.snapshotId ?? ''}`;
}
