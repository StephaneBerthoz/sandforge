import { describe, expect, it } from 'vitest';
import { joinedReasons, removalReasonKeys, removalReasonWords } from '@sandforge/shared';
import { sentencesOf } from '../../test/sentencesOf.js';
import { leadingReason } from '../forge/ForgeRunRemoval.js';
import { SHARE_TYPE_WORDS, USER_LINK_WORDS } from './fileLinksWrite.js';
import { madeWithoutWords } from './madeWithoutRefused.js';
import { NOT_REMADE_ALONE_WORDS, NOT_REMADE_WORDS } from './notRemade.js';
import {
  DELETED_BEFORE_MASKING_WORDS,
  notAskedWords,
  OTHERS_DELETION_WORDS,
  OUT_OF_REACH_WORDS,
} from './rewindOrg.js';
import { heldInPlaceReason } from './rewindPlan.js';
import { EMAIL_WITHOUT_ADDRESS_WORDS, RELATION_NOT_REMADE_WORDS } from './rewindPlatformRecords.js';
import {
  HELD_UNREAD_ON_UNDO_WORDS,
  heldByRefusedOnUndoWords,
  heldOnUndoWords,
} from './undoHeld.js';

/** What the org runs as a record is made: `names`, or not read. */
const unasked = (objectApiName: string, names: readonly string[]) =>
  notAskedWords('Maple UAT', [objectApiName], {
    fired: names.map((name) => ({ objectApiName, name })),
  } as unknown as Parameters<typeof notAskedWords>[2]);
const FLOWS = ['A', 'B', 'C', 'D', 'E', 'F'];

/** The reasons a function writes, each with its key and what the page is given. */
const WRITTEN: ReadonlyArray<readonly [said: string, key: string, params: object]> = [
  [
    madeWithoutWords('Contact', {
      leftOut: [{ fields: ['Email', 'Phone'], why: 'INVALID: no' }],
    })[0],
    'madeWithout',
    { fields: 'Contact.Email, Contact.Phone', why: 'INVALID: no' },
  ],
  [
    heldInPlaceReason('Contact', ['Case', 'Order']),
    'waited',
    { object: 'Contact', names: 'Case, Order' },
  ],
  [heldInPlaceReason('Contact', []), 'waitedAny', { object: 'Contact' }],
  [OTHERS_DELETION_WORDS, 'deletedByOther', {}],
  [OUT_OF_REACH_WORDS, 'outOfReach', {}],
  [DELETED_BEFORE_MASKING_WORDS, 'deletedBeforeMasking', {}],
  [NOT_REMADE_WORDS, 'notRemade', {}],
  [NOT_REMADE_ALONE_WORDS, 'notRemadeAlone', {}],
  [unasked('Contact', ['Greet']), 'notAsked', { org: 'Maple UAT', runs: "Contact: 'Greet'" }],
  [
    unasked('Order', FLOWS),
    'notAskedStatus',
    { org: 'Maple UAT', runs: "Order: 'A', Order: 'B', Order: 'C', Order: 'D' and 2 more" },
  ],
  [unasked('Contact', []), 'notAskedUnread', { org: 'Maple UAT' }],
  [unasked('Order', []), 'notAskedStatusUnread', { org: 'Maple UAT' }],
  [RELATION_NOT_REMADE_WORDS, 'relationNotRemade', {}],
  [EMAIL_WITHOUT_ADDRESS_WORDS, 'emailWithoutAddress', {}],
  [heldOnUndoWords(['Case', 'Task']), 'heldOnUndo', { names: 'Case, Task' }],
  [heldByRefusedOnUndoWords(['Order']), 'heldByRefusedOnUndo', { names: 'Order' }],
  [HELD_UNREAD_ON_UNDO_WORDS, 'heldUnreadOnUndo', {}],
  [USER_LINK_WORDS, 'userLink', {}],
  [SHARE_TYPE_WORDS, 'shareType', {}],
];

const ORG = 'modules/checkpoint/rewindOrg.ts';
const REMADE = 'modules/checkpoint/remadeValues.ts';
const PLAN = 'modules/checkpoint/rewindPlan.ts';
const EMAILS = 'modules/checkpoint/emailsMadeAgain.ts';
/** What a plan limited to some objects adds, and what it says of an object it does not know. */
const REWIND_IT = [' Rewind ', ' with it to put it back.'] as const;
const UNKNOWN = 'an object this rewind was not limited to';

/**
 * The reasons written where they are given, with the pieces of them the file
 * must hold: the reason whole where none is named.
 */
