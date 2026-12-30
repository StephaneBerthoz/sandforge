/**
 * A backup's rows written back, each without the values the org refuses.
 *
 * Two contacts of Salesforce's own sample data hold an address it does not
 * take: `someone@expressl&t.net`, `INVALID_EMAIL_ADDRESS`. A masking replaced
 * it, and the restore of its backup was refused both whole: their names and
 * their phones stayed masked with their address, nothing said which records
 * they were, and the same line again was refused the same way. A row refused
 * on fields the org names is written again without them, until it goes in or
 * the org names no other, and each field left is said with why and the Ids.
 *
 * A field left out that the org holds as the backup does is not missing: the
 * address was refused in a row that changed another field alone.
 */

import type { DataOpsRollbackResponse, ValueLeftOut, ValueRefused } from '@sandforge/shared';
import { valueRefusedOn } from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { fieldsRefused, refusedWords, ValuesRefused } from '../../core/common/fieldsRefused.js';
import type { RowsToRestore } from './restoreDiff.js';

type Row = Record<string, unknown>;

/** What the org answered of a row, as jsforce gives it. */
export interface RowAnswer {
  success: boolean;
  errors?: unknown[];
}

/** What came of the rows of one write. */
export interface RowsPutBack {
  /** The rows the org took, each as it was sent: without the values it refused. */
  saved: Row[];
  /** The rows it refused for what is no field of theirs, with its errors. */
  refused: Array<{ row: Row; errors: unknown[] | undefined }>;
  /** How many records of these the org did not take a value of. */
  short: number;
  /** Of them, those with nothing else to put back: written in no way. */
  alone: number;
  /** The fields whose value it refused, on one record or more. */
  shortOf: string[];
}

/** How one write goes. */
export interface PutBackCall {
  /** Writes rows in one call: an answer a row, in their order. */
  send(rows: Row[]): Promise<RowAnswer[]>;
  /** Of the rows, the fields the org holds otherwise, when they were compared (`RowsToRestore`). */
  differs: RowsToRestore['differs'];
  /** Compares rows with what the org holds, for those that were not. */
  compare(rows: Row[]): Promise<RowsToRestore>;
}

/** The answer's part on the values refused. */
type Answer = NonNullable<DataOpsRollbackResponse['payload']['valuesRefused']>;

/** A record by its first fifteen characters, as `restoreDiff` keys it. */
function keyOf(row: Row): string {
  return String(row.Id).slice(0, 15);
}

/** The fields a row writes. */
function fieldsOf(row: Row): string[] {
  return Object.keys(row).filter((field) => field.toLowerCase() !== 'id');
}

/** Of the fields left out of each row, those the org holds otherwise than the backup. */
async function missingOf(
  leftOut: ReadonlyMap<Row, ReadonlyArray<{ fields: string[] }>>,
  differs: RowsToRestore['differs'],
  compare: PutBackCall['compare'],
): Promise<Map<Row, Set<string>>> {
  const missing = new Map<Row, Set<string>>();
  /** Written without having been compared: every row of the backup, or one the read did not find. */
  const unread: Array<{ row: Row; sent: Row }> = [];
  for (const [row, left] of leftOut) {
    const fields = left.flatMap((of) => of.fields);
    const changes = differs?.get(keyOf(row));
    missing.set(row, new Set(changes ? fields.filter((f) => changes.includes(f)) : fields));
    if (!changes) {
      unread.push({
        row,
        sent: { Id: row.Id, ...Object.fromEntries(fields.map((f) => [f, row[f]])) },
      });
    }
  }
  if (unread.length === 0) return missing;
  const read = await compare(unread.map(({ sent }) => sent));
  if (read.unread !== undefined) return missing;
  const still = new Set(read.write.map(keyOf));
  for (const { row } of unread) {
    const held = read.differs?.get(keyOf(row));
    if (!still.has(keyOf(row))) missing.set(row, new Set());
    else if (held) missing.set(row, new Set(held));
  }
  return missing;
}

