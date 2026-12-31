import { describe, expect, it } from 'vitest';
import { encryptedViewWords, removalReasonKeys, removalReasonWords } from '@sandforge/shared';
import { inRewindWords } from '../../modules/checkpoint/rewindOrg.js';
import {
  dependentsUnreadWords,
  dependentsUnsaidWords,
} from '../../modules/forge/everyDependent.js';
import {
  undeletableReason,
  whoChangedUnread,
  writtenUnanswered,
} from '../../modules/forge/ForgeRunRemoval.js';
import { othersUnreadWords } from '../../modules/forge/changedMeanwhile.js';
import { notCountedUnderOthers } from '../../modules/forge/underOtherParts.js';
import { OTHER_VERSIONS_KEPT } from '../../modules/seed/articleRemoval.js';
import { SETS_TAKEN_AFTER } from '../../modules/seed/seedRunSweep.js';
import { fieldsLeftWords } from '../../modules/sync/SyncRunRestore.js';
import { readUnansweredCalls } from '../../modules/sync/unansweredCalls.js';
import { sentencesOf } from '../../test/sentencesOf.js';
import { notSplitNote, smallerCallsNote, type SmallerCalls } from '../common/governorLimit.js';
import { HELD_TO_THE_STANDARD_PRICE } from '../common/standardPriceAmounts.js';
import { lockResendNote } from './deleteRecords.js';
import { namedDraftNote, type Drafted } from './recordsToDraft.js';
import { KEPT_IN_BIN_WORDS, NOT_UNDELETABLE_WORDS } from './recycleBin.js';
import { emailNobodyDeletes, emailsSaidOnce } from './undeletableEmails.js';

/** What a limit refused a call of 116 for, `more` of it changed. */
const limit = (more: Partial<SmallerCalls> = {}): SmallerCalls =>
  ({
    objectApiName: 'Contact',
    op: 'delete',
    from: 116,
    to: 200,
    rows: 0,
    extraCalls: 0,
    alone: 0,
    notSplit: 0,
    keptWhole: 0,
    wholeAlone: false,
    ...more,
  }) as SmallerCalls;
const LEDGER = {
  automation: 'Ledger_Trigger',
  event: 'before delete',
  limit: 'Too many SOQL queries',
};
const UNREAD = fieldsLeftWords('Contact', {
  fields: ['Email', 'Phone'],
  why: 'INVALID_EMAIL_ADDRESS: no',
});
const [NOT_COUNTED] =
  notCountedUnderOthers({
    objects: new Map([['Order', ['OrderItem']]]),
    unread: new Set(['Order']),
  } as unknown as Parameters<typeof notCountedUnderOthers>[0]).get('OrderItem') ?? [];

/** An order the pass set to Draft, and what is said of its status: of it, or of all of them. */
const ORDER: Drafted = {
  objectApiName: 'Order',
  id: '801000000000001AAA',
  status: 'Activated',
  draft: 'Draft',
};
const STILL_ACTIVATED =
  'Not set back to Draft for the delete, and still Activated: the org refused it — LOCKED: no';
const NOT_READ_BACK = 'Status set to Draft for the delete, and not read back to be restored: reset';

