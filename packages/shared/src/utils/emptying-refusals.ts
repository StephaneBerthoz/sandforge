/**
 * What an emptying, its simulation or its undo is refused for, told by what
 * the extension says of it, for the panel to say it in its own language.
 *
 * The extension writes each in English, for the command line and the log too.
 * They are recognized here word for word, so one changed where it is written
 * is changed here with it: `dataOpsRefusalWords.test.ts`, in the extension,
 * reads both.
 */

import { CALLS_RUNNING, CALLS_RUNNING_LISTS } from './calls-running.js';
import { notOpenedRefusals } from './not-opened-refusals.js';
import {
  wording,
  wordsIn,
  type SyncNoteWords,
  type Wording,
  type WordingLists,
} from './wordings.js';

/** What an emptying of an org nothing typed ends on. */
const UNTYPED = 'SandForge empties no org it cannot tell from a production one.';

/** The people at work, as many ways as the refusal says them: a count that may be short, one the simulation did not name, a last change that is known. */
const PEOPLE: readonly Wording[] = [
  ['dataopsEmpty.refused.peopleAtLeast', 'At least '] as const,
  ['dataopsEmpty.refused.people', ''] as const,
].flatMap(([key, least]) =>
  [
    [['dataopsEmpty.refused.peopleUnnamed'], ' the simulation did not name'] as const,
    [[], ''] as const,
  ].flatMap(([unnamedKeys, unnamed]) =>
    [
      [['dataopsEmpty.refused.peopleLast'], ', the last at {{startedAt}}'] as const,
      [[], ''] as const,
    ].map(([lastKeys, last]) =>
      wording(
        [key, ...unnamedKeys, ...lastKeys, 'dataopsEmpty.refused.peopleWay'],
        `${least}{{number}} [person|people]${unnamed} other than the user SandForge deletes as ` +
          `changed records of these objects in {{name}} in the last hour${last}: their work ` +
          'would be lost with the emptying. Empty once they have stopped, or tick the box that ' +
          'lets their work be lost, to empty all the same.',
      ),
    ),
  ),
);

/** The people whose work a stopped emptying taken up would delete, sentence by sentence. */
const CHANGED_WHILE_STOPPED: readonly Wording[] = [
  ...(
    [
      ['dataopsEmpty.refused.sinceAtLeast', 'At least '],
      ['dataopsEmpty.refused.since', ''],
    ] as const
  ).map(([key, least]) =>
    wording(
      key,
      `${least}{{number}} [person|people] changed records of these objects in {{name}} since ` +
        '{{startedAt}}.',
    ),
  ),
  wording('dataopsEmpty.refused.sinceLast', 'The last change was at {{startedAt}}.'),
  wording(
    'dataopsEmpty.refused.sinceOwn',
    'The user SandForge deletes as made some of these changes.',
  ),
  wording(
    'dataopsEmpty.refused.sinceLostForGood',
    'Taking the emptying up would delete that work for good.',
  ),
  wording('dataopsEmpty.refused.sinceLost', 'Taking the emptying up would delete that work.'),
  wording(
    'dataopsEmpty.refused.sinceWayUndo',
    'Look at what was changed, then tick the box that lets it be lost to take the emptying up ' +
      'all the same, or undo it and simulate again.',
  ),
  wording(
    'dataopsEmpty.refused.sinceWay',
    'Look at what was changed, then tick the box that lets it be lost to take the emptying up ' +
      'all the same.',
  ),
];

