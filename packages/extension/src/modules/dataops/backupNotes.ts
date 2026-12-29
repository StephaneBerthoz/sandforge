/**
 * What a backup says of the rows it holds of an object, beside their count:
 * the encrypted fields and the files' content it did not keep, the fields a
 * restore sends nothing back of, and how many of its tasks the org has
 * archived. Said the same way wherever a backup is: its answer, its listing, a set of slices, the log, a pipeline's step and the
 * command line. A backup in slices, and every command line, said nothing of
 * the fields left out.
 */

import { encryptedViewWords, type BackupObjectNotes } from '@sandforge/shared';

import { archivedIn } from './archivedActivities.js';

/** What there is to say of an object's rows, without its name; empty when there is nothing. */
export function notesOf(
  object: Partial<BackupObjectNotes>,
): Omit<BackupObjectNotes, 'objectApiName'> {
  return {
    ...(object.notKept?.length ? { notKept: [...object.notKept] } : {}),
    ...(object.encryptedUnread !== undefined ? { encryptedUnread: object.encryptedUnread } : {}),
    ...(object.fileContents?.length ? { fileContents: [...object.fileContents] } : {}),
    ...(object.notWritable?.length ? { notWritable: [...object.notWritable] } : {}),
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
  for (const key of ['notKept', 'fileContents', 'notWritable'] as const) {
    const named = slice[key];
    if (named?.length) held[key] = [...new Set([...(held[key] ?? []), ...named])];
  }
  const unread = held.encryptedUnread ?? slice.encryptedUnread;
  if (unread !== undefined) held.encryptedUnread = unread;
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
  return notedObjects(objects).flatMap((o) => {
    const files = o.fileContents ?? [];
    const encrypted = (o.notKept ?? []).filter((field) => !files.includes(field));
    return [
      ...(encrypted.length > 0
        ? [
            `${o.objectApiName}: ${encrypted.join(', ')} not kept, encrypted fields: ` +
              `${encryptedViewWords(o.encryptedUnread, 'the user SandForge connects as')}, and a ` +
              'restore leaves them as the org holds them',
          ]
        : []),
      ...(files.length > 0
        ? [
            `${o.objectApiName}: ${files.join(', ')} not kept, the content of files, which the ` +
              'org answers as an address: a restore leaves it as the org holds it',
          ]
        : []),
      ...(o.notWritable
        ? [
            `${o.objectApiName}: ${o.notWritable.join(', ')} kept, and a restore leaves them as the ` +
              'org holds them, naming the records that then hold another value: Salesforce sets ' +
              'them itself, or the user SandForge connects as has no edit access to them',
          ]
        : []),
      ...(o.archived ? [`${o.objectApiName}: ${o.archived} archived record(s) among them`] : []),
    ];
  });
}
