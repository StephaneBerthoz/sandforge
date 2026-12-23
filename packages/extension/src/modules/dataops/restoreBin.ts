/**
 * What a restore brings back from the recycle bin before it writes.
 *
 * A record deleted since its backup is refused by an update — "entity is
 * deleted" — until it is brought back, with its Id and whatever pointed at it.
 * One that went along with its parent does not come back on its own: the org
 * answers that it is not in the bin, until the parent comes back and takes it
 * along. A backup keeps its objects in the order they were asked, contacts
 * before accounts as often as not: gone over in that order, the contacts of a
 * deleted account were refused, then came back with the account, reported as
 * rejected and without the backup's values. So the objects a record points at
 * come back before it does.
 */

import type { Connection } from 'jsforce';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { insertionGroups } from '../../core/common/insertionOrder.js';
import type { BackupRecord } from './BackupRecordStore.js';
import { idLists, RECORDS_PER_CALL } from './RecordRemoval.js';

/** Reads the fields of an object, as a describe answers them. */
type DescribeLookups = (
  objectApiName: string,
) => Promise<{ fields: ReadonlyArray<{ referenceTo?: string[] | null }> }>;

/**
 * Per object of a backup, in lower case, the others of the backup its records
 * point at. An object the org does not describe points at none.
 */
export async function parentsAmong(
  objects: readonly string[],
  describe: DescribeLookups,
): Promise<Map<string, Set<string>>> {
  const names = new Map(objects.map((name) => [name.toLowerCase(), name]));
  const parents = new Map<string, Set<string>>();
  for (const [key, name] of names) {
    const described = names.size > 1 ? await describe(name).catch(() => undefined) : undefined;
    const pointed = (described?.fields ?? [])
      .flatMap((field) => field.referenceTo ?? [])
      .map((parent) => parent.toLowerCase());
    parents.set(key, new Set(pointed.filter((parent) => parent !== key && names.has(parent))));
  }
  return parents;
}

/**
 * The parts of a backup whose deleted records are brought back, each once: a
 * part after every part of the objects it points at, however far up.
 */
export class PartsBroughtBack<Part extends { objectApiName: string }> {
  private readonly done = new Set<Part>();
  /** Records brought back so far. */
  total = 0;

  /**
   * @param parts - The objects of a backup, or the slices of a set.
   * @param parents - What {@link parentsAmong} read of its objects.
   * @param bringBack - Brings back the deleted records of one part; how many came back.
   */
  constructor(
    private readonly parts: readonly Part[],
    private readonly parents: ReadonlyMap<string, ReadonlySet<string>>,
    private readonly bringBack: (part: Part) => Promise<number>,
  ) {}

  /** Bring back what `part` holds, and first what the objects it points at hold. */
  async before(part: Part): Promise<void> {
    const above = this.above(part.objectApiName.toLowerCase());
    for (const object of above) {
      for (const parent of this.parts) {
        if (parent.objectApiName.toLowerCase() === object) await this.once(parent);
      }
    }
    await this.once(part);
  }

  private async once(part: Part): Promise<void> {
    if (this.done.has(part)) return;
    this.done.add(part);
    this.total += await this.bringBack(part);
  }

  /** The objects above `object`, parents first. */
  private above(object: string): string[] {
    const found = new Map<string, ReadonlySet<string>>();
    const visit = (name: string): void => {
      for (const parent of this.parents.get(name) ?? []) {
        if (parent === object || found.has(parent)) continue;
        found.set(parent, this.parents.get(parent) ?? new Set());
        visit(parent);
      }
    };
    visit(object);
    return insertionGroups(found).flat();
  }
}

/**
 * Bring back, from the recycle bin, the records of `batches` deleted since
 * they were backed up.
 *
 * A record no longer in the recycle bin cannot come back with its Id; the
 * write that follows reports it as refused, which is what it is. An object
 * whose rows cannot be read with the deleted ones, or a record the bin will
 * not give back, is likewise left to that write and its report.
 *
 * @param batches - The backup's records of the object, read a batch at a
 *   time: every one is brought back before any is written, so a row pointing
 *   at another of the same object finds it there.
 * @param hooks - `before` is told the records of a call just before it goes:
 *   they come back with the values they were deleted with.
 * @returns How many came back.
 */
export async function bringBackDeleted(
  conn: Pick<Connection, 'query' | 'soap'>,
  objectApiName: string,
  batches: AsyncIterable<readonly BackupRecord[]>,
  hooks: {
    stopped: () => boolean;
    log: (line: string) => void;
    before?: (ids: readonly string[]) => Promise<void>;
  },
): Promise<number> {
  const deleted: string[] = [];
  for await (const batch of batches) {
    if (hooks.stopped()) return 0;
    const ids = batch.map((row) => row.Id).filter((id): id is string => typeof id === 'string');
    if (ids.length === 0) continue;
    const [list] = idLists(ids, ids.length);
    try {
      const { records } = await conn.query<{ Id: string }>(
        `SELECT Id FROM ${objectApiName} WHERE Id IN (${list}) AND IsDeleted = true`,
        { scanAll: true },
      );
      deleted.push(...records.map((row) => row.Id));
    } catch (err: unknown) {
      hooks.log(
        `[WARN] Rollback on ${objectApiName}: could not look for deleted records — ${extractErrorMessage(err)}`,
      );
      return 0;
    }
  }
  let back = 0;
  for (let at = 0; at < deleted.length && !hooks.stopped(); at += RECORDS_PER_CALL) {
    const call = deleted.slice(at, at + RECORDS_PER_CALL);
    await hooks.before?.(call);
    const answers = await conn.soap.undelete(call);
    back += answers.filter((answer) => answer.success).length;
  }
  return back;
}
