/**
 * The notes only a run of Sync writes: what it did not manage to read, to
 * keep, or to tell while it wrote (`runNotes.ts`, `FILE_NOTES` and the note of
 * the calls a limit refused, in the extension). Told by their words as those of
 * a simulation are, in `sync-notes.ts`, which holds the wordings the two share.
 */

import { wording, type Wording, type WordingLists } from './wordings.js';

const NAMED = 'syncNotes.run.named';

/** The lists a run's note holds, each item said by a key of its own. */
export const RUN_NOTE_LISTS: WordingLists = {
  /** What hit a limit: a trigger, named by the org's answer, or something of its. */
  automation: [
    wording('syncNotes.run.someAutomation', "The target's automation"),
    wording(NAMED, '{{name}}'),
  ],
  /** The limit it hit, in the platform's words. */
  reached: [wording('syncNotes.run.aLimit', 'a Salesforce limit'), wording(NAMED, '{{name}}')],
};

const HIT = '{{who:automation}} hit {{hit:reached}} on a call of {{from}}';

/** Why a note says something was not read, or not kept: said by itself, in the brackets of the note. */
export const REASONS: readonly Wording[] = [
  wording('syncNotes.run.targetNotRead', 'the target cannot be read here'),
  wording('syncNotes.run.cannotRead', 'This run cannot read the target.'),
  wording('syncNotes.run.notReadFirst', 'they were not read before they went'),
  wording('syncNotes.run.notCopiedFirst', 'nothing this run deletes is copied here first'),
];