/** The reasons a function writes, each with its key and what the page is given. */
const WRITTEN: ReadonlyArray<readonly [said: string, key: string, params: object]> = [
  [HELD_TO_THE_STANDARD_PRICE, 'heldToTheStandardPrice', {}],
  [
    lockResendNote(['deleted', 'gone', 'refused', 'refused'])[0],
    'lockResent',
    { count: 4, deleted: 1, gone: 1, refused: 2 },
  ],
  [lockResendNote(['gone'])[0], 'lockResent', { count: 1, deleted: 0, gone: 1, refused: 0 }],
  [
    smallerCallsNote(limit()),
    'limitHit',
    { who: "The target's automation", limit: 'a Salesforce limit', from: 116 },
  ],
  [
    smallerCallsNote(limit({ ...LEDGER, extraCalls: 1 })),
    'limitHitCosting',
    { who: 'Ledger_Trigger (before delete)', limit: 'Too many SOQL queries', from: 116, calls: 1 },
  ],
  [
    smallerCallsNote(limit({ ...LEDGER, to: 58, rows: 116, extraCalls: 3 })),
    'limitSmaller',
    { size: 58, calls: 3 },
  ],
  [
    smallerCallsNote(limit({ ...LEDGER, extraCalls: 3, wholeAlone: true })),
    'limitRefusedAlone',
    { alone: expect.any(Number) as number, calls: 3 },
  ],
  [notSplitNote(1200, 40, 'removal'), 'notSmallerSpent', { count: 1200, max: 40 }],
  [notSplitNote(12, 0, 'removal'), 'notSmallerNone', { count: 12 }],
  [undeletableReason('Contact', 12), 'undeletable', { object: 'Contact', count: 12 }],
  [
    inRewindWords(undeletableReason('Contact', 12)),
    'undeletableRewind',
    { object: 'Contact', count: 12 },
  ],
  [whoChangedUnread('reset'), 'whoChangedUnread', { why: 'reset' }],
  [writtenUnanswered(3), 'writtenUnanswered', { count: 3 }],
  [othersUnreadWords('Contact', 'reset'), 'othersUnread', { object: 'Contact', why: 'reset' }],
  [NOT_COUNTED, 'notCounted', { object: 'Order' }],
  [dependentsUnreadWords('Case', 'reset'), 'hangsUnread', { object: 'Case', why: 'reset' }],
  [dependentsUnsaidWords('Contact', 'reset'), 'hangsUnsaid', { object: 'Contact', why: 'reset' }],
  [
    namedDraftNote('Order', STILL_ACTIVATED, ORDER, [ORDER]),
    'draftNamed',
    { object: 'Order', record: ORDER.id, why: STILL_ACTIVATED },
  ],
  [
    namedDraftNote('Order', NOT_READ_BACK, undefined, [ORDER]),
    'draftsNamed',
    { object: 'Order', why: `${NOT_READ_BACK}.`, records: `${ORDER.id} (Activated)` },
  ],
  [OTHER_VERSIONS_KEPT, 'otherVersions', {}],
  [SETS_TAKEN_AFTER, 'setsAfter', {}],
  [
    emailsSaidOnce(['02s1', '02s2'].map(emailNobodyDeletes))[0],
    'emailsNobodyDeletes',
    { count: 2, emails: '02s1, 02s2' },
  ],
  [KEPT_IN_BIN_WORDS, 'keptInBinWith', {}],
  [NOT_UNDELETABLE_WORDS, 'neverAlone', {}],
  [
    UNREAD,
    'valueNotTaken',
    { fields: 'Contact.Email, Contact.Phone', why: 'INVALID_EMAIL_ADDRESS: no' },
  ],
  [
    inRewindWords(UNREAD),
    'valueNotTakenRewind',
    { fields: 'Contact.Email, Contact.Phone', why: 'INVALID_EMAIL_ADDRESS: no' },
  ],
  [
    inRewindWords('The values from before the run could not be read: reset'),
    'valuesUnreadRewind',
    { why: 'reset' },
  ],
];

const FORGE = 'modules/forge/ForgeRunRemoval.ts';
const RESTORE = 'modules/sync/SyncRunRestore.ts';
const DRAFTS = 'core/removal/recordsToDraft.ts';
const PASS = 'core/removal/deletePass.ts';
const ABOVE = 'core/removal/keptAbove.ts';
/** Where a removal makes again the relations of contacts to other accounts. */
const AGAIN_FILE = 'modules/sync/relationsMadeAgain.ts';
const RELATIONS = 'relation(s) of contacts to other accounts were deleted first: ';
const FIRST = `2 ${RELATIONS}Salesforce refuses an account while one of its contacts is related to another.`;
const LEFT =
  'Relations of its contacts to other accounts were left: which of the accounts refused are kept by other records could not be read: ';
