/**
 * What a backup says of the rows it holds of an object, beside their count:
 * the encrypted fields it did not keep, and how many of its tasks the org has
 * archived. Said the same way wherever a backup is: its answer, its listing,
 * a set of slices, the log, a pipeline's step and the command line. A backup
 * in slices, and every command line, said nothing of the fields left out.
 */

import type { BackupObjectNotes } from '@sandforge/shared';

import { archivedIn } from './archivedActivities.js';

/** What there is to say of an object's rows, without its name; empty when there is nothing. */
export function notesOf(
  object: Partial<BackupObjectNotes>,
): Omit<BackupObjectNotes, 'objectApiName'> {
  return {
    ...(object.notKept?.length ? { notKept: [...object.notKept] } : {}),
    ...(object.archived ? { archived: object.archived } : {}),
  };
}

/** The objects there is something to say of. */
export function notedObjects(objects: readonly BackupObjectNotes[]): BackupObjectNotes[] {
  return objects
    .map((o) => ({ objectApiName: o.objectApiName, ...notesOf(o) }))
    .filter((o) => Object.keys(o).length > 1);
}

/** Add what one slice says of its rows to what its set says of the object. */
export function addNotes(
  held: Partial<BackupObjectNotes>,
  slice: Partial<BackupObjectNotes>,
): void {
  if (slice.notKept?.length) {
    held.notKept = [...new Set([...(held.notKept ?? []), ...slice.notKept])];
  }
  if (slice.archived) held.archived = (held.archived ?? 0) + slice.archived;
}

/** Add a page written to a backup to what it says it holds of the object. */
export function countRows(
  read: BackupObjectNotes & { recordCount: number },
  rows: ReadonlyArray<Record<string, unknown>>,
): void {
  read.recordCount += rows.length;
  addNotes(read, { archived: archivedIn(read.objectApiName, rows) });
}

/** What there is to say of an object in a listing's line, right after its rows. */
export function listedNotes(object: Partial<BackupObjectNotes>): string {
  return (
    (object.notKept?.length ? `(without ${object.notKept.join(', ')})` : '') +
    (object.archived ? `(${object.archived} archived)` : '')
  );
}

/** What there is to say of the objects, in plain words, one clause each. */
export function notesWords(objects: readonly BackupObjectNotes[]): string[] {
  return notedObjects(objects).flatMap((o) => [
    ...(o.notKept
      ? [
          `${o.objectApiName}: ${o.notKept.join(', ')} not kept, encrypted fields the user ` +
            'SandForge connects as reads masked, lacking View Encrypted Data: a restore leaves ' +
            'them as the org holds them',
        ]
      : []),
    ...(o.archived ? [`${o.objectApiName}: ${o.archived} archived record(s) among them`] : []),
  ]);
}
