/**
 * What a rewind, its undo, a checkpoint's take, the removal of a run, the
 * audit of an org or a run of its users says beside its counts: what it could not read, keep or give
 * back, and what is left to do. Told by its words, each as the key a page
 * words it by and what it holds, with the sentence it came as.
 *
 * They are written in English where they are born, for the command line and
 * the log, and the pages were never sent them: a rewind that could not read
 * what others changed as it wrote said so in a log nobody opens. Each is
 * recognized word for word, so one changed where it is written is changed
 * here with it: `actNotes.test.ts`, in the extension, reads the sources and
 * refuses a sentence no entry knows. What the org said stays as it came.
 */

import type { RunNotice } from '../types/restoreEnded.types.js';
import { reasonsReader, type SaidReason } from './removal-reasons.js';
import { USERS_NOTES } from './users-notes.js';

const LOOK_IT_UP =
  ' would not be named. Where such a change must not be lost, look for it in the field history ' +
  'Salesforce keeps of these records.';
const LET_THROUGH = 'the org let through over a change someone had just made';
const AGAIN_TO_UNDO = 'is left as it is, and named. Rewind again to undo it.';
const NO_ID_KNOWN =
  'The rewind got no answer for {{count}} {{object}} record(s) it was making again, and no undo ' +
  'knows the Ids the org gave them: ';
const STAYS_IN_BIN = 'Undo may not send ';