const NOT_READ = 'Relations of its contacts to other accounts could not be read: ';
const NOT_DELETED = 'Relations of its contacts to other accounts could not be deleted: ';
const UNCHECKED = 'refused record(s) could not be read back once the rest had gone, to tell ';
const TOOK = 'whether deleting a parent after them deleted them too';
const KEPT =
  'Salesforce still lists it as deleted but will not bring it back: emptied from the recycle ' +
  'bin, or kept there for good — deleted on its own before a record it hangs from was deleted ' +
  "after it (the org answers 'Entity is not in the recycle bin')";
const UNKEPT =
  'more refused record(s) were counted, not kept for a second try: the reasons given are those ' +
  'of the records kept.';
const AGAIN = 'Refused at first, sent again once the rest had gone';
const LASTING =
  "sees them — out of that user's sight, in the recycle bin, or deleted for good — are not " +
  'counted as deleted (the recycle bin could not be read: ';
const RELATIONS_GONE =
  ' relation(s) of its contacts to other accounts were deleted first: Salesforce refuses an ' +
  'account while one is there, and never brings one back from the recycle bin.';
const ENCRYPTED = ': not kept, encrypted — ';
const RUN_USER = "the run's user";
const MASKED = 'read their values from before masked; left as the run wrote them';
const MASKS = 'and their values from before may have been masks; left as the run wrote them';

/**
 * The reasons written where they are given, with the pieces of them the file
 * must hold: the reason whole where none is named.
 */
const IN_PLACE: ReadonlyArray<
  readonly [said: string, key: string, file: string, pieces: readonly string[]]
