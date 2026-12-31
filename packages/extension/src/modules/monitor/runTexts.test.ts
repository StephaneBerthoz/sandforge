import path from 'node:path';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  REFUSAL_WORDINGS,
  emptyingReasonWordings,
  emptyingRefusalWordings,
  removalReasonWordings,
  rowNoteWordings,
  runLineWordings,
  runNoteWordings,
  runReactionReasonWordings,
  runTitleWordings,
  syncNoteWordings,
  syncOperationWordings,
} from '@sandforge/shared';
import { textsWritten, type TextSink, type TextWritten } from '../../test/textsWritten.js';
import { wordedIn } from '../../test/wordedTexts.js';

/** What Live Operations calls a run, and the step it is at: every module hands them here. */
const SAID_OF_A_RUN: readonly TextSink[] = [
  { of: 'LiveOperationTracker.register', argument: 2 },
  { of: 'LiveOperationTracker.updateProgress', argument: 4 },
  { of: 'sendOperationProgress', argument: 5 },
];

/** An org's own words, and the notes under a refused row, which `row-notes.ts` words. */
const NOT_OF_A_LINE: ReadonlySet<string> = new Set([
  'extractErrorMessage',
  'codeAndMessage',
  'errors',
]);

/** What no line says in the panel, by why. A text of these that is worded or gone is taken off. */
const NOT_SAID: Readonly<Record<string, readonly string[]>> = {
  'the page of the run draws no step, and Live Operations is given none of these': [
    'Validating template and building plan',
    'Seed complete',
    'Simulation complete',
    'Sync complete',
  ],
  'a key the deployment panel words, as `compare.deployment.progress`': [
    'retrieve',
    'tests',
    'components',
  ],
  "a combination of a selection, named by its configuration's own words": ['edge:<>'],
  'why a row failed, which the run’s result says beside it': [
    '<> names the owner of its opportunity, whose owner in the target could not be read.',
    '<> names a user the target has no counterpart of: a team member and a split go in for the ' +
      "opportunity's owner, which is the owner of its copy in the target, for a user an owner " +
      'mapping gives, or for a user of the same id the target holds active.',
    '<> names <>, which the target holds no active one of by that name: sent without it, the ' +
      'split would go in as one of the Revenue type.',
    'a split type',
    'the split type <>',
  ],
  'a mark a record is kept under, which no line is made of': [
    'the source does not hold it',
    "the source holds it outside its object's filter",
  ],
  'said of a Sync, whose results are worded by `sync-notes.ts`': [
    ' in full, as a delta run reads only what changed: "Run full next time" beside the ' +
      'configuration, or its mode set to full',
  ],
  "said of a Seed's preview, as the summary of what the platform writes": [
    'the relations of the users invited',
  ],
  'said by the page of Autopilot, which maps no record type': [
    '<> <> record type <>, which is inactive in the source org: the run matches only the active ' +
      'record types of the two orgs, by API name. Activate record type <> on <> in the source ' +
      'org, with one of that API name active in the target org.',
  ],
};

const EXTENSION = path.resolve(__dirname, '../../..').replaceAll('\\', '/');
const PACKAGES = path.posix.dirname(EXTENSION);
const SHARED = `${PACKAGES}/shared/src`;

let program: ts.Program | undefined;
/** The extension's program, what it takes of the shared package read from its sources: made once. */
function programOfTheExtension(): ts.Program {
  if (program) return program;
  const file = `${EXTENSION}/tsconfig.json`;
  const { config } = ts.readConfigFile(file, ts.sys.readFile);
  const { fileNames, options } = ts.parseJsonConfigFileContent(config, ts.sys, EXTENSION);
  program = ts.createProgram(fileNames, {
    ...options,
    noEmit: true,
    rootDir: undefined,
    paths: { '@sandforge/shared': [`${SHARED}/index.ts`] },
  });
  return program;
}

