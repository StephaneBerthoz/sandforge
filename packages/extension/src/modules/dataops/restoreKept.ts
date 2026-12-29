/**
 * What a restore of DataOps keeps for the checkpoints of the org it writes to
 * (`checkpoint/maskingsLeft.ts`): before it writes an object, that the values
 * the backup read go back, those of a masking that held as it was read among
 * them; and once it proved it put back all a masking wrote over, that nothing
 * of that masking is left.
 *
 * Proven is little: every row of the backup written, or held already, each
 * read again as written. Of a run, its snapshot has to hold the rows it
 * masked, which the run says of itself or the digest of the rows put back
 * tells. Of a set of slices, every slice of it has to be back: those of the
 * restore that ends, and those an earlier one wrote, read again
 * (`slices/restoredInParts.ts`), as someone may have changed them since, and
 * slices put back in another order than a whole restore's leave values masked
 * (`slices/restoreOrder.ts`).
 */

import { markDataChange, maskedLeftOf, type DataChange } from '../checkpoint/dataChangeMarks.js';
import { keepDataChange, maskingLeftOf, type DataChangeOrg } from './dataChangesKept.js';
import { runOfSnapshot } from './maskingVerification.js';
import type { NotReadBackAnswer } from './restoreDiff.js';
import { RowsDigest } from './rowsDigest.js';
import { isPutBack, type BackupSet, type BackupSlice } from './slices/backupSet.js';
import { slicesToRestore } from './slices/restoreOrder.js';

/** The backup a restore writes back. */
export interface RestoredBackup {
  operationId: string;
  /** When its read began, this machine's clock; absent when its entry does not say. */
  readFrom?: string;
  /** When its read ended, or a set was begun; absent when its entry does not say. */
  timestamp?: string;
  /** Of one in slices, its set. */
  set?: BackupSet;
}

/** What the previews of the org still count of a masking whose backup is all back. */
export interface MaskingLeft {
  /** The run, or the set, that masked. */
  of: string;
  inSlices: boolean;
  /** The fields that still count as masked: none once it is lifted. */
  fields: string[];
  /** Of them, those the backup went back without, when there are any: the org lets no one write them. */
  leftOut?: string[];
  /** Of them, those the org refused a value of, on a few records: the others hold their first one. */
  refused?: string[];
  /** Set when all of it was written and some of it not read back as written, and why. */
  unproven?: Unproven;
}

/** What a restore wrote and could not all read back: nothing proves it lifts a masking. */
export interface Unproven {
  /** The encrypted fields its user reads masked, when it is for them. */
  readMasked?: NotReadBackAnswer;
}

/** What a restore keeps as it goes: see the head of the file. */
export class RestoreKept {
  /** Per object, the fields that go back, and the rows. */
  private readonly put = new Map<string, { fields: Set<string>; rows: RowsDigest }>();
  /** The fields the rows went back without, `object.field` in lower case. */
  private readonly without = new Set<string>();
  /** The fields the org refused a value of, `object.field` in lower case. */
  private readonly notTaken = new Set<string>();
  private readonly begun = new Set<string>();
  /** When it began to write. */
  private began: string | undefined;

  /**
   * @param org - The org it writes to, asked for as each line is kept.
   * @param keep - Where a line is kept: the default store unless a test says.
   * @param read - Where what is left of a masking is read, the same way.
   */
  constructor(
    private readonly backup: RestoredBackup,
    private readonly org: () => DataChangeOrg,
    private readonly log: (line: string) => void,
    private readonly keep: typeof markDataChange = markDataChange,
    private readonly read: typeof maskedLeftOf = maskedLeftOf,
  ) {}

  /**
   * Rows of `objectApiName` as the backup holds them, whether the org held
   * them already or not, and the fields they go back without, in lower case.
   */
  rows(
    objectApiName: string,
    rows: ReadonlyArray<Record<string, unknown>>,
    leftOut: ReadonlySet<string>,
  ): void {
    const put = this.put.get(objectApiName) ?? { fields: new Set(), rows: new RowsDigest() };
    this.put.set(objectApiName, put);
    for (const name of leftOut) this.without.add(`${objectApiName}.${name}`.toLowerCase());
    for (const row of rows) {
      put.rows.add(String(row.Id));
      for (const name of Object.keys(row)) {
        if (name === 'Id' || name === 'attributes' || leftOut.has(name.toLowerCase())) continue;
        put.fields.add(`${objectApiName}.${name}`);
      }
    }
  }