const IN_PLACE: ReadonlyArray<
  readonly [said: string, key: string, file: string, pieces: readonly string[]]
> = [
  ['The checkpoint holds no values of it.', 'noValues', ORG, []],
  [
    'What the platform wrote itself could not be read (reset): made as the checkpoint holds it.',
    'platformUnread',
    'modules/checkpoint/rewindPlatformRecords.ts',
    ['What the platform wrote itself could not be read (', '): made as the checkpoint holds it.'],
  ],
  [
    'Made again as a draft, but its status was refused: the org gave no answer for it.',
    'statusRefused',
    REMADE,
    ['Made again as a draft, but its status was refused: ', 'the org gave no answer for it.'],
  ],
  [
    'Made again, but a lookup to a record made after it was refused: LOCKED: no',
    'lookupRefused',
    REMADE,
    ['Made again, but a lookup to a record made after it was refused: '],
  ],
  [
    'Made again as a draft, then given another status, by someone or by the org’s automation, ' +
      'before the rewind gave it its own: left as it is now.',
    'statusTheirs',
    REMADE,
    [],
  ],
  [
    'Made again, then a lookup to a record made after it filled in with another, by someone or ' +
      'by the org’s automation, before the rewind filled it in: left as it is now.',
    'lookupTheirs',
    REMADE,
    [],
  ],
  [
    'Written by the platform with the record it hangs from, then changed by someone before the ' +
      'rewind gave it the checkpoint’s values: left as it is now.',
    'platformTheirs',
    REMADE,
    [],
  ],
  [
    'changed by someone before the rewind gave it the checkpoint’s values, left as it is now',
    'taskTheirs',
    REMADE,
    [],
  ],
  [
    'not written, its values not read: reset',
    'notWrittenUnread',
    REMADE,
    ['not written, its values not read: '],
  ],
  [
    '2 written by Salesforce with an email went without WhoId: the org lets no one update it',
    'emailTaskWithout',
    EMAILS,
    [' written by Salesforce with an email went without ', ': '],
  ],
  [
    'Which tasks Salesforce wrote again as the rewind tied emails to their contacts could not be ' +
      'read (reset): an undo may bring them back beside the others.',
    'emailTasksUnread',
    'modules/checkpoint/emailTasksTwice.ts',
    [
      'Which tasks Salesforce wrote again as the rewind tied emails to their contacts could not ' +
        'be read (',
      '): an undo may bring them back beside the others.',
    ],
  ],
  ['the org lets no one update it', 'fieldFixed', EMAILS, []],
  [
    'user@example.com may not delete DuplicateRecordSet records',
    'setsRefused',
    ORG,
    [' may not delete ', ' records'],
  ],
  ['they still report records alike that this rewind keeps', 'setsReporting', ORG, []],
  [
    'they report nothing any more, and no rewind takes an empty set: delete them in Maple UAT, ' +
      'from the Duplicate Record Sets tab',
    'setsEmpty',
    ORG,
    [
      'they report nothing any more, and no rewind takes an empty set: delete them in ',
      ', from the Duplicate Record Sets tab',
    ],
  ],
  [
    "Left converted: Salesforce can't unconvert a lead, and refuses any update of a converted one.",
    'convertedLead',
    ORG,
    [],
  ],
  [
    "Left activated: Salesforce won't set an activated contract back to Draft, so it is not given back.",
    'activatedContract',
    ORG,
    [],
  ],
  [
    'Left in the recycle bin: deleted with a record created since that Salesforce does not ' +
      'undelete on its own, it comes back with that record only.',
    'deletedWithCreatedParent',
    ORG,
    [],
  ],
  [
    'Left in the recycle bin: deleted with its parent, a record of an object the checkpoint does ' +
      'not hold, it comes back with that record only. A checkpoint that holds that object brings ' +
      'it back.',
    'deletedWithParentOutside',
    ORG,
    [],
  ],
  [
    'Kept: records outside the checkpoint created since hang from it, and their deletion was not ' +
      'accepted.',
    'outsideNotAccepted',
    ORG,
    [],
  ],
  [
    'Kept: a record the rewind left hangs from it: its deletion would delete that record too, or ' +
      'Salesforce refuses it while that record is there.',
    'holdsLeft',
    ORG,
    [],
  ],
  [
    "Kept: Undo couldn't bring it back once deleted on its own, and that was not accepted.",
    'noUndoNotAccepted',
    ORG,
    [],
  ],
  [
    "Kept: Undo couldn't bring it back once deleted before a record it points at, which the " +
      'rewind deletes next, and that was not accepted.',
    'beforeParentNotAccepted',
    ORG,
    [],
  ],
  [
    'Kept: the relation of a contact made since to its own account, which Salesforce deletes ' +
      'only with the contact, and the rewind left the contact.',
    'contactKept',
    ORG,
    [],
  ],
  [
    'Kept in the recycle bin: a row of this custom setting made or changed since holds its owner ' +
      'or its name, and brought back beside it the setting would hold two. It comes back once ' +
      'that row is gone.',
    'keyTaken',
    ORG,
    [],
  ],
  [
    'Kept: records it does not delete hang from it (Case, Order), and its deletion would delete ' +
      'them too.',
    'keptFor',
    ORG,
    ['Kept: records it does not delete hang from it (', ' and its deletion would delete them too.'],
  ],
  [
    'Kept: records it does not delete hang from it (Case, Order), or what hangs from it could ' +
      'not all be read, and its deletion would delete them too.',
    'keptForUnread',
    ORG,
    [' or what hangs from it could not all be read,'],
  ],
  ['It still differs from the checkpoint once the org was read again.', 'stillDiffers', ORG, []],
  [
    'Left: it comes back only with a parent this rewind leaves deleted, or a lookup of it names ' +
      'a record this rewind leaves deleted (Order), which the org refuses to point at. Rewind ' +
      'Order with it to put it back.',
    'unpicked.parent',
    PLAN,
    [
      'Left: it comes back only with a parent this rewind leaves deleted, or a lookup of it ' +
        'names a record this rewind leaves deleted (',
      '), which the org refuses to point at.',
      ...REWIND_IT,
    ],
  ],
  [
    'Given back but for the values records of Order created since hold in place: this rewind ' +
      'leaves them, so the org refuses to change those values. Rewind Order with it to put it back.',
    'unpicked.held',
    PLAN,
    [
      'Given back but for the values records of ',
      ' created since hold in place: this rewind leaves them, so the org refuses to change those ' +
        'values.',
      ...REWIND_IT,
    ],
  ],
  [
    'Kept: records of Order created since hang from it, which its deletion would delete too, and ' +
      'deleting them was not accepted. Rewind Order with it to put it back.',
    'unpicked.outside',
    PLAN,
    [
      ' created since hang from it, which its deletion would delete too, and deleting them was ' +
        'not accepted.',
      ...REWIND_IT,
    ],
  ],
  [
    'Kept: the relation of a contact made since to its own account, which Salesforce deletes ' +
      `only with the contact, and this rewind leaves the contact (${UNKNOWN}).`,
    'unpicked.contact',
    PLAN,
    [
      'Kept: the relation of a contact made since to its own account, which Salesforce deletes ' +
        'only with the contact, and this rewind leaves the contact (',
      UNKNOWN,
    ],
  ],
  [
    `Kept: records of ${UNKNOWN} this rewind leaves as they are hang from it: its deletion ` +
      'would delete them too, or Salesforce refuses it while they are there.',
    'unpicked.left',
    PLAN,
    [
      ' this rewind leaves as they are hang from it: its deletion would delete them too, or ' +
        'Salesforce refuses it while they are there.',
      UNKNOWN,
    ],
  ],
  ['Not reached: stopped.', 'notReached', 'modules/checkpoint/fileLinksWrite.ts', []],
];

const whole = (key: string): string => `removalReasons.rewind.${key}`;

describe('the reasons a rewind gives, as a page is told them', () => {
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

  it('plays every one a page has words for', () => {
    const played = [...WRITTEN, ...IN_PLACE].map(([, key]) => whole(key));
    expect([...new Set(played)].sort()).toEqual(
      removalReasonKeys().filter((key) => key.startsWith(whole(''))),
    );
  });

  it('parts the two a record is said in', () => {
    const again = 'Refused at first, sent again once the rest had gone: 2 refused again.';
    expect(joinedReasons(leadingReason([again, 'DELETE_FAILED: a Case']) ?? '')).toEqual({
      first: again,
      joint: ' ',
      next: 'DELETE_FAILED: a Case',
    });
    const waited = heldInPlaceReason('Contact', ['Case']);
    expect(sentencesOf(ORG)).toContain('return waited ? `${words} — ${waited}` : words;');
    expect(joinedReasons(`LOCKED: no — ${waited}`)?.next).toBe(waited);
  });
});