/** The values a restore could not put back, over all it writes: see the head of the file. */
export class ValuesNotPutBack {
  private readonly values = new ValuesRefused();
  /** Those the org was not asked to take: see {@link leave}. */
  private readonly left = new ValuesRefused();
  /** Of them, the amounts of prices that take the org's: said with what to do of their own. */
  private readonly atStandard = new ValuesRefused();
  /** The records short of a value, for either, and of which fields. */
  private readonly records = new Map<string, Set<string>>();
  /** The records the org refused whole, or that were left as someone changed them. */
  private readonly whole = new Set<string>();
  /** Records nothing else of which was to be put back. */
  private nothingElse = 0;
  /** The restore that takes up again what this one left: once written, a record reads as changed since its Sync run. */
  readonly again: string;

  /** @param ofRun - Whether it leaves the records changed since the Sync run its backup is of. */
  constructor(
    private readonly log: (line: string) => void,
    readonly ofRun = false,
  ) {
    this.again = ofRun
      ? 'a restore that includes the records changed since the Sync run'
      : 'the same restore';
  }

  /**
   * Write `rows` back, those refused on some of their values again without
   * them. The first call's failure is thrown; one of a later call leaves its
   * rows refused with why, those before it being written.
   */
  async write(
    objectApiName: string,
    rows: readonly Row[],
    { send, differs, compare }: PutBackCall,
  ): Promise<RowsPutBack> {
    const saved: Row[] = [];
    const refused: RowsPutBack['refused'] = [];
    /** What each row went, or stays, without: the fields, and why. */
    const leftOut = new Map<Row, Array<{ fields: string[]; why: string }>>();
    const written = new Set<Row>();
    let sending = rows.map((row) => ({ row, sent: row }));
    for (let first = true; sending.length > 0; first = false) {
      let answers: RowAnswer[];
      try {
        answers = await send(sending.map(({ sent }) => sent));
      } catch (err: unknown) {
        if (first) throw err;
        const errors = [extractErrorMessage(err)];
        for (const { row } of sending) {
          leftOut.delete(row);
          refused.push({ row, errors });
        }
        break;
      }
      const again: typeof sending = [];
      sending.forEach(({ row, sent }, at) => {
        const answer = answers[at] ?? { success: false };
        if (answer.success) {
          written.add(row);
          saved.push(sent);
          return;
        }
        const fields = fieldsRefused(answer.errors, sent);
        if (fields.length === 0) {
          leftOut.delete(row);
          refused.push({ row, errors: answer.errors });
          return;
        }
        const why = refusedWords(answer.errors, sent, fields);
        leftOut.set(row, [...(leftOut.get(row) ?? []), { fields, why }]);
        const rest = Object.fromEntries(
          Object.entries(sent).filter(([field]) => !fields.includes(field)),
        );
        // Written again only for a value the org holds otherwise.
        const changes = differs?.get(keyOf(row)) ?? fieldsOf(rest);
        if (changes.some((field) => field in rest)) again.push({ row, sent: rest });
      });
      sending = again;
    }
    for (const { row } of refused) this.whole.add(keyOf(row));
    const missing = await missingOf(leftOut, differs, compare);
    let short = 0;
    let alone = 0;
    const shortOf = new Set<string>();
    for (const [row, left] of leftOut) {
      const lacks = missing.get(row) ?? new Set<string>();
      if (lacks.size === 0) {
        // Held as the backup has it: refused for a value it would not have changed.
        if (!written.has(row)) saved.push({ Id: row.Id });
        continue;
      }
      short++;
      if (!written.has(row)) alone++;
      for (const { fields, why } of left) {
        const kept = fields.filter((field) => lacks.has(field));
        this.values.add(objectApiName, String(row.Id), kept, why);
        this.lacks(row, kept);
        for (const field of kept) shortOf.add(field);
      }
    }
    if (short > 0)
      this.say(
        objectApiName,
        [...leftOut.keys()].filter((row) => missing.get(row)?.size),
      );
    this.nothingElse += alone;
    return { saved, refused, short, alone, shortOf: [...shortOf] };
  }