const isASource = (file: string): boolean =>
  (file.startsWith(`${EXTENSION}/src/`) || file.startsWith(`${SHARED}/`)) &&
  !file.startsWith(`${EXTENSION}/src/test/`) &&
  !file.endsWith('.test.ts');

describe('the lines the modules write of a run', () => {
  let texts: readonly TextWritten[] = [];
  beforeAll(() => {
    texts = textsWritten(programOfTheExtension(), SAID_OF_A_RUN, isASource, NOT_OF_A_LINE);
  }, 300_000);

  it('are read to their last note, through the functions that word it', () => {
    const read = texts.map(({ words }) => words.join('<>'));
    expect(read).toEqual(
      expect.arrayContaining([
        'Loading frozen dataset',
        '[dry-run] <>: <> <> would be copied (<>)',
        '<> may not be left empty, and names a <> record left aside',
        'held back, naming a user the target has nobody for (--owners same finds one of the same ' +
          'username, --owner-map gives another)',
      ]),
    );
  });

  it('are each worded for the panel, but those no line says', () => {
    const isWorded = wordedIn([...runLineWordings(), ...syncOperationWordings()]);
    const unworded = new Map(
      texts.flatMap(({ words, at }) => (isWorded(words) ? [] : [[words.join('<>'), at] as const])),
    );
    const known = new Set(Object.values(NOT_SAID).flat());
    const bare = [...unworded]
      .filter(([text]) => !known.has(text))
      .map(([text, at]) => `${at.replace(`${EXTENSION}/`, '')} says "${text}"`);
    expect(
      bare,
      'Live Operations says these in English in every language: give each a wording in ' +
        'packages/shared/src/utils/run-line-notes.ts (or run-operations.ts for a whole line), ' +
        'its words in the six languages, and an example in runWords.test.ts',
    ).toEqual([]);
    expect(
      [...known].filter((text) => !unworded.has(text)),
      'worded, or said no more',
    ).toEqual([]);
  });
});

/** What a page says of a kind of text a result holds, and where its words are given. */
interface SaidByAPage {
  /** What the texts are, as a failure names them. */
  readonly what: string;
  /** Where the results hold them, each under a type of theirs. */
  readonly held: readonly string[];
  /** What the page tells them by. */
  readonly wordings: () => ReadonlyArray<string | RegExp>;
  /** Where a text with none is given its words, and its example. */
  readonly to: string;
  /** Texts a type of theirs holds of another kind, which says them: worded there. */
  readonly ofAnother?: readonly string[];
}

/** What a removal and a rewind say of a record, in a type the results of a run share. */
const OF_A_REMOVAL: readonly string[] = [
  'Kept: the org did not say what the <> records that stay in it hang from (<>), and deleting these could delete them too. Run the same again to have it read again.',
  'Kept: <> records that stay hang from them, and the org deletes such records along.',
  'changed by someone before the rewind gave it the checkpoint’s values, left as it is now',
  'not written, its values not read: <>',
  'the org gave no answer for it.',
];

const ROW_WORDINGS = (): ReadonlyArray<string | RegExp> => [
  ...rowNoteWordings(),
  ...runNoteWordings(),
  ...syncNoteWordings(),
];

/**
 * What the pages say of the results of a run, kind by kind. A result and the
 * removal of its run share some of their types: what is said under a row is
 * known of a removal too.
 */
