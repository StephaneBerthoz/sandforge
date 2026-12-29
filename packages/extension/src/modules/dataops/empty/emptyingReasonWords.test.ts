import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptyingReasonKeys, emptyingReasonWords } from '@sandforge/shared';
import {
  notSplitNote,
  smallerCallsNote,
  type SmallerCalls,
} from '../../../core/common/governorLimit.js';
import {
  FILE_NOT_FOR_GOOD,
  HARD_DELETE_UNAVAILABLE,
  hardDeleteRefusedNote,
  lockResendNote,
} from '../../../core/removal/deleteRecords.js';
import { UNDATED } from './emptyDating.js';

const SRC = path.resolve(__dirname, '..', '..', '..');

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

/** The reasons a function writes, each with its key and what the page is given. */
const WRITTEN: ReadonlyArray<readonly [said: string, key: string, params: object]> = [
  [FILE_NOT_FOR_GOOD, 'fileNotForGood', {}],
  [HARD_DELETE_UNAVAILABLE, 'hardUnavailable', {}],
  [hardDeleteRefusedNote('refused'), 'hardRefused', { why: 'FEATURENOTENABLED: refused' }],
  [UNDATED, 'undated', {}],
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
];

const HANDED = 'Not deleted for good: the job was not handed over — ';
const RELATIONS = 'relation(s) of contacts to other accounts were deleted first: ';
const FIRST = `2 ${RELATIONS}Salesforce refuses an account while one of its contacts is related to another.`;
const LEFT =
  'Relations of its contacts to other accounts were left: which of the accounts refused are kept by other records could not be read: ';
const NOT_READ = 'Relations of its contacts to other accounts could not be read: ';
const NOT_DELETED = 'Relations of its contacts to other accounts could not be deleted: ';
const UNCHECKED = 'refused record(s) could not be read back once the rest had gone, to tell ';
const TOOK = 'whether deleting a parent after them deleted them too';
const ANOTHER =
  'Deleted by another user than the one bringing it back: only Modify All Data ' +
  "brings back another's deletions (";
const KEPT =
  'Salesforce still lists it as deleted but will not bring it back: emptied from the recycle ' +
  'bin, or kept there for good — deleted on its own before a record it hangs from was deleted ' +
  "after it (the org answers 'Entity is not in the recycle bin')";
const UNKEPT =
  'more refused record(s) were counted, not kept for a second try: the reasons given are those ' +
  'of the records kept.';

/** The reasons written where they are given, with the pieces of them the file must hold. */
const IN_PLACE: ReadonlyArray<
  readonly [said: string, key: string, file: string, pieces: readonly string[]]
