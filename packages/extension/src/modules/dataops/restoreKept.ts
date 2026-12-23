/**
 * What a restore of DataOps keeps for the checkpoints of the org it writes to
 * (`checkpoint/maskingsLeft.ts`): before it writes an object, that the values
 * the backup read go back, those of a masking that held as it was read among
 * them; and once it proved it put back all a masking wrote over, that nothing
 * of that masking is left.
 *
 * Proven is little: every row of the backup written, or held already, each
 * read again as written. Of a run, its snapshot has to hold the rows it
 * masked, which the digest of the rows put back tells. Of a set of slices, one
 * restore has to put back every slice of it: of those an earlier one wrote,
 * only that the org took them is known, and slices put back in another order
 * than a whole restore's leave values masked (`slices/restoreOrder.ts`).
 */

import { markDataChange, type DataChange } from '../checkpoint/dataChangeMarks.js';
import { keepDataChange, type DataChangeOrg } from './dataChangesKept.js';
import { runOfSnapshot } from './maskingVerification.js';
import { RowsDigest } from './rowsDigest.js';
import type { BackupSet, BackupSlice } from './slices/backupSet.js';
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

/** What a restore keeps as it goes: see the head of the file. */
export class RestoreKept {
  /** Per object, the fields that go back, and the rows. */
  private readonly put = new Map<string, { fields: Set<string>; rows: RowsDigest }>();
  private readonly begun = new Set<string>();
  /** When it began to write. */
  private began: string | undefined;

  /**
   * @param org - The org it writes to, asked for as each line is kept.
   * @param keep - Where a line is kept: the default store unless a test says.
   */
  constructor(
    private readonly backup: RestoredBackup,
    private readonly org: () => DataChangeOrg,
    private readonly log: (line: string) => void,
    private readonly keep: typeof markDataChange = markDataChange,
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
    for (const row of rows) {
      put.rows.add(String(row.Id));
      for (const name of Object.keys(row)) {
        if (name === 'Id' || name === 'attributes' || leftOut.has(name.toLowerCase())) continue;
        put.fields.add(`${objectApiName}.${name}`);
      }
    }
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
   *   again as written.
   * @param parts - What it wrote, each with its slice for a set's.
   */
  async ended(whole: boolean, parts: ReadonlyArray<{ slice?: BackupSlice }>): Promise<void> {
    const { operationId, set } = this.backup;
    const run = set === undefined ? runOfSnapshot(operationId) : undefined;
    const undone =
      set?.kind === 'masking' && slicesToRestore(set).every((of) => holds(parts, of.slice));
    if (!whole || (run === undefined && !undone)) return;
    const put = [...this.put];
    const fields = put.flatMap(([, { fields: named }]) => [...named]);
    if (fields.length === 0) return;
    await this.line({
      kind: 'restored',
      fields,
      ...(run === undefined
        ? { set: set?.setId }
        : {
            run,
            rows: Object.fromEntries(put.map(([object, { rows }]) => [object, rows.toString()])),
          }),
      ...(this.began !== undefined ? { began: this.began } : {}),
    });
  }

  private line(change: DataChange): Promise<void> {
    const what = `dataops:rollback of ${this.backup.set?.setId ?? this.backup.operationId}`;
    return keepDataChange(this.org(), change, this.log, what, this.keep);
  }
}

function holds(parts: ReadonlyArray<{ slice?: BackupSlice }>, slice: BackupSlice): boolean {
  return parts.some((part) => part.slice?.index === slice.index);
}