const SAID_OF_A_RESULT: readonly SaidByAPage[] = [
  {
    what: 'a note, or what stands under a refused row',
    held: [
      'ExecutionErrorSample.messages',
      'SeedObjectResult.errors',
      'SeedObjectResult.notes',
      'SeedObjectResult.writtenByThePlatform.refusal',
      'SeedKnowledgeOutcome.skipped',
      'SeedKnowledgeStep.notDone.reason',
      'SeedCsvExecuteResponse.payload.errors',
      'SeedCsvExecuteResponse.payload.stoppedFor',
      'CsvRowNotSent.said',
      'GrappeResult.errors',
      'CloneObjectResult.errors.message',
      'CloneObjectResult.rolesRefused.refusal',
      'CloneObjectResult.statusesLeftDraft.reasons',
      'CloneSecondPass.samples.messages',
      'ClonePreviewResult.objects.heldBack.why',
      'AutopilotRefusal.message',
      'AutopilotObjectCutShort.reason',
      'LinkedWithoutField.refusal',
      'SyncLinkedToExisting.refusal',
      'SyncObjectResult.errors',
      'SyncObjectResult.writtenByThePlatform.refusal',
      'SyncObjectResult.directRelations.refusal',
      'SyncObjectSimulation.notes',
      'ForgeDirectRelations.refusal',
      'ForgeDirectRelations.without.refusal',
      'FrozenEmailsTiedLate.notes',
      'FrozenLoadReportInfo.statuses.refused.detail',
      'FrozenPostLoadCheck.detail',
      'FrozenSkippedRecord.errors',
    ],
    wordings: ROW_WORDINGS,
    to:
      'packages/shared/src/utils/run-notes.ts, forge-notes.ts or result-notes.ts (row-notes.ts ' +
      'under a refused row anywhere, sync-notes.ts or sync-run-notes.ts of a Sync), with an ' +
      'example in runNoteWords.test.ts or the test of that table',
    ofAnother: OF_A_REMOVAL,
  },
  {
    what: 'what a line is about',
    held: ['ExecutionErrorSample.recordSummary', 'CloneSecondPass.samples.record'],
    wordings: runTitleWordings,
    to: 'packages/shared/src/utils/run-titles.ts, with an example in runNoteWords.test.ts',
  },
  {
    what: 'why a removal, a rewind or a restore left a record, or what it did first',
    held: [
      'ForgeUndoObjectResult.reasons',
      'ForgeRelationsGivenBack.reasons',
      'ForgeSweepObjectResult.reasons',
      'SyncRestoreObjectResult.reasons',
      'SyncUndeleteObjectResult.reasons',
      'RewindResidual.message',
      'RewindRecreatedObject.reasons',
      'FrozenRemovalPreviewObject.reasons',
      'DataOpsEmptyPassResult.reasons',
      'DataOpsEmptyUndoObject.reasons',
    ],
    wordings: () => [
      ...removalReasonWordings(),
      ...emptyingReasonWordings(),
      ...emptyingRefusalWordings().map(({ said }) => said),
      ...ROW_WORDINGS(),
    ],
    to:
      'packages/shared/src/utils/removal-reasons.ts (rewind-reasons.ts, emptying-reasons.ts), ' +
      'with an example in removalReasonWords.test.ts',
  },
  {
    what: "why the org's own reaction to a run was not counted",
    held: ['RunOrgReaction.reason', 'RunOrgReaction.jobsUnread', 'ForgeSweepAutomationGaps.error'],
    wordings: runReactionReasonWordings,
    to: 'packages/shared/src/utils/run-reaction-reasons.ts',
  },
];

/** The org's own words, which stay in its language. */
const THE_ORGS: ReadonlySet<string> = new Set(['extractErrorMessage', 'codeAndMessage']);