const REFUSALS: readonly Wording[] = [
  // What was not done, which each refusal ends on.
  wording('dataopsEmpty.refused.nothingDeleted', 'Nothing was deleted.'),
  wording(
    'dataopsEmpty.refused.nothingRead',
    '[No record was read or deleted|Nothing was read or deleted].',
  ),
  wording('dataopsEmpty.refused.nothingBack', 'Nothing was brought back.'),

  // The org, held by another act of this machine.
  wording(
    'dataopsEmpty.refused.writingRun',
    'A SandForge run is writing to {{name}}: empty it once it has ended.',
  ),
  ...(
    [
      ['dataopsEmpty.refused.writingCheckpoint', 'A checkpoint of {{name}} is being taken'],
      ['dataopsEmpty.refused.writingRewind', 'A rewind is writing to {{name}}'],
      ['dataopsEmpty.refused.writingUndo', 'An undo is writing to {{name}}'],
      [
        'dataopsEmpty.refused.writingEmpty',
        'An emptying of its objects, or its undo, is writing to {{name}}',
      ],
      ['dataopsEmpty.refused.writingDelete', 'SandForge is deleting checkpoints of {{name}}'],
    ] as const
  ).map(([key, what]) =>
    wording(key, `${what} (process {{pid}} on {{_}}): empty once it has ended.`),
  ),
  // Read with the sentence after it, which the name of the folder would hold too.
  wording(
    ['dataopsEmpty.refused.lockNotKept', 'dataopsEmpty.refused.nothingRead'],
    'The lock of the org cannot be kept in {{path}}. Nothing was read or deleted.',
  ),
  wording(
    'dataopsEmpty.refused.openRun',
    'The last emptying of {{name}} ({{runId}}) stopped part way: resume it, or undo it, before ' +
      'another one starts, so that its Undo still reaches the org as it was.',
  ),

  // What the org is.
  wording(
    'dataopsEmpty.production',
    '{{org}} is a production org, or cannot be told from one: {{why}}. Emptying is for sandboxes, ' +
      'scratch orgs and Developer Edition orgs: SandForge never empties objects of a production ' +
      'org, and nothing lifts this.',
  ),
  wording(
    'dataopsEmpty.refused.staging',
    '{{name}} is a sandbox marked Staging: it holds real data, and SandForge never empties the ' +
      'whole of it. Pick the objects to empty instead, which Production Guard asks about, or ' +
      "unmark it on the Organizations page if it holds nobody's work.",
  ),
  ...notOpenedRefusals({ key: 'dataopsEmpty.refused.untyped', said: UNTYPED }),
  ...(
    [
      ['dataopsEmpty.refused.untypedNotReached', '{{name}} was not reached. {{why}}'],
      [
        'dataopsEmpty.refused.untypedSession',
        '{{name}} refused the session SandForge holds for it ({{why}}): reconnect it — Reconnect ' +
          'on the Organizations page, or {{_}} — then try again.',
      ],
      [
        'dataopsEmpty.refused.untypedNoAnswer',
        '{{name}} did not answer ({{why}}): try again once it answers.',
      ],
      [
        'dataopsEmpty.refused.untypedRefused',
        '{{name}} would not show its Organization record ({{why}}): reading it takes the View ' +
          'Setup and Configuration permission, which the user SandForge connects as lacks: give ' +
          'it to them, or connect as a user who has it.',
      ],
    ] as const
  ).map(([key, why]) => wording([key, 'dataopsEmpty.refused.untyped'], `${why} ${UNTYPED}`)),

  // What it would take.
  ...(
    [
      ['dataopsEmpty.refused.noUndoAtLeast', 'at least {{number}}'],
      ['dataopsEmpty.refused.noUndoAbout', 'about {{number}}'],
      ['dataopsEmpty.refused.noUndoUpTo', 'up to {{number}}'],
      ['dataopsEmpty.refused.noUndo', '{{number}}'],
    ] as const
  ).flatMap(([key, records]) =>
    (
      [
        [[key], ''],
        [[key, 'dataopsEmpty.refused.noUndoAccount'], ', and Account,'],
      ] as const
    ).map(([keys, account]) =>
      wording(
        keys,
        `${records} record(s) would stay deleted after Undo ({{_}})[|: some are deleted before a ` +
          'record they name, as Salesforce requires, and once both are deleted, Undo cannot ' +
          'bring them back]. ' +
          `Accept it to empty all the same, or leave those objects${account} out.`,
      ),
    ),
  ),
  wording(
    'dataopsEmpty.refused.apiBudget',
    'The emptying takes about {{number}} API requests, and {{name}} has {{max}} left today. ' +
      'Empty fewer objects, or tomorrow.',
  ),
  wording(
    'dataopsEmpty.refused.bulkBatches',
    "The emptying's Bulk API jobs take about {{number}} batches, and {{name}} has {{max}} left " +
      'today. Empty fewer records, or tomorrow.',
  ),
  ...(
    [
      ['dataopsEmpty.refused.hardDeleteUnread', 'could not be read to have it ({{why}}). '],
      [
        'dataopsEmpty.refused.hardDelete',
        "doesn't have it: Salesforce refuses the job as it is opened. ",
      ],
    ] as const
  ).map(([key, has]) =>
    wording(
      key,
      'Deleting for good needs Bulk API Hard Delete, and the user SandForge deletes as ' +
        `${has}Give the user a permission set with Bulk API Hard Delete, or empty to the recycle ` +
        'bin, which Undo brings back.',
    ),
  ),
  ...PEOPLE,
  ...CHANGED_WHILE_STOPPED,

  // What changed, or went, since the simulation.
  wording(
    'dataopsEmpty.refused.changed',
    '{{name}} changed since the simulation, beyond what was confirmed: {{changes:changed}}[|; …]. ' +
      'Simulate the emptying again.',
  ),
  wording(
    'dataopsEmpty.refused.changedUnderWay',
    '{{apiName}} now holds {{number}} records to delete, where the simulation counted {{max}}: the ' +
      'org changed beyond what was confirmed, and the emptying stopped before deleting any of ' +
      'them. Simulate again, then empty what is left; what was already deleted can be undone ' +
      'first, unless it was deleted for good.',
  ),
  wording(
    'dataopsEmpty.refused.simulationStopped',
    'The simulation was stopped before every count was in: simulate again.',
  ),
  wording(
    'dataopsEmpty.refused.simulationGone',
    'The simulation this emptying was confirmed on is no longer kept on this machine — a ' +
      'simulation is kept a day: simulate again, then empty.',
  ),
  wording(
    'dataopsEmpty.refused.nothingToTakeUp',
    '{{runId}} is not the last emptying of {{name}} stopped part way: there is nothing of it to ' +
      'take up.',
  ),

  // The gates it passes before it writes.
  wording(
    'dataopsEmpty.refused.noCheckpoints',
    'Checkpoints cannot be taken from here: run without Checkpoint first.',
  ),
  wording(
    ['dataopsEmpty.refused.guardRefused', 'dataopsEmpty.refused.nothingDeleted'],
    'Production Guard refused the emptying: {{why}}. Nothing was deleted.',
  ),
  wording(
    'dataopsEmpty.refused.guardDeclined',
    "The emptying was declined at Production Guard's confirmation.",
  ),
  wording(
    'dataopsEmpty.refused.stoppedAtCheckpoint',
    'The emptying was stopped while its checkpoint was taken.',
  ),

  // An undo.
  wording(
    'dataopsEmpty.refused.undoWaits',
    'The emptying {{runId}} was cut off as it deleted, and the org may not be through: ' +
      '{{calls:running}}. Undone now, it would end as undone, and they would go to the recycle bin ' +
      'after it.',
  ),
  wording(
    'dataopsEmpty.refused.undoWaitsDraft',
    'The emptying {{runId}} was cut off as it set records to Draft, and the org may not be ' +
      'through: {{calls:running}}. Undone now, it would end as undone, and they would be set to ' +
      'Draft after it.',
  ),
  wording(
    'dataopsEmpty.refused.undoWaitsBoth',
    'The emptying {{runId}} was cut off as it deleted, and the org may not be through: ' +
      '{{calls:running}}. Undone now, it would end as undone, and they would go to the recycle ' +
      'bin or be set to Draft after it.',
  ),
  wording(
    'dataopsEmpty.refused.notLast',
    '{{runId}} is not the last emptying of {{name}}: Undo reaches the last one alone, as what a ' +
      'later emptying deleted may hang from what this one did.',
  ),
  wording(
    'dataopsEmpty.refused.deletedForGood',
    '{{runId}} deleted for good: Salesforce brings back nothing a hard delete deleted, along ' +
      'with other records or not.',
  ),
  wording('dataopsEmpty.refused.undoneAlready', '{{runId}} was undone already.'),
  wording(
    'dataopsEmpty.refused.journalEmpty',
    'The journal of this emptying names nothing it was to do.',
  ),
  wording(
    'dataopsEmpty.refused.journalLine',
    'Line {{at}} of the journal of this emptying does not read: the journal is not used.',
  ),
  wording(
    'dataopsEmpty.refused.journalGone',
    'The journal of this emptying is not on this machine.',
  ),
  wording(
    'dataopsEmpty.refused.journalGone',
    'No journal of the emptying {{_}} is on this machine.',
  ),
];

