/**
 * The notes of an SFDMU import, those that say the same thing joined.
 *
 * An export of ten objects keyed on their name had the same sentence ten
 * times, on the page and in a terminal, and the one note that differed was
 * lost among them.
 */

import type {
  MigrationImportNote,
  MigrationImportNoteCode,
} from '../types/messages/automation.messages.js';

/** One thing said, and the objects it is said of; none for the file as a whole. */
export interface GroupedImportNote {
  code: MigrationImportNoteCode;
  detail?: string;
  lookup?: string;
  objects: string[];
}

/**
 * The notes with one entry per code, detail and lookup, in the order each is first
 * met, the objects of each in the order of the notes.
 */
export function groupImportNotes(notes: readonly MigrationImportNote[]): GroupedImportNote[] {
  const groups = new Map<string, GroupedImportNote>();
  for (const { code, object, detail, lookup } of notes) {
    // A note on the file is not one on an object, whatever they both say.
    const key = JSON.stringify([code, detail ?? null, lookup ?? null, object === undefined]);
    const group = groups.get(key) ?? {
      code,
      ...(detail === undefined ? {} : { detail }),
      ...(lookup === undefined ? {} : { lookup }),
      objects: [],
    };
    if (object !== undefined && !group.objects.includes(object)) group.objects.push(object);
    groups.set(key, group);
  }
  return [...groups.values()];
}