/** What a result holds that its page says otherwise, or never, by why. A text of these that is worded or gone is taken off. */
const SAID_OTHERWISE: Readonly<Record<string, readonly string[]>> = {
  'filled in before it is said, or said by a Real-Time session, which the panel tells from its counts':
    [
      '{who} hit {limit} on a call of {rows}.',
      '{who} hit {limit} on a call of {rows}: {calls}.',
      '{who} hit {limit} on a call of {rows}: sent {size} at a time, {calls}.',
      '{who} hit {limit} on a call of {rows}, and {alone} records sent on their own were refused too: not sent in smaller calls, {calls}.',
      '{rows} not sent in smaller calls: {why}.',
      'the session had spent the {allowed} smaller calls it allows itself in a day',
      'what the org has left today allowed the session none',
    ],
  'said of a dataset frozen, of an Autopilot run or of the users an event invites, which `run-line-notes.ts` words':
    [
      'the relations of the users invited',
      'it copies none. Invite them there, or clone the events with --owners same',
      ' — extract the dataset again, with rules that keep EmailMessageRelation.RelationType',
    ],
  'why a run stopped, which `runFileStopWords` reads before any table': [
    "The run's file could not take the line of a call of <> (<>): the call was not sent, nor any after it, and the run stopped there.",
  ],
  "the org's own code, and the words it says it in": [
    'REQUIRED_FIELD_MISSING: Required fields are missing: [<>]',
  ],
  'refused before the run by the schema of what the page sends, whose issues `schema-issue-words.ts` words':
    [
      'Template must have at least one object',
      'Record count must be positive',
      'Record count exceeds 100,000 — consider using grappe mode',
      'Batch size must be positive',
      'Rows, when given, are at least one',
      'A row is named by a key of 1 to <> characters',
      'The key "<>" names more than one row: each row is named once',
      'A row names its parent by a key of 1 to <> characters',
      'A row gives its values as fields and values',
      '<> is given a value no field takes: a text of at most <> characters, a number, true or false, or null',
      'Invalid rule type: <>',
      'The relation on <>.<> names between 1 and <> <> records by id, not <>',
      'The relation on <>.<> names <> parent(s) by something that is not a record id, 15 or 18 letters and digits: <>',
      'The relation on <>.<> names the same <> record more than once: each parent is given once',
      'The relation on <>.<> reads between 1 and <> existing <> records',
      'The relation on <>.<> gives each <> a number of children it cannot use',
      '<> gives <> row(s) and asks for <> record(s): an object with rows writes one record per row',
      '<> row "<>" names a parent row, and no relation places <> by key',
      '<> row "<>" names no <> row: a relation by key places every row under the one it names',
      '<> row "<>" is placed under <> "<>", which no <> row is',
      'The relation on <> places by key',
      '<>, which only the <> rows this run writes have',
      '<>, and <> has no rows to name',
      '<>, and <> has no rows to place',
      'The key "<>" names a row in two entries of <>, and <> is placed by key under them: name each <> row once',
    ],
  'of a seed no page draws the figures of, as the command line: the page says them from its counts':
    [
      'in another layout of the same fictional number',
      'The target refused the first form of an address or a phone number the seed drew, which reaches no one — <>.',
      'run with --keep-contact-points, or set keepContactPoints to true in the template',
      'set keepContactPoints: true on the resource',
      'email addresses and phone numbers',
      'email addresses',
      '<>: <> sets <> someone may be reached at; the records get ones that reach nobody in their place. To write them as <> holds them, <>.',
    ],
  'a line of the command line, which the page draws from its counts: a simulation says it another way':
    [
      '<>: set now.',
      '<> held a value by now: left as it was.',
      '<> were no longer in the target, or hidden from the user the run writes as: owed it no longer.',
      '<> record(s) written by the platform with their person account, not sent: each linked to the contact the target holds with it; <> of the accounts given the fields of their contact its own write did not carry.',
      '<> record(s) written by the platform with their person account, not sent: each linked to the contact the target holds with it; <> of the accounts given the fields of their contact their own write did not carry.',
      '<> given without <>, which the target does not take there.',
      '<> was not given the fields of its contact: the run was stopped first, and the next run gives them.',
      '<> were not given the fields of their contact: the run was stopped first, and the next run gives them.',
      "An account was not given its contact's fields: <>",
    ],
  'the records gone from the source since the run was stopped, which the page draws in a card of their own, from `goneFromSource`':
    [
      '(<>: gone from the source org)',
      'Restored from its recycle bin, ',
      ', or the user connected there no longer sees ',
      '<> <> record this clone starts from is no longer in the source org<>it: what is left to copy of it, and of what was deleted with it, is not copied (<>). <>it is read again when the run is taken up or retried.',
      '<> <> records this clone starts from are no longer in the source org<>them: what is left to copy of them, and of what was deleted with them, is not copied (<>). <>they are read again when the run is taken up or retried.',
      '<> <> record this run was still to write is no longer in the source org<>it: it is not copied (<>). <>it goes in when the run is taken up or retried.',
      '<> <> records this run was still to write are no longer in the source org<>them: they are not copied (<>). <>they go in when the run is taken up or retried.',
    ],
  'the name of an object and a field, or of one record: no words of a language': [
    'OwnerId → User (<> record)',
    'OwnerId → User (<> records)',
    '<> source=<> target=<> <>=<source <>>',
    'contact <> to account <>',
  ],
};