> = [
  [
    'Which of them the deletes left empty could not be read (QUERY_TIMEOUT): delete the empty ' +
      'ones in the org, from the Duplicate Record Sets tab.',
    'setsEmptyUnread',
    'modules/seed/seedRunSweep.ts',
    [
      'Which of them the deletes left empty could not be read (',
      '): delete the empty ones in the org, from the Duplicate Record Sets tab.',
    ],
  ],
  ['The org gave no reason.', 'noReason', 'core/removal/deleteRecords.ts', []],
  ['The org gave no answer for it.', 'noAnswer', 'core/removal/deleteRecords.ts', []],
  [
    'The org gave no answer for its document.',
    'noAnswerDocument',
    'core/removal/deleteRecords.ts',
    [],
  ],
  ['The job gave no result for it.', 'noResult', 'core/removal/deleteRecords.ts', []],
  [`3 ${UNKEPT}`, 'unkept', PASS, [` ${UNKEPT}`]],
  [
    'Not visible: 4 record(s) found neither in the org nor in its recycle bin, as the user the ' +
      "removal runs as sees them — out of that user's sight, or deleted for good — are not " +
      'counted as deleted.',
    'notVisible',
    FORGE,
    [
      ' record(s) found neither in the org nor in its recycle bin, as the user the removal runs ' +
        "as sees them — out of that user's sight, or deleted for good — are not counted as deleted.",
    ],
  ],
  [
    `Not visible: 4 record(s) not found in the org, as the user the removal runs as ${LASTING}reset)`,
    'notVisibleBinUnread',
    FORGE,
    [` record(s) not found in the org, as the user the removal runs as ${LASTING}`],
  ],
  [
    'Who changed them since the run could not be read: reset',
    'changersUnread',
    FORGE,
    ['Who changed them since the run could not be read: '],
  ],
  [
    'Kept: Case, Task records that stay hang from them, and the org deletes such records along.',
    'heldByLeft',
    ABOVE,
    ['Kept: ', ' records that stay hang from them, and the org deletes such records along.'],
  ],
  [
    'Kept: the org did not say what the Task records that stay in it hang from (reset), and ' +
      'deleting these could delete them too. Run the same again to have it read again.',
    'aboveUnread',
    ABOVE,
    [
      'Kept: the org did not say what the ',
      ' records that stay in it hang from (',
      '), and deleting these could delete them too. Run the same again to have it read again.',
    ],
  ],
  ['The org gave a record without its Id.', 'recordNoId', 'modules/forge/everyDependent.ts', []],
  [
    'Not checked: what hangs from them through Vote.ParentId, Topic.ParentId, which the org ' +
      'deletes along but does not let be read by the record it hangs from.',
    'hangsUnchecked',
    FORGE,
    [
      'Not checked: what hangs from them through ',
      ', which the org deletes along but does not let be read by the record it hangs from.',
    ],
  ],
  [
    'Its articles could not be read: reset',
    'articlesUnread',
    FORGE,
    ['Its articles could not be read: '],
  ],
  [
    '3 of them name a record of the run the removal may keep: deleted only if it goes',
    'setsMaybe',
    'modules/seed/seedRunSweep.ts',
    [' of them name a record of the run the removal may keep: deleted only if it goes'],
  ],
  [FIRST, 'relationsFirst', PASS, [FIRST.slice(1)]],
  [`3${RELATIONS_GONE}`, 'relationsDeleted', FORGE, [RELATIONS_GONE]],
  [
    '2 of them are of accounts that stay. Make them again in the org: contact ' +
      '003000000000001AAA to account 001000000000001AAA, and 1 more.',
    'relationsToMakeAgain',
    FORGE,
    [' of them are of accounts that stay. Make them again in the org: ', ' to account ', 'and '],
  ],
  [
    '2 relation(s) to accounts that stay, of contacts that go with them: where Salesforce ' +
      'refuses an account for one, they are deleted first, and it never brings one back from ' +
      'the recycle bin.',
    'relationsInTheWay',
    FORGE,
    [
      ' relation(s) to accounts that stay, of contacts that go with them: where Salesforce ' +
        'refuses an account for one, they are deleted first, and it never brings one back from ' +
        'the recycle bin.',
    ],
  ],
  [`${LEFT}reset`, 'relationsUnread', 'core/removal/relatedAccounts.ts', [LEFT]],
  [`${NOT_READ}reset`, 'relationsNotRead', 'core/removal/contactRelations.ts', [NOT_READ]],
  [`${NOT_DELETED}reset`, 'relationsNotDeleted', 'core/removal/contactRelations.ts', [NOT_DELETED]],
  [
    `${AGAIN}: 4 deleted, 1 already gone, 2 kept for records that stay, 5 kept, what hangs from ` +
      'them not read, 3 refused again.',
    'secondTry',
    FORGE,
    [
      AGAIN,
      ' deleted',
      ' already gone',
      ' kept for records that stay',
      ' kept, what hangs from them not read',
      ' refused again',
    ],
  ],
  [
    `${AGAIN}: 4 deleted, 2 kept, changed by someone since they were first sent, 3 refused again.`,
    'secondTry',
    FORGE,
    [' kept, changed by someone since they were first sent'],
  ],
  [
    'Refused again once the rest had gone. DELETE_FAILED: held',
    'refusedAgain',
    FORGE,
    ['Refused again once the rest had gone. '],
  ],
  [`Not checked: 4 ${UNCHECKED}${TOOK}.`, 'notChecked', PASS, ['Not checked: ', UNCHECKED, TOOK]],
  [`Not checked: 4 ${UNCHECKED}${TOOK} — reset`, 'notCheckedWhy', PASS, [TOOK]],
  [
    'Status set to Draft for the delete, and not read back to be restored: reset',
    'draftUnread',
    DRAFTS,
    ['Status set to ', ' for the delete, and not read back to be restored: '],
  ],
  [
    'Not set back to Draft for the delete, and still Activated: the org refused it — LOCKED: no',
    'draftRefused',
    DRAFTS,
    ['Not set back to ', ' for the delete, and still ', ': the org refused it — '],
  ],
  [
    'Status set to Draft for the delete, then back to In Review.',
    'draftGivenBack',
    DRAFTS,
    [' for the delete, then back to '],
  ],
  [
    'Status set to Draft for the delete, and left there: the org refused In Review back — no',
    'draftLeft',
    DRAFTS,
    [' for the delete, and left there: the org refused ', ' back — '],
  ],
  [
    'The recycle bin could not be read: reset',
    'binUnread',
    'modules/sync/SyncRunUndelete.ts',
    ['The recycle bin could not be read: '],
  ],
  [KEPT, 'keptInBin', 'modules/dataops/empty/emptyUndo.ts', []],
  [
    'Its contact or its account is not back yet: the next removal of the run makes it again.',
    'relationEndNotBack',
    AGAIN_FILE,
    [],
  ],
  [
    'Its contact or its account is no longer in the org: it cannot be made again.',
    'relationEndGone',
    AGAIN_FILE,
    [],
  ],
  [
    'The backup that kept what it held has been deleted since the run: it cannot be made again.',
    'relationBackupGone',
    AGAIN_FILE,
    [],
  ],
  [
    'It could not be made again here: the next removal of the run can.',
    'relationNotHere',
    AGAIN_FILE,
    [],
  ],
  [
    'What the run kept of it could not be read: reset',
    'relationKeptUnread',
    AGAIN_FILE,
    ['What the run kept of it could not be read: '],
  ],
  [
    `Contact.Tax__c${ENCRYPTED}${encryptedViewWords(undefined, RUN_USER)}, and ${MASKED}`,
    'encrypted',
    RESTORE,
    [ENCRYPTED, 'read their values from before masked', '; left as the run wrote them'],
  ],
  [
    `Contact.Tax__c${ENCRYPTED}${encryptedViewWords('reset', RUN_USER)}, ${MASKS}`,
    'encryptedUnread',
    RESTORE,
    [ENCRYPTED, 'their values from before may have been masks'],
  ],
  [
    'The values from before the run could not be read: reset',
    'valuesUnread',
    RESTORE,
    ['The values from before the run could not be read: '],
  ],
  [
    '3 Contact record(s) hold no value of a field that may be written back now: left as they are',
    'noWritableValue',
    RESTORE,
    [' record(s) hold no value of a field that may be written back now: left as they are'],
  ],
  [
    'What these 3 Contact record(s) hold now could not be kept before they were written ' +
      '(reset), so none of them was written: nothing is written over that cannot be put back.',
    'notKeptFirst',
    RESTORE,
    [
      'What these ',
      ' record(s) hold now could not be kept before they were written (',
      '), so none of them was written: nothing is written over that cannot be put back.',
    ],
  ],
  [
    'Whether someone changed these 3 Contact record(s) since they were read could not be read ' +
      '(reset), so none of them was written: what they hold now may be someone else’s.',
    'changesUnread',
    RESTORE,
    [
      'Whether someone changed these ',
      ' record(s) since they were read could not be read (',
      '), so none of them was written: what they hold now may be someone else’s.',
    ],
  ],
  [
    'Whether 3 Contact record(s) refused as deleted are still in the org could not be read ' +
      '(reset): left to be given back again',
    'stillThereUnread',
    RESTORE,
    [
      ' record(s) refused as deleted are still in the org could not be read (',
      '): left to be given back again',
    ],
  ],
];