/** Every note only a run writes, sentence by sentence. */
export const RUN_SENTENCES: readonly Wording[] = [
  wording('syncNotes.run.leftOutAsConfirmed', 'Left out of the run, as confirmed before it wrote.'),

  // Records of earlier runs, and what is kept for later ones.
  wording(
    'syncNotes.run.earlierRunsUnread',
    'What earlier runs of this configuration wrote could not be read ({{why}}): a lookup at a ' +
      'record one of them wrote went as the source holds it.',
  ),
  wording(
    'syncNotes.run.linksUnkept',
    'Which record of the target each record this run wrote became could not all be kept ' +
      '({{why}}): a later run may send a lookup at one of them as the source holds it.',
  ),
  wording(
    'syncNotes.run.createdUnkept',
    'What this run created could not all be kept ({{why}}): [deleting it|removing ' +
      'the run] may leave some of it in the target.',
  ),
  wording(
    'syncNotes.run.personLookupsUnread',
    'Whether earlier runs left records without the contact of a person account could not be ' +
      'told ({{why}}): the next run looks again.',
  ),
  wording(
    'syncNotes.run.owedUnsettled',
    'The lookups owed that this run set, found set or found gone could not all be kept as paid ' +
      '({{why}}): the next run reads them again and leaves them as they are.',
  ),
  wording(
    'syncNotes.run.watermarkUnsaved',
    'The watermark could not be saved, so the next run reads from the previous one: {{why}}',
  ),
  wording(
    'syncNotes.run.emptiedUnkept',
    'The target held no record of this object, which could not be kept for the next run ' +
      '({{why}}): unless this run wrote every record, run the configuration in full the next time.',
  ),
  wording(
    'syncNotes.run.ownWritesUnread',
    'When this run wrote its records could not be read back ({{why}}): under newest wins, the ' +
      'next run may take these writes for edits made in the target.',
  ),

  // The contact roles the platform writes with an opportunity.
  wording(
    'syncNotes.run.rolesNotLookedUp',
    "The contact roles the platform wrote with the run's opportunities were not looked up, so " +
      'written as read: an opportunity may hold the role of its contact twice. {{why}}',
  ),
  wording(
    'syncNotes.run.emailTasksNotLookedUp',
    "The tasks the platform wrote for the run's emails were not looked up, so written as read: " +
      'an email may have its task twice. {{why}}',
  ),
  wording(
    'syncNotes.run.emailsWithoutTheirTask',
    '{{count}} email(s) on a case went in without the task they name, for the platform to write ' +
      'it as it ties them to their contacts, and it wrote none: the task is written beside, and ' +
      'only the creation of an email names one.',
  ),
  wording(
    'syncNotes.run.lateTiesGiven',
    '{{count}} task(s) of emails an earlier run copied were deleted by the platform as it tied ' +
      'those emails to their contacts: the ones it wrote in their place were given what they held.',
  ),
  wording(
    'syncNotes.run.lateTiesMadeAgain',
    '{{count}} task(s) of emails an earlier run copied were deleted by the platform as it tied ' +
      'those emails to other contacts: made again as they were.',
  ),
  wording(
    'syncNotes.run.lateTiesDeleted',
    '{{count}} task(s) the platform wrote as it tied emails an earlier run copied were deleted: ' +
      'an earlier run had copied those of their contacts already.',
  ),
  wording(
    'syncNotes.run.lateTiesLost',
    '{{count}} task(s) of emails an earlier run copied were deleted by the platform as it tied ' +
      'those emails to their contacts, and not made again as they were, {{ids}}: {{why}}. Look ' +
      "for them in the target's recycle bin.",
  ),
  wording(
    'syncNotes.run.lateTiesTwice',
    '{{count}} task(s) the platform wrote as it tied emails an earlier run copied stand beside ' +
      'those an earlier run copied and could not be deleted, for you to delete, {{ids}}: {{why}}',
  ),
  wording(
    'syncNotes.run.lateTiesUnread',
    'The tasks of the emails an earlier run copied, which this run tied to their contacts, were ' +
      'not all looked up: an email may have its task twice. {{why}}',
  ),
  wording(
    'syncNotes.run.rolesAlike',
    '{{count}} contact role(s) not linked to the one the platform wrote with their ' +
      'opportunity, so written as read: the target holds more than one role of their contact ' +
      'under it made with it, within a second, by the same user, and nothing tells which the ' +
      'platform wrote. The opportunity holds the role of its contact more than once.',
  ),

  // The deletions of the source, a record left to go with the one it hangs from.
  wording(
    'syncNotes.run.hangingFromUnread',
    'What some records of {{object}} hang from could not be read in the target ({{why}}): each ' +
      'was sent on its own, and the removal of the run cannot bring back one whose parent it ' +
      'deleted after.',
  ),
  wording(
    'syncNotes.run.relationsMadeAgain',
    '{{count}} relation(s) of contacts to other accounts are gone for good: Salesforce restores ' +
      'none of them from the recycle bin. The removal of the run makes each again, with its role ' +
      'and its dates, under a new Id.',
  ),
  wording(
    'syncNotes.run.relationsUnkept',
    '{{count}} relation(s) of contacts to other accounts are gone for good: Salesforce restores ' +
      'none of them from the recycle bin, and the removal of the run cannot make them again, ' +
      'what they held not having been kept ({{why}}).',
  ),
  wording(
    'syncNotes.run.relationsUnread',
    'The relations of these contacts to other accounts could not be read in the target ' +
      '({{why}}): how many go for good with what the run deletes is not known, and its removal ' +
      'cannot make them again.',
  ),
  wording(
    'syncNotes.run.goneWithTheirsUnknown',
    'Whether {{count}} record(s) of {{object}} [were deleted|went] with the record(s) of ' +
      '{{parent}} they hang from is not known, the answer to that delete being lost: the next run looks for them.',
  ),
  wording(
    'syncNotes.run.notComingBack',
    '{{count}} record(s) of {{object}} were deleted before a record they hang from or name, ' +
      'which the run deleted too: Salesforce restores none of those from the recycle bin, so ' +
      'the removal of the run cannot bring them back.',
  ),
  wording(
    'syncNotes.run.restoredOnlyWithAnother',
    '{{count}} record(s) of {{object}} are gone for good: Salesforce restores a record of this ' +
      'object only along with the one it hangs from, when it was deleted with it. The removal of ' +
      'the run cannot bring them back.',
  ),

  wording(
    'syncNotes.run.wentAlong',
    'With the {{count}} record(s) of {{object}} deleted, the target also deleted what hung from ' +
      'them there, whoever made it: {{along}}.',
  ),

  // Files.
  wording(
    'syncNotes.run.filesUnplanned',
    '{{count}} record(s) written were not in the source when the files were looked up: their ' +
      'files are copied by the next run.',
  ),
  wording(
    'syncNotes.run.filesHeldUnrecorded',
    'The files the target already held could not be recorded ({{why}}): the next run looks ' +
      'them up again.',
  ),
  wording(
    'syncNotes.run.filesAnswersLost',
    '{{count}} file(s) may be in the target all the same: the connection broke once they were ' +
      'sent, and no answer came. Look for them on their records first: a run that reads these ' +
      'records again copies them again.',
  ),
  wording(
    'syncNotes.run.filesEarlierCopiesLeft',
    '{{count}} earlier copy(ies) of an attachment replaced could not be deleted from the target ' +
      '({{why}}): the record holds the new copy and the old one, {{ids}}.',
  ),
  wording(
    'syncNotes.run.filesRecordNotWritten',
    '{{count}} file(s) were not copied: no record they hang on was written.',
  ),
  wording(
    'syncNotes.run.filesCopyUnrecorded',
    'A copied file could not be recorded, so no more files were copied: {{why}}. Check the ' +
      'copies of the last files in the target before running it again.',
  ),

  // The calls a limit of the target's automation refused, sent smaller.
  wording(
    'syncNotes.run.limitSmaller',
    `${HIT}: sent {{size}} at a time, {{count}} [call|calls] more.`,
  ),
  wording('syncNotes.run.limitMore', `${HIT}: {{count}} [call|calls] more.`),
  wording('syncNotes.run.limitHit', `${HIT}.`),
];