/** What the org holds more of than the simulation showed, change by change. */
const CHANGED: readonly Wording[] = [
  wording('dataopsEmpty.refused.changedAdded', 'the emptying would now empty {{apiName}} too'),
  wording(
    'dataopsEmpty.refused.changedUncounted',
    '{{apiName}} could not be counted again ({{why}})',
  ),
  wording(
    'dataopsEmpty.refused.changedAlongUncounted',
    'the {{apiName}} record(s) the emptying would delete too could not be counted again',
  ),
  wording(
    'dataopsEmpty.refused.changedAlong',
    'the emptying would now delete {{number}} {{apiName}} record(s) too, where the simulation ' +
      'counted {{max}}',
  ),
  wording(
    'dataopsEmpty.refused.changedUndo',
    'more records would stay deleted after Undo than the simulation said',
  ),
];

/** What changed, and the deletes an undo waits for. */
const LISTS: WordingLists = {
  changed: CHANGED,
  running: CALLS_RUNNING,
  ...CALLS_RUNNING_LISTS,
};

/**
 * What a refusal of an emptying says, for a panel to say it in its own
 * language.
 *
 * @param text - The refusal as the extension wrote it.
 * @returns Its sentences in order, or nothing when a part of it is not known.
 */
export function emptyingRefusalWords(text: string): SyncNoteWords[] | undefined {
  return wordsIn(text, REFUSALS, LISTS);
}

/**
 * Each sentence the panel holds words for, as the extension writes it, with its
 * keys, the calls an undo waits for aside (`callsRunningKeys`).
 */
export function emptyingRefusalWordings(): readonly Wording[] {
  return [...REFUSALS, ...CHANGED];
}