/** What is said of the records of a call the org may still be running, by what its job answers. */
async function whyOf(
  doing: 'delete' | 'update' | 'undelete' | 'insert',
  job?: { state: string } | 'unread' | 'gone',
): Promise<string> {
  const now = Date.parse('2026-12-01T08:00:00Z');
  const at = new Date(now - 60_000).toISOString();
  const call = {
    objectApiName: 'Contact',
    ids: ['003000000000001AAA'],
    at,
    ...(job === undefined ? {} : { job: '750000000000001AAA' }),
  };
  const check = async () => {
    if (job === 'gone') throw Object.assign(new Error('no such job'), { errorCode: 'NOT_FOUND' });
    if (typeof job !== 'object') throw new Error('ECONNRESET');
    return { state: job.state, createdDate: at };
  };
  const read = await readUnansweredCalls(
    [call],
    doing,
    {
      ingestJobs: {
        bulk2: {
          job: () => ({
            check,
            getSuccessfulResults: async () => [],
            abort: async () => undefined,
          }),
        },
      },
    } as unknown as Parameters<typeof readUnansweredCalls>[2],
    { now: () => now, leaveOpen: true },
  );
  return read.running[0]?.why ?? '';
}

type Doing = Parameters<typeof whyOf>[0];
type Job = Parameters<typeof whyOf>[1];
/** Why records wait for a call, by the key of its words. */
const CALLS: ReadonlyArray<readonly [key: string, doing: Doing, job: Job]> = [
  ['call.noAnswer', 'delete', undefined],
  ['call.noAnswer', 'update', undefined],
  ['call.noAnswer', 'undelete', undefined],
  ['call.noAnswer', 'insert', undefined],
  ['call.jobOpen', 'delete', { state: 'Open' }],
  ['call.jobOpen', 'update', { state: 'Open' }],
  ['call.jobWorking', 'delete', { state: 'InProgress' }],
  ['call.jobWorking', 'update', { state: 'InProgress' }],
  ['call.jobPriced', 'delete', 'gone'],
  ['call.jobPriced', 'update', 'gone'],
  ['call.jobUnreadUntil', 'delete', 'unread'],
  ['call.jobUnreadUntil', 'update', 'unread'],
];
/** Of a call sent at a time no clock reads, what is said has no end to give. */
const UNDATED_CALL =
  'Bulk API job 750000000000001AAA, which writes them, could not be read back (reset), and may ' +
  'still be running: ask again once the org answers for it';