/** What a rewind says. */
const OF_A_REWIND: readonly SaidReason[] = [
  // What others changed as it wrote, and what it could not tell of it.
  [
    'actNotes.changesUnread',
    'What changed in {{object}} just before the rewind wrote could not be read ({{why}}): what ' +
      `differs in it ${AGAIN_TO_UNDO}`,
  ],
  [
    'actNotes.othersUnread',
    'What others changed in {{object}} as the rewind wrote could not be read ({{why}}): what it ' +
      `still had to give back or delete there ${AGAIN_TO_UNDO}`,
  ],
  [
    'actNotes.maybeTyped',
    '{{count}} {{object}} record(s) no longer held what the rewind had read in them once it had ' +
      'brought back or deleted records under them: the org’s automation changed them, or someone ' +
      'in that moment, and the org names the rewind’s user for both. They were given their ' +
      'checkpoint values; undoing the rewind gives them back what they held.',
  ],
  [
    'actNotes.typedKept',
    '{{count}} {{object}} record(s) the rewind had given back were changed by someone since it ' +
      'stopped: what they typed is kept, and Undo gives that back, not the values from before ' +
      'the rewind.',
  ],
  [
    'actNotes.historyUnread',
    'The field history of the {{object}} records given back could not be read ({{why}}): an ' +
      `update ${LET_THROUGH} would not be named.`,
  ],
  [
    'actNotes.historyTakenUp',
    'This rewind takes up one stopped part way, and reads the field history of its own updates ' +
      `alone: an earlier update of {{names}} records ${LET_THROUGH}${LOOK_IT_UP}`,
  ],
  [
    'actNotes.historyStopped',
    'The rewind was stopped before it read the field history of the {{names}} records it had ' +
      `updated: an update ${LET_THROUGH}${LOOK_IT_UP}`,
  ],

  // What came back from the recycle bin, and what comes with it.
  [
    'actNotes.stampsUnread',
    'What bringing back {{object}} records left on them could not be read ({{why}}): the second ' +
      'pass may read them as changed by someone else.',
  ],
  [
    'actNotes.comesAlongUntold',
    'The records that come back with {{object}} records could not be told ({{why}}): ' +
      `${STAYS_IN_BIN}them back to the recycle bin.`,
  ],
  [
    'actNotes.comesAlongUnread',
    'The {{name}} records that come back with {{parent}} could not be read ({{why}}): ' +
      `${STAYS_IN_BIN}those {{object}} records back to the recycle bin.`,
  ],
  [
    'actNotes.refusedUnkept',
    'Which {{object}} records {{org}} refused to bring back could not be kept in the rewind’s ' +
      'journal ({{why}}): its undo may count them among what it sends back to the recycle bin.',
  ],
  [
    'actNotes.notInBinUnkept',
    'The {{object}} records {{org}} answered are no longer in the recycle bin could not be kept ' +
      'with the checkpoint ({{why}}): a later preview counts them to bring back again.',
  ],
  [
    'actNotes.backWithParentUnread',
    'Whether the {{object}} records the org would not bring back on their own came back with ' +
      'their parent could not be read ({{why}}): they are counted refused.',
  ],
  [
    'actNotes.carriersLeft',
    'Stopped with {{names}} record(s) brought back for a moment still in the org: deleting them ' +
      'had deleted records of the checkpoint. Rewind again to delete them, with what came back ' +
      'with them.',
  ],

  // What it made again.
  [
    'actNotes.eventCopies',
    /^(?<object>\w+): (?<count>\d+) cop(?:y|ies) in [\w' ]+ calendars? left out: the platform makes one for each user invited in the target\.$/,
  ],
  [
    'actNotes.seriesOfEvents',
    /^(?<object>\w+): (?<count>\d+) series left out: .+ each one read is written as an event of its own\.$/,
  ],
  [
    'actNotes.seriesOfTasks',
    /^(?<object>\w+): (?<count>\d+) series left out: .+ each one read is written as a task of its own\.$/,
  ],
  [
    'actNotes.personContactsUnread',
    'The contacts of the person accounts made again could not be read ({{why}}): a record that ' +
      'named one of them keeps the Id it had, which the org refuses.',
  ],
  [
    'actNotes.emailsWithoutTheirTask',
    '{{count}} email(s) made again go without {{field}}: the record it named is not in the org ' +
      'any more, or the org would not say. Salesforce takes an email that names a task it does ' +
      'not hold, and nobody can then delete that email.',
  ],
  [
    'actNotes.emailsWithout',
    '{{count}} email(s) made again go without {{field}}: the record it named is not in the org ' +
      'any more, or the org would not say.',
  ],
  [
    'actNotes.emailsTaskNotNamed',
    '{{count}} email(s) made again do not name the task they named: Salesforce sets that field ' +
      'itself as it ties an email to its contacts, and lets no one change it. The tasks ' +
      'themselves are as the checkpoint holds them.',
  ],
  [
    'actNotes.tasksTwiceUnread',
    'Which tasks Salesforce wrote again as the rewind tied emails to their contacts could not be ' +
      'read ({{why}}): an undo may bring them back beside the others.',
  ],

  // What it kept, or could not keep, for its undo and for what reads it later.
  [
    'actNotes.valuesUnkept',
    'What the {{object}} records given back after the deletions held could not be kept before ' +
      'the rewind wrote ({{why}}): Undo gives them back what they held once the deletions were ' +
      'through.',
  ],
  [
    'actNotes.stopUntold',
    'The checkpoint could not be told the rewind stopped before it wrote anything ({{why}}): its ' +
      'list may not offer to undo the rewind before it.',
  ],
  [
    'actNotes.endUntold',
    'The checkpoint could not be told when the rewind ended ({{why}}): its list may not offer to ' +
      'undo it.',
  ],
  [
    'actNotes.nothingUntold',
    'The checkpoint could not be told the rewind wrote nothing ({{why}}): its list may not offer ' +
      'to undo the rewind before it.',
  ],
  [
    'actNotes.journalsStay',
    'The journals of the earlier rewinds of {{org}} could not be deleted ({{why}}): they stay ' +
      'until their checkpoint is deleted.',
  ],
  [
    'actNotes.journalStays',
    'The journal of this rewind, which wrote nothing, could not be deleted ({{why}}): it stays ' +
      'until a later rewind that writes ends, or its checkpoint is deleted.',
  ],
  [
    'actNotes.ledgerUnwritten',
    'The rewind could not be kept in the org’s rewind ledger ({{why}}): the Seed, Sync and Forge ' +
      'histories will not mark the runs it undid.',
  ],
  [
    'actNotes.givenBackUnlisted',
    'What the rewind gave back could not be listed ({{why}}): a removal of the run that made ' +
      'those records reads them as changed since, and keeps them.',
  ],
  [
    'actNotes.setsUnread',
    'Whether the {{object}} records its preview named are still in {{org}} could not be ' +
      'read ({{why}}).',
  ],
];

/** What a history that marks the runs a rewind undid is told beside the rewinds. */
const OF_THE_LEDGERS: readonly SaidReason[] = [
  [
    'actNotes.ledgerLinesUnread',
    '{{count}} line(s) of what this machine keeps of the rewinds of {{org}} do not read, and are ' +
      'left out: a run one of these rewinds undid is not marked so here.',
  ],
];

/** What the undo of a rewind says. */
const OF_ITS_UNDO: readonly SaidReason[] = [
  [
    'actNotes.typedGiven',
    '{{count}} {{object}} record(s) someone changed while the rewind was stopped, before it was ' +
      'taken up, hold what they typed then, not the values from before the rewind.',
  ],
  [
    'actNotes.landedLate',
    "{{count}} {{object}} record(s) the rewind's user last changed in the ten minutes after a " +
      'call of the rewind that got no answer were taken for what that call wrote, and undone ' +
      'with it.',
  ],
  [
    'actNotes.changedLate',
    "{{count}} {{object}} record(s) the rewind's user last changed in the ten minutes after a " +
      'call of the rewind that got no answer are kept as changed since: the org dates them well ' +
      'after that call went, and nothing says the call wrote them.',
  ],
  [
    'actNotes.madeUnnamedUnread',
    `${NO_ID_KNOWN}those its user made in {{org}} between {{since}} and {{until}} could not be ` +
      'read ({{why}}), and stay there.',
  ],
  [
    'actNotes.madeUnnamed',
    `${NO_ID_KNOWN}{{made}} its user made in {{org}} between {{since}} and {{until}} ({{ids}}) ` +
      'stay there. Delete those no one made by hand.',
  ],
  [
    'actNotes.linksUnnamed',
    'The rewind got no answer for {{count}} link(s) between files and records it was inserting ' +
      'again: those the org inserted stay, no undo knowing their Ids.',
  ],
  ['actNotes.linkRefused', 'A link between a file and a record: {{why}}'],
  [
    'actNotes.setsBackUnread',
    'Whether the {{object}} records the undo brought back came back with their items ' +
      'could not be read ({{why}}).',
  ],
  [
    'actNotes.relationsUnread',
    'Whether the {{object}} records deleted with what the undo brought back came ' +
      'back with it could not be read ({{why}}).',
  ],
  [
    'actNotes.givenBackUnread',
    'The {{object}} records the undo gave back could not be read again ({{why}}): whether they ' +
      'all hold their values from before the rewind was not checked.',
  ],
  [
    'actNotes.readMasked',
    '{{count}} {{object}} record(s) the undo gave back were written, not read back: the user ' +
      'SandForge connects as lacks View Encrypted Data and reads {{fields}} masked, so nothing ' +
      'here tells what the org holds there now.',
  ],
  [
    'actNotes.readMaskedUnread',
    '{{count}} {{object}} record(s) the undo gave back were written, not read back: whether the ' +
      'user SandForge connects as has View Encrypted Data could not be read ({{why}}), and may ' +
      'read {{fields}} masked, so nothing here tells what the org holds there now.',
  ],
  [
    'actNotes.checkAgain',
    'Check these records in the org once it answers: the undo sent all it had to, and did not ' +
      'read what became of them.',
  ],
  [
    'actNotes.undoUnkept',
    'What this undo did could not be kept in the rewind’s journal ({{why}}): an undo after it ' +
      'may set out to reverse what it reversed already.',
  ],
  [
    'actNotes.undoPartLeft',
    'The org refused part of this undo, which stays offered: undo again once what refused it is ' +
      'lifted, and it reverses what is left.',
  ],
  [
    'actNotes.undoUntold',
    'The checkpoint could not be told the rewind was undone ({{why}}): its list may still offer ' +
      'to undo it.',
  ],
  [
    'actNotes.undoLedgerUnwritten',
    'The undo could not be kept in the org’s rewind ledger ({{why}}): the Seed, Sync and Forge ' +
      'histories may still mark the runs its rewind undid as rewound.',
  ],
  [
    'actNotes.undoWholeUnkept',
    'That the undo reversed all the rewind did could not be kept on this machine ({{why}}): a ' +
      'later rewind may name fields as masked by DataOps that hold their values from before again.',
  ],
];

const NEXT_RUN = 'the next run of the configuration';
const MAY_HAVE_WRITTEN =
  "{{count}} {{object}} record(s) the run's user changed after the run's last write are kept as " +
  'changed since: Bulk API job {{job}}, an update of the run that got no answer, may have ' +
  'written them, and could not be read back ({{why}}).';

/** What the removal of a run says, a clone's, a Sync's or a seed's. */
const OF_A_REMOVAL: readonly SaidReason[] = [
  [
    'actNotes.notBroughtBack',
    'The {{count}} record(s) the run deleted could not be brought back from the recycle bin ' +
      'here: the next removal offers them again.',
  ],
  [
    'actNotes.valuesFromBeforeUnread',
    'The values from before the run of {{count}} record(s) it wrote over could not be read here: ' +
      'they were not put back, and the next removal offers them again.',
  ],
  [
    'actNotes.updateLandedLate',
    "{{count}} {{object}} record(s) the run's user last changed after an update of the run that " +
      'got no answer, while the org could still run it, were taken for what that update wrote, ' +
      'not for a change made since.',
  ],
  [
    'actNotes.jobMayHaveWrittenAskAgain',
    `${MAY_HAVE_WRITTEN} Ask again once the org answers for it.`,
  ],
  ['actNotes.jobMayHaveWritten', MAY_HAVE_WRITTEN],
  [
    'actNotes.removalUnkept',
    'What this removal did could not be kept ({{why}}): the next removal of the run may set out ' +
      'to delete records already deleted.',
  ],
  [
    'actNotes.newIdsUnkept',
    'The new Ids of {{count}} relation(s) the run {{run}} wrote could not be kept on it ' +
      '({{why}}): its removal leaves them in the org.',
  ],
  [
    'actNotes.earlierRunHolds',
    '{{count}} record(s) given back hold the values of the earlier run {{run}} again, stamped on ' +
      'it: its own removal reads them as that run left them.',
  ],
  [
    'actNotes.earlierRunUntold',
    'What this removal gave back of {{count}} record(s) the run {{run}} wrote too could not be ' +
      'kept on it ({{why}}): its removal reads them as changed since it.',
  ],
  [
    'actNotes.readAsAutomation',
    '{{count}} record(s) the run {{run}} wrote were last changed as it wrote by {{users}}, who ' +
      'changed nearly all it wrote, or nearly all of one object as it wrote it: read as the ' +
      "target's automation, so the removal of that run will not keep them for it. To keep one, " +
      'change any field of it before that removal.',
  ],
  [
    'actNotes.configurationUntold',
    'The configuration could not be told what this removal deleted ({{why}}): run it full next time.',
  ],
  [
    'actNotes.copiesUnkept',
    "Which records this removal brought back are copies of the source's could not be kept " +
      `({{why}}): ${NEXT_RUN} may copy them again.`,
  ],
  [
    'actNotes.pairsUnforgotten',
    'Which records of the target this removal deleted could not be forgotten ({{why}}): a later ' +
      'run of the configuration may point a lookup at one of them.',
  ],
  [
    'actNotes.lookupsOwedAgain',
    '{{count}} lookup(s) the run had set, which an earlier run of the configuration left owed, ' +
      'are given back empty and owed again: the next run sets them.',
  ],
  [
    'actNotes.lookupsNotOwed',
    'The lookups the run had set that this removal gave back empty could not be owed again ' +
      `({{why}}): ${NEXT_RUN} leaves them empty; set them by hand.`,
  ],
  [
    'actNotes.personContactsUnforgotten',
    'The contacts of the person accounts this removal gave back could not be forgotten ' +
      '({{why}}): the next insert of the configuration does not give the accounts what those ' +
      'contacts hold.',
  ],
  [
    'actNotes.setsLeftUnread',
    'What the duplicate rules of the target reported of the run could not be read ({{why}}): the ' +
      'empty DuplicateRecordSet records it left, if any, stay.',
  ],
];

/** What the take of a checkpoint says. */
const OF_A_TAKE: readonly SaidReason[] = [
  [
    'actNotes.movedUntold',
    'What changed in {{object}} while the checkpoint was taken could not be told ({{why}}): it ' +
      'holds these records as they were read, and a rewind treats what changed there meanwhile ' +
      'as changed since.',
  ],
];

/** What the audit of an org says of the inventories of its scheduled jobs, and why. */
const OF_AN_AUDIT: readonly SaidReason[] = [
  ['actNotes.audit.setAside', 'inventory set aside: {{path}}: {{why}}'],
  ['actNotes.audit.unread', 'no inventory read: {{why}}'],
  ['actNotes.audit.notSaved', 'nothing saved: {{why}}'],
  // Why one was set aside, or none was saved.
  ['actNotes.audit.why.name', 'its name is not one --save gives'],
  ['actNotes.audit.why.notJson', 'it does not read as JSON'],
  ['actNotes.audit.why.notOne', 'it does not read as an inventory of this SandForge'],
  ['actNotes.audit.why.ofAnotherHost', 'it is of {{host}}, not of the host its folder names'],
  ['actNotes.audit.why.notAHost', '{{host}} is not a host name'],
  ['actNotes.audit.why.folderUnread', '{{path}} could not be read: {{why}}'],
  ['actNotes.audit.why.jobsUnread', 'the scheduled jobs were not read'],
  [
    'actNotes.audit.why.hostUnknown',
    "the org's host is not known, and an inventory is kept by its host",
  ],
  [
    'actNotes.audit.why.truncated',
    'more jobs were there than were read: an inventory of part of them would have the next ' +
      'comparison call the others new',
  ],
  ['actNotes.audit.why.unwritten', 'it could not be written: {{why}}'],
  ['actNotes.audit.why.notAsked', 'the file reads no scheduled jobs (audits.schedules: false)'],
];

/**
 * What a clone's resume or its removal says of the calls the run had under
 * way when it stopped, looked for in the target: counted, not read back from a
 * sentence, so each is a code here.
 */
const OF_ITS_CALLS = {
  'actNotes.calls.cutResume':
    "The run's journal was cut before the last records it wrote, which the run itself named: " +
    'they are kept as its own and not written again: {{each}}.',
  'actNotes.calls.cutRemoval':
    "The run's journal was cut before the last records it wrote, which the run itself named: " +
    'they are deleted with its records: {{each}}.',
  'actNotes.calls.lookedFor':
    '{{count}} insert or upsert call(s) were under way when the run stopped, their answer never ' +
    'kept: their rows were looked for in {{org}}.',
  'actNotes.calls.foundResume':
    'Found in {{org}}, kept as written by the run and not written again: {{each}}.',
  'actNotes.calls.foundRemoval':
    'Found in {{org}}, kept as written by the run and deleted with its records: {{each}}.',
  'actNotes.calls.notFoundResume': 'Not in {{org}}, and written by the resume: {{each}}.',
  'actNotes.calls.notFoundRemoval': 'Not in {{org}}, nothing of them to delete: {{each}}.',
  'actNotes.calls.keptOutOfJobs':
    "Of those, never sent, their values being another row's, which kept them out of the Bulk API " +
    'job: {{each}}.',
  'actNotes.calls.alike':
    '{{count}} {{object}} record(s) of {{org}} hold the values of a row of those calls, and ' +
    'nothing says that the call wrote them and not someone, by hand or with another tool. They ' +
    'are kept as no record of the run: {{ids}}.',
  'actNotes.calls.untold':
    '{{count}} {{object}} row(s) of a Bulk API job cannot be told apart in the journal, and none ' +
    'of the records the job wrote for them is linked to a row.',
  'actNotes.calls.unattributedResume':
    'Written by a Bulk API job and matched to no row, kept as written by the run: {{each}}.',
  'actNotes.calls.unattributedRemoval':
    'Written by a Bulk API job and matched to no row, deleted with the records of the run: ' +
    '{{each}}.',
  'actNotes.calls.objectUnread': '{{object}} could not be read in {{org}}: {{why}}.',
  'actNotes.calls.keyMissingResume':
    'The key file that lets SandForge recognize the records of those rows is missing or cannot ' +
    'be read, so none of them could be matched. Put {{path}} back where the run kept it, then ' +
    'resume the run again.',
  'actNotes.calls.keyMissingRemoval':
    'The key file that lets SandForge recognize the records of those rows is missing or cannot ' +
    'be read, so none of them could be matched. Put {{path}} back where the run kept it, then ' +
    'delete the records of the run again.',
} as const;

/** What is said of those calls. */
export type CallNote = keyof typeof OF_ITS_CALLS extends `actNotes.calls.${infer What}`
  ? What
  : never;

/** `what` is said of those calls, and what it holds, as a page is sent it. */
export function callNote(what: CallNote, params: NonNullable<RunNotice['params']>): RunNotice {
  const code = `actNotes.calls.${what}` as const;
  const message = OF_ITS_CALLS[code].replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
    String(params[name] ?? ''),
  );
  return { code, params, message };
}

const NOTES: readonly SaidReason[] = [
  ...OF_A_REWIND,
  ...OF_ITS_UNDO,
  ...OF_A_REMOVAL,
  ...OF_A_TAKE,
  ...OF_AN_AUDIT,
  ...USERS_NOTES,
  ...OF_THE_LEDGERS,
];
const READ = reasonsReader(NOTES);

/** The code of a note no entry knows: a page shows its sentence as it came. */
export const UNWORDED = 'UNWORDED';

/**
 * A note as a page is sent it: the key of its words and what they hold, with
 * the sentence it came as, which a page shows where it has no words for it.
 *
 * @param said - The note, as the act wrote it.
 */
export function actNote(said: string): RunNotice {
  const words = READ(said);
  if (!words) return { code: UNWORDED, message: said };
  return { code: words.key, params: words.params, message: said };
}

/** The keys a page that shows such notes must hold words under. */
export function actNoteKeys(): string[] {
  return [...NOTES.map(([key]) => key), ...Object.keys(OF_ITS_CALLS)].sort();
}
