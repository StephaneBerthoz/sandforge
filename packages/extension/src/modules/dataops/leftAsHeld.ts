/**
 * The fields a restore sends nothing back of, read once it has written the
 * rest: those its user may not write, and those the org no longer has.
 *
 * Salesforce describes two kinds of field alike: a business field closed to
 * this user, and some it writes itself — a case's closed date, an
 * opportunity's expected revenue, a campaign's counts. A restore was refused
 * whole for either. Neither the describe nor the org's permissions tell them
 * apart (`nobodyWrites`), and nothing here pretends to: what the org holds
 * once the restore is over does. Where it is the backup's value, nothing is
 * missing and nothing is said. Where it is another, the record is named with
 * the field and why, and the restore ends partial: a value of the business
 * field is never dropped in silence, nor one of Salesforce's.
 *
 * Read at the end, and not as each record goes back: Salesforce sets those it
 * writes again as the record is saved, or once the ones below it are — an
 * order's amount with its products, a campaign's counts with its members —,
 * and the org's automation may set the others.
 */

import { encryptedViewWords, type RestoreNotice, type ValueLeftOut } from '@sandforge/shared';

import type { MaskedFieldsOf } from '../sync/encryptedFields.js';
import type { ValuesNotPutBack } from './putBackWithout.js';
import type { OrgSession } from './RecordRemoval.js';
import { rowsToRestore } from './restoreDiff.js';
import type { FieldsToRestore } from './restoreFields.js';
import { notePutBack, type BackupSet, type BackupSlice } from './slices/backupSet.js';

type Row = Record<string, unknown>;

/** The user the restore writes as, as every message names them. */
const USER = 'the user SandForge connects as';

const NOT_IN_ORG = `the org no longer has this field, or hides it from ${USER}`;

/** Why the user may not write a field: of a custom one, Salesforce sets none itself but those it says. */
function notWritable(field: string): string {
  return field.toLowerCase().endsWith('__c')
    ? `${USER} has no edit access to it`
    : `${USER} may not write it: Salesforce sets it itself, or that user has no edit access to it`;
}

/** Of `fields`, those a row holds a value in. */
function filled(row: Row, fields: readonly string[]): string[] {
  return fields.filter((field) => (row[field] ?? null) !== null);
}

/** One object of a backup, or one slice of a set. */
interface Part {
  objectApiName: string;
  slice?: BackupSlice;
}

/** What {@link LeftAsHeld.compare} reads and notes. */
export interface LeftAsHeldReads<P extends Part> {
  /** The rows the part wrote back, a batch at a time, as its backup holds them. */
  rows(part: P): Promise<AsyncIterable<Row[]>>;
  /** The org they went back to. */
  org: Pick<OrgSession, 'query'>;
  /** The encrypted fields of an object its user reads masked. */
  readMasked: MaskedFieldsOf;
  /** Whether the restore was asked to stop. */
  stopped(): boolean;
  /** Of a set of slices, what each slice it wrote back came to. */
  results?: Array<{ index: number; valuesRefused?: number }>;
  /** That set, and what keeps its manifest. */
  set?: { of: BackupSet; save(set: BackupSet): void } | undefined;
}

/** See the head of the file. */
export class LeftAsHeld<P extends Part> {
  private readonly parts = new Map<P, Pick<FieldsToRestore, 'closed' | 'gone'>>();
  /** The slices noted before they are compared, each with the fields of the values the org refused. */
  private readonly noted = new Map<P, ReadonlySet<string>>();

  constructor(
    private readonly values: ValuesNotPutBack,
    private readonly log: (line: string) => void,
  ) {}

  /** A part whose rows go back without these fields, told as the first of them do. */
  of(part: P, { closed, gone }: Pick<FieldsToRestore, 'closed' | 'gone'>): void {
    if (closed.length + gone.length > 0) this.parts.set(part, { closed, gone });
  }

  /**
   * What a slice is noted put back but for as soon as its rows are written
   * (`notePutBack`): the fields the org refused a value of, and these, until
   * {@link compare} has read them. Noted whole, the slices of a restore that
   * stopped, failed or was killed before that were never taken up again, and
   * a set ended in success over records that kept another value there.
   */
  putBackBut(part: P, refused: ReadonlySet<string>): ReadonlySet<string> {
    const fields = this.parts.get(part);
    if (!fields) return refused;
    this.noted.set(part, refused);
    return new Set([...refused, ...fields.closed, ...fields.gone]);
  }

  /**
   * What a restore stopped, or failed, before {@link compare} says of these
   * fields: the records it had come to went back without them, and nothing
   * tells what the org holds there. Undefined when none is left to compare.
   */
  notCompared(): string | undefined {
    const fields = this.toCompare();
    if (fields.length === 0) return undefined;
    const [were, them] = fields.length === 1 ? ['was', 'it'] : ['were', 'them'];
    return (
      `${fields.join(', ')} ${were} not written, and not compared with the backup: ` +
      `${this.values.again} compares ${them} once it has written the rest, and names each record ` +
      'that holds another value.'
    );
  }