const whole = (key: string): string => `removalReasons.${key}`;

describe('the reasons a delete gives, as a page is told them', () => {
  it.each(WRITTEN)('recognizes "%s"', (said, key, params) => {
    const words = removalReasonWords(said);
    expect(words?.key).toBe(whole(key));
    expect(words?.params).toMatchObject(params);
  });

  it.each(IN_PLACE)('recognizes "%s"', (said, key, file, pieces) => {
    expect(removalReasonWords(said)?.key).toBe(whole(key));
    const source = sentencesOf(file);
    for (const piece of pieces.length > 0 ? pieces : [said]) {
      expect(said).toContain(piece);
      expect(source).toContain(piece);
    }
  });

  it.each(CALLS)('recognizes why records wait for a call: %s, of %s', async (key, doing, job) => {
    const said = await whyOf(doing, job);
    const words = removalReasonWords(said);
    expect(words?.key, said).toBe(whole(key));
    if (job !== undefined) expect(words?.params.job).toBe('750000000000001AAA');
  });

  it('recognizes a job unread, of a call with no date to wait for', () => {
    expect(removalReasonWords(UNDATED_CALL)).toEqual({
      key: whole('call.jobUnread'),
      params: { job: '750000000000001AAA', why: 'reset' },
    });
    expect(sentencesOf('modules/sync/unansweredCalls.ts')).toContain(
      'running: ask again once the org answers for it',
    );
  });

  it('plays every one a page has words for', () => {
    const played = [
      ...[...WRITTEN, ...IN_PLACE].map(([, key]) => key),
      ...CALLS.map(([key]) => key),
      'call.jobUnread',
    ].map(whole);
    // What a rewind alone says is played beside it: `rewindReasonWords.test.ts`.
    const ofAny = removalReasonKeys().filter((key) => !key.startsWith(whole('rewind.')));
    expect([...new Set(played)].sort()).toEqual(ofAny);
  });
});
