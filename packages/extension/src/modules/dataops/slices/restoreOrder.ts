/**
 * The order the slices of a set go back in, and what one restored out of it
 * leaves masked.
 *
 * A masking in slices backs each slice up just before it masks it: an object
 * masked second is backed up once the first is masked. Where the two share
 * fields — a person account's name, email and phones are its contact's — the
 * second backup holds what the first masking wrote. Undone in the order it was
 * done, that backup went last, over the values the first had just put back.
 */

import type { RestoreLeftMasked } from '@sandforge/shared';
import { ACCOUNT, CONTACT } from '../../../core/common/platformRecords.js';
import { lookedBackFrom } from '../createdMeanwhile.js';
import type { LeftOutOfSet } from '../leftOutInBin.js';
import { PERSON_ACCOUNT_FLAG } from '../personAccountMasking.js';
import type { BackupSet, BackupSetObject, BackupSlice } from './backupSet.js';

/** One slice of a set, with the object it holds. */
export interface SliceOfObject {
  objectApiName: string;
  slice: BackupSlice;
}

/**
 * The slices of a set whose backup was taken, in the order a restore writes
 * them back: the object masked last first, each object's slices in their
 * order. A set that is a backup masked nothing between two slices, and goes in
 * the order of its slices.
 */
export function slicesToRestore(set: BackupSet): SliceOfObject[] {
  const objects = set.kind === 'masking' ? [...set.objects].reverse() : set.objects;
  const taken = objects.map((o) =>
    o.slices
      .filter((slice) => slice.state !== 'pending')
      .map((slice) => ({ objectApiName: o.objectApiName, slice }))
      .sort((a, b) => a.slice.index - b.slice.index),
  );
  return set.kind === 'masking'
    ? taken.flat()
    : taken.flat().sort((a, b) => a.slice.index - b.slice.index);
}

/**
 * The objects of the snapshot of a masking of whole objects, in the order a
 * restore writes them back: the contacts after the accounts. What someone
 * typed on a person account during the masking is kept with its contact
 * (`personMaskedTwice.ts`), whichever of the two they typed it on: written
 * last, it stands.
 */
export function contactsLast<T extends { objectApiName: string }>(objects: readonly T[]): T[] {
  const at = (name: string): number => objects.findIndex((object) => isObject(object, name));
  const [contacts, accounts] = [at(CONTACT), at(ACCOUNT)];
  if (contacts < 0 || accounts < contacts) return [...objects];
  const rest = objects.filter((_, index) => index !== contacts);
  return [...rest.slice(0, accounts), objects[contacts], ...rest.slice(accounts)];
}

/** A slice's backup, as a restore reads it. */
interface PartOfSet {
  objectApiName: string;
  snapshotId: string;
  recordCount: number;
}

/**
 * The slices of a set a restore does not put back, those put back before among
 * them: records of theirs come back from the recycle bin with those it does.
 * Undefined when it leaves none out, or restores no set.
 */
export function slicesLeftOut(
  set: BackupSet | undefined,
  restored: ReadonlyArray<{ slice?: BackupSlice }>,
  describe: LeftOutOfSet<PartOfSet>['describe'],
): LeftOutOfSet<PartOfSet> | undefined {
  if (!set) return undefined;
  const indexes = new Set(restored.map((part) => part.slice?.index));
  const parts = slicesToRestore(set)
    .filter(({ slice }) => !indexes.has(slice.index))
    .map(({ objectApiName, slice }) => ({
      objectApiName,
      snapshotId: slice.snapshotId,
      recordCount: slice.rows,
    }));
  if (parts.length === 0) return undefined;
  return {
    parts,
    objects: set.objects.map((object) => object.objectApiName),
    since: lookedBackFrom(set.serverStartedAt ?? set.startedAt),
    describe,
  };
}

/** Whether an object is `name`, whatever the case a run was asked for it in. */
function isObject(object: { objectApiName: string }, name: string): boolean {
  return object.objectApiName.toLowerCase() === name.toLowerCase();
}

/**
 * The contacts and the accounts of a masking set, in the order it masked them:
 * a person account being both, the backup of the second holds what the first
 * masking wrote. Undefined of a set that masked one of the two, or neither.
 */
export function maskedTwice(
  set: BackupSet,
): { first: BackupSetObject; second: BackupSetObject } | undefined {
  if (set.kind !== 'masking') return undefined;
  const [first, second] = set.objects.filter((o) => isObject(o, CONTACT) || isObject(o, ACCOUNT));
  return first && second ? { first, second } : undefined;
}

/**
 * What a restore of some slices of a masking set leaves masked on person
 * accounts: it wrote back slices of the object masked second without those of
 * the first after them. Nothing where the set holds no person account, or
 * every slice of the first goes back too.
 *
 * @param set - The set.
 * @param restored - The slices the restore writes back.
 * @param firstAccount - The first account a slice's backup holds: kept with
 *   the flag of a person account in an org that has them, and only there.
 */
export async function leftMaskedByOrder(
  set: BackupSet,
  restored: ReadonlyArray<{ slice?: BackupSlice }>,
  firstAccount: (
    snapshotId: string,
    objectApiName: string,
  ) => Promise<Record<string, unknown> | undefined>,
): Promise<RestoreLeftMasked | undefined> {
  const twice = maskedTwice(set);
  if (!twice) return undefined;
  const { first, second } = twice;
  const indexes = new Set(restored.map((r) => r.slice?.index));
  const ofSecond = second.slices.filter((slice) => indexes.has(slice.index));
  const missing = first.slices.filter(
    (slice) => slice.state !== 'pending' && !indexes.has(slice.index),
  );
  if (ofSecond.length === 0 || missing.length === 0) return undefined;
  const accounts = isObject(first, ACCOUNT) ? first : second;
  const kept = accounts.slices.find((slice) => slice.state !== 'pending' && slice.rows > 0);
  const row = kept && (await firstAccount(kept.snapshotId, accounts.objectApiName));
  if (row === undefined || !(PERSON_ACCOUNT_FLAG in row)) return undefined;
  const of = ({ objectApiName }: BackupSetObject, slices: readonly BackupSlice[]) => ({
    objectApiName,
    slices: slices.map((slice) => slice.index),
  });
  return { ...of(second, ofSecond), after: of(first, missing) };
}

/** The same for the log and the restore's message: what stays masked, and the slices to restore. */
export function leftMaskedSentence({ objectApiName, slices, after }: RestoreLeftMasked): string {
  const named = (indexes: readonly number[]): string =>
    `slice${indexes.length > 1 ? 's' : ''} ${indexes.join(', ')}`;
  return (
    `The backup of ${named(slices)} of ${objectApiName} was taken once ` +
    `${after.objectApiName} was masked: on person accounts, it holds the masked names, emails, ` +
    `phones and addresses. Restore ${named(after.slices)} of ${after.objectApiName} after it: ` +
    `${after.slices.length > 1 ? 'they hold' : 'it holds'} the values from before.`
  );
}