  /**
   * What is added to "already held the backup's values" of the records the
   * restore did not write: compared in the fields it writes alone, one may be
   * named for another. Empty when none is short of a value, nor left to compare.
   */
  inWhichFields(): string {
    return this.values.total() > 0 || this.parts.size > 0
      ? ' in every field this restore writes'
      : '';
  }

  /** The same by code, for the page to say it in the interface language; empty when none is left. */
  notComparedNotice(): Partial<RestoreNotice> {
    const fields = this.toCompare();
    if (fields.length === 0) return {};
    const params = { count: fields.length, fields: fields.join(', ') };
    return this.values.ofRun
      ? { code: 'RESTORE_SYNC_FIELDS_NOT_COMPARED', params }
      : { code: 'RESTORE_FIELDS_NOT_COMPARED', params };
  }

  /** The fields left to compare, `Object.Field`, each once whatever the parts that hold it. */
  private toCompare(): string[] {
    const fields = new Set<string>();
    for (const [{ objectApiName }, { closed, gone }] of this.parts) {
      for (const field of [...closed, ...gone]) fields.add(`${objectApiName}.${field}`);
    }
    return [...fields].sort();
  }

  /** Name every record that holds another value than its backup in one of them. */
  async compare(reads: LeftAsHeldReads<P>): Promise<void> {
    for (const [part, fields] of this.parts) {
      const before = this.values.total();
      const short = new Set<string>();
      for await (const rows of await reads.rows(part)) {
        await this.batch(part.objectApiName, rows, fields, reads, short);
      }
      this.parts.delete(part);
      const more = this.values.total() - before;
      if (short.size > 0) {
        this.log(
          `[WARN] Rollback on ${part.objectApiName}: ${more} record(s) hold, or may hold, another ` +
            `value than the backup's in ${[...short].sort().join(', ')}, which the restore does ` +
            'not write',
        );
      }
      if (!part.slice) continue;
      const { index, state, restoredBut } = part.slice;
      const result = reads.results?.find((slice) => slice.index === index);
      if (result && more > 0) result.valuesRefused = (result.valuesRefused ?? 0) + more;
      // One with rows refused now, or held otherwise, is taken up again all the
      // same: of one put back before, what it lacks now is noted alone.
      const again = state === 'restored' && short.size > 0;
      const refused = this.noted.get(part) ?? (again ? (restoredBut?.fields ?? []) : undefined);
      if (!reads.set || refused === undefined) continue;
      notePutBack(reads.set.of, part.slice, new Set([...refused, ...short]));
      reads.set.save(reads.set.of);
    }
  }

  private async batch(
    objectApiName: string,
    rows: readonly Row[],
    { closed, gone }: Pick<FieldsToRestore, 'closed' | 'gone'>,
    reads: LeftAsHeldReads<P>,
    short: Set<string>,
  ): Promise<void> {
    const leave = (row: Row, fields: string[], why: ValueLeftOut, reason: string): void => {
      for (const field of fields) short.add(field);
      this.values.leave(objectApiName, row, fields, why, reason);
    };
    for (const row of rows) leave(row, filled(row, gone), 'notInOrg', NOT_IN_ORG);
    if (closed.length === 0) return;
    // Of a Sync run's backup, a record keeps the fields the run wrote it alone.
    const keptOf = (row: Row): string[] => closed.filter((field) => field in row);
    const notCompared = (row: Row, fields: string[], why: string): void =>
      leave(row, fields, 'notCompared', `${USER} may not write it, and ${why}`);
    const read = reads.stopped()
      ? { unread: 'the restore was stopped' }
      : await rowsToRestore(
          reads.org,
          objectApiName,
          rows.map((row) => ({
            Id: row.Id,
            ...Object.fromEntries(keptOf(row).map((field) => [field, row[field]])),
          })),
        );
    if (read.unread !== undefined) {
      // An empty value of the backup too: the org may hold one there now.
      const why = `it was not compared with the backup's value: ${read.unread}`;
      for (const row of rows) notCompared(row, keptOf(row), why);
      return;
    }
    if (!('differs' in read) || !read.differs) return;
    const masked = new Set(await reads.readMasked(objectApiName));
    for (const row of rows) {
      const differs = read.differs.get(String(row.Id).slice(0, 15)) ?? [];
      const hidden = differs.filter((field) => masked.has(field));
      for (const field of differs) {
        if (!masked.has(field)) leave(row, [field], 'notWritable', notWritable(field));
      }
      notCompared(
        row,
        hidden,
        `reads it masked: ${encryptedViewWords(reads.readMasked.unread?.(), 'that user')}`,
      );
    }
  }
}
