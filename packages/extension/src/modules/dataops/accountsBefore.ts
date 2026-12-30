/**
 * The names the accounts had before the run a resume carries on masked them.
 *
 * The texts of the people go after the accounts, a contact's title: a run
 * holds, for them, the names it writes over. A resume finds the accounts
 * masked already: it took the made-up name for the real one, looked for that
 * one in "Gérante de Quorvath Reliures", and said nothing of it. The names are
 * in the values the run kept before it wrote: its snapshot, or, of a set, the
 * backup of each slice of the accounts. A run that kept none, or whose file no
 * longer gives back what it kept, leaves names the resume does not know: it
 * says so, and ends partial.
 *
 * An account can have been given another name between the read of its backup
 * and its masking: the titles of its contacts say the one or the other, and
 * both are looked for ({@link accountsRenamed}).
 */

import type { MaskingCheckpoint, MaskingProgress } from './MaskingCheckpointStore.js';
import type { BackupSet } from './slices/backupSet.js';
import { whatComesBack, type SnapshotRows } from './snapshotRows.js';

type Rows = ReadonlyArray<Record<string, unknown>>;

/** The accounts masked before a run that carries another on. */
export interface AccountsBefore {
  /**
   * Those the run kept, as they were, a batch at a time; absent when it kept
   * no value.
   *
   * @throws Once they end, when some it kept did not come: why.
   */
  kept?: () => AsyncIterable<Rows>;
  /**
   * Set where the run masks again records that may be masked already: where it
   * carries on from was made again from what the run before kept of itself.
   */
  again?: true;
}

/** Where a run keeps the values it writes over: its set, or its snapshot. */
export interface KeptIn {
  set?: Pick<BackupSet, 'objects'> | undefined;
  snapshotId?: string | undefined;
}

/** The values a backup holds of one field, by record. */
export type ValuesHeld = ReadonlyMap<string, readonly unknown[]>;

/** Where the values of the accounts were kept: the backups that hold them, and how many each does. */
type Kept = ReadonlyArray<{ snapshotId: string; rows: number | undefined }>;

const isTheAccounts = ({ objectApiName }: { objectApiName: string }): boolean =>
  objectApiName.toLowerCase() === 'account';

/** Whether a run wrote some of an object, as its checkpoint says. */
const isBegun = ({ done, afterId, refused, unconfirmed }: MaskingProgress): boolean =>
  done || afterId !== undefined || refused.length > 0 || (unconfirmed ?? []).length > 0;

/**
 * The accounts masked before a run that carries `resumed` on; undefined where
 * it masked none, or for a run that carries none on.
 *
 * @param keptIn - The set of a run in slices, or the snapshot of one of whole objects.
 * @param rowsOf - What a backup kept, and gives back now.
 */
export function accountsBefore(
  resumed: Pick<MaskingCheckpoint, 'objects' | 'rebuilt'> | undefined,
  keptIn: KeptIn,
  rowsOf: (snapshotId: string) => SnapshotRows,
): AccountsBefore | undefined {
  const { set, snapshotId } = keptIn;
  if (!resumed) return undefined;
  const again = resumed.rebuilt ? { again: resumed.rebuilt } : {};
  if (set) {
    const accounts = set.objects.find(isTheAccounts);
    const slices = (accounts?.slices ?? []).filter(({ state }) => state !== 'pending');
    if (!accounts || slices.length === 0) return undefined;
    return { ...again, kept: () => everyPart(slices, accounts.objectApiName, rowsOf) };
  }
  const accounts = resumed.objects.find(isTheAccounts);
  if (!accounts || !(resumed.rebuilt || isBegun(accounts))) return undefined;
  const { objectApiName } = accounts;
  if (snapshotId === undefined) return again;
  const whole = [{ snapshotId, rows: rowsOf(snapshotId).kept(objectApiName) }];
  return { ...again, kept: () => everyPart(whole, objectApiName, rowsOf) };
}

/**
 * The other names of the accounts someone renamed before they were masked, by
 * {@link idKey}: what their backups hold of each, the first name and those
 * found since. Read each time: a run finds some as it goes over the accounts.
 *
 * @param objects - The objects of the run.
 * @param keptIn - As of {@link accountsBefore}.
 * @param heldOf - What a backup holds of a field, of the records changed since it was read.
 * @returns Undefined for a run that kept no value, or that masks no account.
 */
export function accountsRenamed(
  objects: ReadonlyArray<{ objectApiName: string }>,
  { set, snapshotId }: KeptIn,
  heldOf: (snapshotId: string, objectApiName: string, field: string) => Promise<ValuesHeld>,
): (() => Promise<ValuesHeld>) | undefined {
  const accounts = objects.find(isTheAccounts);
  if (!accounts || (!set && snapshotId === undefined)) return undefined;
  const { objectApiName } = accounts;
  return async () => {
    const slices = set?.objects.find(isTheAccounts)?.slices ?? [];
    const parts = set ? slices.filter(({ state }) => state !== 'pending') : [{ snapshotId }];
    const names = new Map<string, readonly unknown[]>();
    for (const part of parts) {
      const held = await heldOf(String(part.snapshotId), objectApiName, 'Name');
      for (const [key, values] of held) names.set(key, [...(names.get(key) ?? []), ...values]);
    }
    return names;
  };
}

/** The rows of every part, one that comes back short said once the others were given. */
async function* everyPart(
  parts: Kept,
  objectApiName: string,
  rowsOf: (snapshotId: string) => SnapshotRows,
): AsyncGenerator<Rows> {
  let why: string | undefined;
  for (const { snapshotId, rows } of parts) {
    const batches = await rowsOf(snapshotId).batches(objectApiName);
    yield* whatComesBack(batches, objectApiName, rows, (_missing, said) => {
      why ??= said;
    });
  }
  if (why !== undefined) throw new Error(why);
}