  /** Every record of one write in the log, whatever the answer has room for. */
  private say(objectApiName: string, rows: readonly Row[]): void {
    this.log(
      `[WARN] Rollback on ${objectApiName}: the org refused values of ${rows.length} record(s), ` +
        `their other fields put back: ${rows.map((row) => String(row.Id)).join(', ')}`,
    );
  }

  /**
   * A record that keeps what it holds in fields the restore sends for none
   * (`leftAsHeld.ts`), or a price the amount of the org's standard one
   * (`restorePrices.ts`), and why.
   */
  leave(
    objectApiName: string,
    row: Row,
    fields: readonly string[],
    leftOut: ValueLeftOut,
    reason: string,
  ): void {
    if (fields.length === 0) return;
    const left = leftOut === 'standardPrice' ? this.atStandard : this.left;
    left.add(objectApiName, String(row.Id), fields, reason, leftOut);
    this.lacks(row, fields);
  }

  /** Note the fields a record is short of. */
  private lacks(row: Row, fields: readonly string[]): void {
    const before = this.records.get(keyOf(row));
    this.records.set(keyOf(row), new Set([...(before ?? []), ...fields]));
  }

  /** Whether any of `fields` of a record did not go back to it, as far as this tells. */
  leftShort(id: string, fields: readonly string[]): boolean {
    const lacks = this.records.get(keyOf({ Id: id }));
    return this.whole.has(keyOf({ Id: id })) || fields.some((field) => lacks?.has(field));
  }

  /** How many records are short of a value. */
  total(): number {
    return this.records.size;
  }

  /** The fields a value of which did not go back, `Object.Field`. */
  fields(): string[] {
    return [...new Set(this.list().map((v) => `${v.objectApiName}.${v.field}`))].sort();
  }

  /** Per field and reason, those the org refused first. */
  private list(): ValueRefused[] {
    return [...this.values.list(), ...this.left.list(), ...this.atStandard.list()];
  }

  /** What the answer carries; undefined when the org took them all. */
  answer(): Answer | undefined {
    if (this.total() === 0) return undefined;
    return {
      total: this.total(),
      ...(this.nothingElse > 0 ? { nothingElse: this.nothingElse } : {}),
      fields: this.list(),
    };
  }

  /** Of the records short of a value it no longer takes, that their other fields are back, where they had any. */
  private othersPutBack(): string {
    if (this.nothingElse >= this.values.total()) return '';
    const but =
      this.nothingElse > 0 ? ` but for ${this.nothingElse} with no other to put back` : '';
    return `, their other fields put back${but}`;
  }

  /** What the restore's message adds, `; …`: the fields, the records, why, and what to do. */
  sentence(): string {
    const said = (values: readonly ValueRefused[]): string =>
      values.map((value) => `${valueRefusedOn(value)} (${value.reason})`).join('; ');
    const refused = this.values.list();
    const left = this.left.list();
    const prices = this.atStandard.total();
    return (
      (refused.length > 0
        ? `; ${this.values.total()} left short of a value the org no longer takes` +
          // Asked again, a restore finds them with their other fields back already.
          `${this.othersPutBack()} — ` +
          `${said(refused)}. They keep what that field held: give it a value the org takes by ` +
          'hand, the backup keeps the one from before'
        : '') +
      (left.length > 0
        ? `; ${this.left.total()} keep what the org holds in a field this restore does not write ` +
          `— ${said(left)}. The backup keeps the values: once that user may edit a field people ` +
          `fill in, ${this.again} puts it back`
        : '') +
      (prices > 0
        ? `; ${prices} price(s) that use the standard price (UseStandardPrice) hold the amount of ` +
          "that one in the org and not the backup's, as Salesforce requires — " +
          `${this.atStandard.list().map(valueRefusedOn).join('; ')}. To put it back, give the ` +
          'standard price of the product the amount of the backup, then run ' +
          this.again
        : '')
    );
  }
}
