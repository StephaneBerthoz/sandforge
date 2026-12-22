/**
 * What a run says of the archived tasks and events it takes.
 *
 * An org archives a task or an event about a year after it is done, and a
 * query no longer answers it. A clone of a record read them so, and left the
 * old activities of an account out without a word. It takes them now, and
 * says how many, with the filter that leaves them out.
 */

import { ARCHIVED_ACTIVITIES } from '../../../core/removal/tableIds.js';
import type { ExecutionObjectError } from '../ForgeExecutor.js';

/** What a run read so far of an object, and the note that says it. */
interface Tally {
  read: number;
  archived: number;
  note?: ExecutionObjectError;
}

/** Of each run, by the list its notes go in. */
const tallies = new WeakMap<ExecutionObjectError[], Map<string, Tally>>();

/**
 * Count the archived among `records`, tasks or events a run read, and keep
 * one note of them among its `notes`, brought up to date page after page. It
 * fails no record. A simulation says it would copy them: it copies nothing.
 */
export function sayArchivedActivities(
  notes: ExecutionObjectError[],
  objectApiName: string,
  records: ReadonlyArray<Readonly<Record<string, unknown>>>,
  { dryRun = false }: { dryRun?: boolean } = {},
): void {
  if (!ARCHIVED_ACTIVITIES.has(objectApiName)) return;
  const ofTheRun = tallies.get(notes) ?? new Map<string, Tally>();
  tallies.set(notes, ofTheRun);
  const tally = ofTheRun.get(objectApiName) ?? { read: 0, archived: 0 };
  ofTheRun.set(objectApiName, tally);
  tally.read += records.length;
  tally.archived += records.filter((row) => row['IsArchived'] === true).length;
  if (tally.archived === 0) return;
  const samples = [
    {
      recordSummary: `${objectApiName}: ${tally.archived} archived in the source org`,
      messages: [
        `${tally.archived} of the ${tally.read} ${objectApiName} ` +
          `${tally.read === 1 ? 'record' : 'records'} read ${tally.archived === 1 ? 'is' : 'are'} ` +
          `archived in the source org, and ${dryRun ? 'would be ' : ''}copied with the others. ` +
          `A filter on ${objectApiName}, ` +
          `IsArchived = false, leaves ${tally.archived === 1 ? 'it' : 'them'} out.`,
      ],
    },
  ];
  if (tally.note) {
    tally.note.samples = samples;
    return;
  }
  tally.note = { objectApiName, stage: 'scope', failedCount: 0, attemptedCount: 0, samples };
  notes.push(tally.note);
}