> = [
  ['The org gave no reason.', 'noReason', 'core/removal/deleteRecords.ts', []],
  ['The org gave no answer for it.', 'noAnswer', 'core/removal/deleteRecords.ts', []],
  [
    'The org gave no answer for its document.',
    'noAnswerDocument',
    'core/removal/deleteRecords.ts',
    [],
  ],
  [`${HANDED}reset`, 'jobNotHandedOver', 'core/removal/deleteRecords.ts', [HANDED]],
  [`3 ${UNKEPT}`, 'unkept', 'core/removal/deletePass.ts', [` ${UNKEPT}`]],
  [FIRST, 'relationsFirst', 'core/removal/deletePass.ts', [FIRST.slice(1)]],
  [
    `${FIRST} Undo does not bring them back.`,
    'relationsFirstLost',
    'core/removal/deletePass.ts',
    [' Undo does not bring them back.'],
  ],
  [`${LEFT}reset`, 'relationsUnread', 'core/removal/relatedAccounts.ts', [LEFT]],
  [`${NOT_READ}reset`, 'relationsNotRead', 'core/removal/contactRelations.ts', [NOT_READ]],
  [`${NOT_DELETED}reset`, 'relationsNotDeleted', 'core/removal/contactRelations.ts', [NOT_DELETED]],
  [
    `Not checked: 4 ${UNCHECKED}${TOOK}.`,
    'notChecked',
    'core/removal/deletePass.ts',
    ['Not checked: ', UNCHECKED, TOOK],
  ],
  [`Not checked: 4 ${UNCHECKED}${TOOK} — reset`, 'notCheckedWhy', 'core/removal/deletePass.ts', []],
  [
    'Status set to Draft for the delete, and not read back to be restored: reset',
    'draftUnread',
    'core/removal/recordsToDraft.ts',
    ['Status set to ', ' for the delete, and not read back to be restored: '],
  ],
  [
    'Not set back to Draft for the delete, and still Activated: the org refused it — LOCKED: no',
    'draftRefused',
    'core/removal/recordsToDraft.ts',
    ['Not set back to ', ' for the delete, and still ', ': the org refused it — '],
  ],
  [
    'Status set to Draft for the delete, then back to In Review.',
    'draftGivenBack',
    'core/removal/recordsToDraft.ts',
    [' for the delete, then back to '],
  ],
  [
    'Status set to Draft for the delete, and left there: the org refused In Review back — no',
    'draftLeft',
    'core/removal/recordsToDraft.ts',
    [' for the delete, and left there: the org refused ', ' back — '],
  ],
  [
    'The recycle bin could not be read: reset',
    'binUnread',
    'modules/dataops/empty/emptyUndo.ts',
    ['The recycle bin could not be read: '],
  ],
  [
    'No longer in the recycle bin, nor in the org: emptied from the bin, or pushed out of it.',
    'goneFromBin',
    'modules/dataops/empty/emptyUndo.ts',
    [],
  ],
  [KEPT, 'keptInBin', 'modules/dataops/empty/emptyUndo.ts', []],
  [
    'whether the user has Bulk API Hard Delete could not be read: reset',
    'options.hardUnread',
    'modules/dataops/empty/emptyGuard.ts',
    ['whether the user has Bulk API Hard Delete could not be read: '],
  ],
  [
    'the limits the org answered list no DailyApiRequests',
    'limitMissing',
    'modules/dataops/empty/emptyAct.ts',
    [],
  ],
  [
    'the limits the org answered list no DailyBulkApiBatches',
    'limitMissing',
    'modules/dataops/empty/emptyCost.ts',
    [],
  ],
  [
    'Vote (its records keep neither who changed them last nor when)',
    'noLastChange',
    'modules/dataops/empty/emptyGuard.ts',
    [' (its records keep neither who changed them last nor when)'],
  ],
  [
    `${ANOTHER}INSUFFICIENT_ACCESS: no)`,
    'anotherUser',
    'modules/dataops/empty/emptyUndo.ts',
    [ANOTHER],
  ],
];

/** A source file, its sentences whole: the pieces a line cut them in joined. */
const written = (file: string): string =>
  readFileSync(path.join(SRC, file), 'utf8')
    .replace(/\\(['"`])/g, '$1')
    .replace(/['"`]\s*\+\s*(?:\([^()]*\?\s*)?['"`]/g, '');

/** The key of a reason: `said.` alone is left out above. */
const whole = (key: string): string => `dataopsEmpty.${key.includes('.') ? key : `said.${key}`}`;

describe('the reasons an emptying gives, as the page is told them', () => {
  it.each(WRITTEN)('recognizes "%s"', (said, key, params) => {
    const words = emptyingReasonWords(said);
    expect(words?.key).toBe(whole(key));
    expect(words?.params).toMatchObject(params);
  });

  it.each(IN_PLACE)('recognizes "%s"', (said, key, file, pieces) => {
    expect(emptyingReasonWords(said)?.key).toBe(whole(key));
    const source = written(file);
    for (const piece of pieces.length > 0 ? pieces : key === 'notCheckedWhy' ? [] : [said]) {
      expect(said).toContain(piece);
      expect(source).toContain(piece);
    }
  });

  it('plays every one the page has words for', () => {
    expect([...new Set([...WRITTEN, ...IN_PLACE].map(([, key]) => whole(key)))].sort()).toEqual(
      emptyingReasonKeys(),
    );
  });
});
