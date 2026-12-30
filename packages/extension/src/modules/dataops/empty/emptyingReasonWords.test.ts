import { describe, expect, it } from 'vitest';
import { emptyingReasonKeys, emptyingReasonWords } from '@sandforge/shared';
import {
  FILE_NOT_FOR_GOOD,
  HARD_DELETE_UNAVAILABLE,
  hardDeleteRefusedNote,
} from '../../../core/removal/deleteRecords.js';
import { sentencesOf } from '../../../test/sentencesOf.js';
import { UNDATED } from './emptyDating.js';

/** The reasons a function writes, each with its key and what the page is given. */
const WRITTEN: ReadonlyArray<readonly [said: string, key: string, params: object]> = [
  [FILE_NOT_FOR_GOOD, 'fileNotForGood', {}],
  [HARD_DELETE_UNAVAILABLE, 'hardUnavailable', {}],
  [hardDeleteRefusedNote('refused'), 'hardRefused', { why: 'FEATURENOTENABLED: refused' }],
  [UNDATED, 'undated', {}],
];

const HANDED = 'Not deleted for good: the job was not handed over — ';
const UNREAD =
  'Not deleted for good: whether someone changed it since its delete first went could not be read — ';
const FIRST =
  '2 relation(s) of contacts to other accounts were deleted first: Salesforce refuses an ' +
  'account while one of its contacts is related to another.';
const ANOTHER =
  'Deleted by another user than the one bringing it back: only Modify All Data ' +
  "brings back another's deletions (";

/** The reasons written where they are given, with the pieces of them the file must hold. */
const IN_PLACE: ReadonlyArray<
  readonly [said: string, key: string, file: string, pieces: readonly string[]]
> = [
  [`${UNREAD}reset`, 'changedUnread', 'core/removal/deleteRecords.ts', [UNREAD]],
  [`${HANDED}reset`, 'jobNotHandedOver', 'core/removal/deleteRecords.ts', [HANDED]],
  [
    `${FIRST} Undo does not bring them back.`,
    'relationsFirstLost',
    'core/removal/deletePass.ts',
    [FIRST.slice(1), ' Undo does not bring them back.'],
  ],
  ['kept by what blocks them', 'keptByBlockers', 'modules/dataops/empty/emptyForetold.ts', []],
  [
    'kept by Case.AccountId, Lead__c.Account__c',
    'keptBy',
    'modules/dataops/empty/emptyForetold.ts',
    ['kept by '],
  ],
  [
    'left activated, which refuses its delete',
    'leftActivated',
    'modules/dataops/empty/emptyForetold.ts',
    [],
  ],
  [
    'deleted only with their contact',
    'directRelation',
    'modules/dataops/empty/emptyForetold.ts',
    [],
  ],
  [
    'No longer in the recycle bin, nor in the org: emptied from the bin, or pushed out of it.',
    'goneFromBin',
    'modules/dataops/empty/emptyUndo.ts',
    [],
  ],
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

/** The key of a reason: `said.` alone is left out above. */
const whole = (key: string): string => `dataopsEmpty.${key.includes('.') ? key : `said.${key}`}`;

describe('the reasons an emptying alone gives, as the page is told them', () => {
  it.each(WRITTEN)('recognizes "%s"', (said, key, params) => {
    const words = emptyingReasonWords(said);
    expect(words?.key).toBe(whole(key));
    expect(words?.params).toMatchObject(params);
  });

  it.each(IN_PLACE)('recognizes "%s"', (said, key, file, pieces) => {
    expect(emptyingReasonWords(said)?.key).toBe(whole(key));
    const source = sentencesOf(file);
    for (const piece of pieces.length > 0 ? pieces : [said]) {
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
