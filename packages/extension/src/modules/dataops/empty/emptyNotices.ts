/**
 * What an emptying and its undo say beside their counts: each under a code
 * the page words in the interface language, with the sentence the command
 * line and the log give.
 */

import type { RunNotice } from '@sandforge/shared';
import { namedDraftNote, type Drafted } from '../../../core/removal/recordsToDraft.js';

const written = (count: number): string => count.toLocaleString('en-US');
/** A count for the page: the form of its words, and the number they write. */
const counted = (count: number) => ({ count, formatted: count });

/** The simulation's records had all gone before the emptying began. */
export const nothingLeft = (): RunNotice => ({
  code: 'EMPTY_NOTHING_LEFT',
  message: 'The org holds nothing the simulation would delete any more: nothing was sent.',
});

/** Records of objects not emptied keep every record the emptying is asked for. */
export const everyRecordKept = (): RunNotice => ({
  code: 'EMPTY_ALL_KEPT',
  message:
    'Nothing was sent: the org would refuse the delete of every record this emptying is ' +
    'asked for, and they stay. Empty what keeps them first, or in the same run.',
});

/** Of the relations of contacts emptied without their contacts, the direct ones alone are left. */
export const directRelationsStay = (): RunNotice => ({
  code: 'EMPTY_DIRECT_RELATIONS_STAY',
  message:
    'Nothing was sent: Salesforce deletes a direct relation of a contact to its account only ' +
    'with the contact, and these contacts stay. Empty Contact too to delete them.',
});

/** The org was still deleting as the mute was given back. */
export const jobsStillRunning = (count: number): RunNotice => ({
  code: 'EMPTY_JOBS_RUNNING',
  params: counted(count),
  message:
    `${count} Bulk API job(s) the org was still running after ten minutes: the ` +
    'mute was given back all the same, and what they delete from now on runs the ' +
    "org's automation.",
});

/** Whether an object got records after the simulation was not read. */
export const madeSinceUnread = (object: string, reason: string): RunNotice => ({
  code: 'EMPTY_SINCE_UNREAD',
  params: { object, reason },
  message: `Whether ${object} records were made after the simulation could not be read: ${reason}`,
});

/** The run stopped as the disk refused its journal. */
export const journalNotWritten = (reason: string): RunNotice => ({
  code: 'EMPTY_JOURNAL_UNWRITTEN',
  params: { reason },
  message:
    `The journal of this emptying could not be written (${reason}): it stopped there, so ` +
    'that its Undo misses nothing it deleted.',
});

/** The run stopped as the org refused to give the records of a pass. */
export const passUnread = (object: string, reason: string): RunNotice => ({
  code: 'EMPTY_PASS_UNREAD',
  params: { object, reason },
  message:
    `The emptying stopped as it came to ${object}, whose records the org would not let it read ` +
    `(${reason}). What it deleted before that is counted here, and what is left is said not ` +
    'reached. Resume it once the org answers again.',
});

/** Taken up again, the emptying had only what the org refuses left. */
export const refusedAgain = (count: number): RunNotice => ({
  code: 'EMPTY_REFUSED_AGAIN',
  params: counted(count),
  message:
    `The org refused again the ${written(count)} record(s) this emptying had ` +
    'left, each said with its words above: they stay, and the emptying is closed. Undo ' +
    'brings back what it deleted.',
});

/**
 * Something said of the status of one record set back to Draft, or of all
 * those of an object: see `namedDraftNote`. The page words the reason by
 * itself, as it does an object's (`emptying-reasons.ts`).
 */
export function saidOfDrafts(
  object: string,
  reason: string,
  record: Drafted | undefined,
  drafted: readonly Drafted[],
): RunNotice {
  const message = namedDraftNote(object, reason, record, drafted);
  if (record) {
    return { code: 'EMPTY_RECORD_SAID', params: { object, record: record.id, reason }, message };
  }
  const records = drafted
    .filter((one) => one.objectApiName === object)
    .map(({ id, status }) => `${id} (${status})`)
    .join(', ');
  if (records === '') return { code: 'EMPTY_OBJECT_SAID', params: { object, reason }, message };
  return { code: 'EMPTY_DRAFTS_SAID', params: { object, records, reason }, message };
}

/** Stopped, the undo gives no status back yet. */
export const statusesToGiveBack = (object: string, count: number): RunNotice => ({
  code: 'UNDO_STATUSES_TO_GIVE_BACK',
  params: { object, ...counted(count) },
  message:
    `${object}: ${written(count)} record(s) set back to Draft for ` +
    'the delete get their status back once this undo is through: run it again.',
});

/** The undo gave records the status they had before the emptying. */
export const statusesGivenBack = (object: string, count: number): RunNotice => ({
  code: 'UNDO_STATUSES_GIVEN_BACK',
  params: { object, ...counted(count) },
  message:
    `${object}: ${written(count)} record(s) set back to Draft for the ` +
    'delete have the status they had before it again.',
});

/** Of a run whose journal kept no status: which records came back in Draft was not read. */
export const draftsUnread = (object: string, reason: string): RunNotice => ({
  code: 'UNDO_DRAFTS_UNREAD',
  params: { object, reason },
  message:
    `${object}: whether the records brought back are in Draft could not be read ` +
    `(${reason}). The emptying was run by a version of SandForge that ` +
    'set records past Draft back to Draft for the delete without keeping the status each ' +
    'had: one that was activated before it may be a draft now.',
});

/** Of such a run: the records that came back in Draft, those of `named` by their id. */
export function backInDraft(object: string, count: number, named: readonly string[]): RunNotice {
  const more = count - named.length;
  const records = named.join(', ');
  return {
    code: more > 0 ? 'UNDO_BACK_IN_DRAFT_MORE' : 'UNDO_BACK_IN_DRAFT',
    params: { object, records, ...counted(count), ...(more > 0 ? { more } : {}) },
    message:
      `${object}: ${written(count)} record(s) came back as Draft: ${records}` +
      `${more > 0 ? `, and ${written(more)} more` : ''}. The emptying was run ` +
      'by a version of SandForge that set records past Draft back to Draft for the delete ' +
      'without keeping the status each had: one that was activated before the emptying is to ' +
      'be activated again.',
  };
}

/** What the org answered of the records an undo reads again, by the count they are in. */
const ANSWERED = {
  notInBin: 'were not in the recycle bin',
  refused: 'are never restored on their own',
} as const;

/** Past `max`, the records so answered were not read again. */
export const notReadAgain = (
  object: string,
  counted: keyof typeof ANSWERED,
  max: number,
): RunNotice => ({
  code: counted === 'refused' ? 'UNDO_NEVER_ALONE_NOT_READ_AGAIN' : 'UNDO_NOT_READ_AGAIN',
  params: { object, max },
  message:
    `${object}: past ${written(max)} records ` +
    `the org answered ${ANSWERED[counted]}, whether a parent brought back later returned them ` +
    'was not read: they are counted as not back.',
});

/** Whether the records so answered came back with their parent was not read. */
export const backWithParentUnread = (
  object: string,
  counted: keyof typeof ANSWERED,
  reason: string,
): RunNotice => ({
  code: counted === 'refused' ? 'UNDO_NEVER_ALONE_PARENTS_UNREAD' : 'UNDO_PARENTS_UNREAD',
  params: { object, reason },
  message:
    `Whether the ${object} records the org answered ${ANSWERED[counted]} ` +
    `came back with their parent could not be read (${reason}): ` +
    'they are counted as not back.',
});