  /**
   * As it ends, the fields the org refused a value of, `Object.Field`: a
   * record still holds its masked one there, and they go on counting.
   */
  refused(fields: readonly string[]): void {
    for (const field of fields) this.notTaken.add(field.toLowerCase());
  }

  /** Before each write of `objectApiName`, its rows told: kept once. */
  async beforeWrite(objectApiName: string): Promise<void> {
    if (this.begun.has(objectApiName)) return;
    this.begun.add(objectApiName);
    this.began ??= new Date().toISOString();
    const { timestamp, set } = this.backup;
    // An entry that says when its read began says when it ended too.
    const { readFrom = timestamp } = this.backup;
    // A set's slices were read one after the other, until the last.
    const until = set
      ? set.objects.flatMap((o) => o.slices.flatMap((slice) => slice.takenAt ?? [])).sort()
      : [];
    const undated = { from: new Date(0).toISOString(), to: new Date().toISOString() };
    await this.line({
      kind: 'restoring',
      ...(readFrom === undefined ? undated : { from: readFrom }),
      ...(readFrom !== timestamp ? { to: timestamp } : {}),
      ...(until.length > 0 ? { to: until.at(-1) } : {}),
      fields: [...(this.put.get(objectApiName)?.fields ?? [])],
    });
  }

  /**
   * As it ends: what it gave back of the masking its backup was kept by.
   *
   * @param whole - Whether every row of what it wrote went back, and was read
   *   again as written; why not, when it all went back and was not all read again.
   * @param parts - What it wrote, each with its slice for a set's.
   * @param others - Of a set put back a few slices at a time, once every slice
   *   is back, whether those it did not write were read again as they were
   *   before the masking (`slices/restoredInParts.ts`).
   * @returns What is left of that masking, once all of it was put back.
   */
  async ended(
    whole: boolean | Unproven,
    parts: ReadonlyArray<{ slice?: BackupSlice }>,
    others?: boolean,
  ): Promise<MaskingLeft | undefined> {
    const { operationId, set } = this.backup;
    const run = set === undefined ? runOfSnapshot(operationId) : undefined;
    const unproven = typeof whole === 'object' ? whole : undefined;
    const back =
      set?.kind === 'masking' &&
      (others ??
        slicesToRestore(set).every(
          (of) => holds(parts, of.slice) || (unproven && isPutBack(of.slice)),
        ));
    const of = run ?? (back || others === false ? set?.setId : undefined);
    if (!whole || of === undefined) return undefined;
    const put = [...this.put];
    const fields = put
      .flatMap(([, { fields: named }]) => [...named])
      .filter((field) => !this.notTaken.has(field.toLowerCase()));
    if (fields.length > 0 && others !== false && !unproven) {
      await this.line({
        kind: 'restored',
        fields,
        ...(run === undefined
          ? { set: of }
          : {
              run,
              rows: Object.fromEntries(put.map(([object, { rows }]) => [object, rows.toString()])),
            }),
        ...(this.began !== undefined ? { began: this.began } : {}),
      });
    }
    const left = await maskingLeftOf(this.org(), of, this.read);
    // Lifted before, it says nothing of what this one could not read back.
    if (left === undefined || (unproven && left.length === 0)) return undefined;
    const leftOut = left.filter((field) => this.without.has(field.toLowerCase()));
    const refused = left.filter((field) => this.notTaken.has(field.toLowerCase()));
    return {
      of,
      inSlices: run === undefined,
      fields: left,
      ...(leftOut.length > 0 ? { leftOut } : {}),
      ...(refused.length > 0 ? { refused } : {}),
      ...(unproven ? { unproven } : {}),
    };
  }

  private line(change: DataChange): Promise<void> {
    const what = `dataops:rollback of ${this.backup.set?.setId ?? this.backup.operationId}`;
    return keepDataChange(this.org(), change, this.log, what, this.keep);
  }
}

function holds(parts: ReadonlyArray<{ slice?: BackupSlice }>, slice: BackupSlice): boolean {
  return parts.some((part) => part.slice?.index === slice.index);
}