/** Whether a text is a sentence, or a part of one: a word alone is a code, a value or the name of a field. */
const isSaid = ({ words }: TextWritten): boolean =>
  /[\p{L}\d’'>]{2,},? [\p{L}\d<‘’"'(]/u.test(words.join('<>'));

describe('the sentences and the titles the modules put in a result', () => {
  const read = new Map<SaidByAPage, readonly TextWritten[]>();
  beforeAll(() => {
    for (const kind of SAID_OF_A_RESULT) {
      const sinks = kind.held.map((held) => ({ held }));
      read.set(
        kind,
        textsWritten(programOfTheExtension(), sinks, isASource, THE_ORGS).filter(isSaid),
      );
    }
  }, 300_000);

  /** Each text of a kind its page has no words for, with where it is written. */
  const unwordedOf = (kind: SaidByAPage): Array<readonly [text: string, at: string]> => {
    const isWorded = wordedIn(kind.wordings());
    return (read.get(kind) ?? []).flatMap(({ words, at }) =>
      isWorded(words) ? [] : [[words.join('<>'), at] as const],
    );
  };

  it.each([
    ['a note', 0, 'The Bulk API job did not write this row.'],
    ['a title', 1, '(latest versions of the files)'],
    ['a removal', 2, 'The recycle bin could not be read: <>'],
    ['a reaction', 3, 'the read failed (<>)'],
  ])('are read where the results hold them: %s', (_, kind, text) => {
    const texts = (read.get(SAID_OF_A_RESULT[kind]) ?? []).map(({ words }) => words.join('<>'));
    expect(texts).toContain(text);
  });

  it.each(SAID_OF_A_RESULT)('are each worded for the pages: $what', (kind) => {
    const known = new Set([...Object.values(SAID_OTHERWISE).flat(), ...(kind.ofAnother ?? [])]);
    const bare = unwordedOf(kind)
      .filter(([text]) => !known.has(text))
      .map(([text, at]) => `${at.replace(`${PACKAGES}/`, '')} says "${text}"`);
    expect(
      [...new Set(bare)],
      `A page says these in English in every language: give each a wording in ${kind.to}, and its ` +
        'words in the six languages; or, of one its page says by a code or a figure, its reason ' +
        'in SAID_OTHERWISE',
    ).toEqual([]);
  });

  it('are, of those said otherwise, each unworded still', () => {
    const unworded = new Set(SAID_OF_A_RESULT.flatMap(unwordedOf).map(([text]) => text));
    expect(
      Object.values(SAID_OTHERWISE)
        .flat()
        .filter((text) => !unworded.has(text)),
      'worded, or said no more',
    ).toEqual([]);
  });

  it('are worded by the kind that says them, those a type holds of another', () => {
    const isWorded = wordedIn(SAID_OF_A_RESULT[2].wordings());
    expect(OF_A_REMOVAL.filter((text) => !isWorded(text.split('<>')))).toEqual([]);
  });

  it('refuses a sentence no table words', () => {
    const isWorded = wordedIn([
      ...ROW_WORDINGS(),
      ...REFUSAL_WORDINGS.map(({ said }) => said),
      ...removalReasonWordings(),
    ]);
    expect(isWorded(['A sentence nobody gave its words of ', '.'])).toBe(false);
  });
});
