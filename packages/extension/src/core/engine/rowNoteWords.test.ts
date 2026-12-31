import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { rowNoteKeys, rowNoteWords } from '@sandforge/shared';

import { RELAYED_DUPLICATE_NOTE } from '../common/existingRecordMatch.js';
import {
  GOVERNOR_LIMIT_ALONE,
  GOVERNOR_LIMIT_KEPT_WHOLE,
  governorLimitNotSplit,
} from '../common/governorLimit.js';
import { notSentAloneNote, sentAloneInVainNote } from '../common/rowsSentAlone.js';
import { CHANGED_EACH_TIME } from '../common/updateUnlessChanged.js';
import { LEFT_AS_CHANGED } from '../removal/unlessChanged.js';
import { emailNobodyDeletes } from '../removal/undeletableEmails.js';
import { sentAgainNotes } from '../../modules/forge/stages/BatchWriter.js';
import {
  readByItsWordsNote,
  type RefusedRow,
  type RefusingRules,
} from '../../modules/forge/stages/refusingRules.js';
import { notSaidWhy, WHOSE_NOT_KNOWN } from '../common/fillWhereLeft.js';
import { RequiredLists } from '../../modules/forge/stages/requiredLists.js';
import { notLinkedNote } from '../../modules/forge/uniquePersonalFields.js';
import {
  errorsOfTheRefused,
  recordsSentAgain,
} from '../../modules/frozendataset/recordsSentAgain.js';
import {
  MAY_HOLD_THE_VALUES,
  NOT_BROUGHT_BACK,
  NOT_DELETED,
  NOT_WRITTEN_OVER,
} from '../connection/changedSince.js';
import { MAY_HAVE_BEEN_DONE, MAY_HAVE_BEEN_WRITTEN } from './brokenCall.js';
import { stillLockedNote, withStillLockedNote } from './lockedRows.js';

const SRC = path.join(__dirname, '..', '..');
const WRITER = 'modules/forge/stages/BatchWriter.ts';
/** What is said of a record left as someone made it while its call waited to go again. */
const CHANGED = 'core/connection/changedSince.ts';
/** What is said of a record left as someone made it since its delete read it. */
const UNLESS_CHANGED = 'core/removal/unlessChanged.ts';
const LOCKED = 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record';
const WHY = 'FIELD_CUSTOM_VALIDATION_EXCEPTION: A number starts with +33. [Phone]';

/** Where a note is written, the part of it the source holds, the note, and what the panel calls it. */
type Line = readonly [file: string, written: string, text: string, key: string];

const LINES: readonly Line[] = [
  [
    WRITER,
    'times, the target still could not lock a record ` +',
    'Sent again 3 times, the target still could not lock a record the write needed.',
    'stillLocked',
  ],
  [
    WRITER,
    'too after the ${nth} refusal: ` +',
    `Sent again without Phone too after the third refusal: ${WHY}`,
    'without',
  ],
  [
    WRITER,
    'in another form that reaches no one${also} ` +',
    `Sent again with Phone in another form that reaches no one after the first refusal: ${WHY}`,
    'reformed',
  ],
  [
    WRITER,
    '` and without ${fieldList(leftOut)}`',
    'Sent again with Phone in another form that reaches no one and without Fax after the ' +
      `second refusal: ${WHY}`,
    'reformedWithout',
  ],
  [
    WRITER,
    "'the target refused the same value under the same record type',",
    'Sent without Tier__c: the target refused the same value under the same record type ' +
      `earlier in the run, ${WHY}`,
    'withoutValue',
  ],
  [
    WRITER,
    "'the target refused the same owner, inactive there,',",
    `Sent without OwnerId: the target refused the same owner, inactive there, earlier in the run, ${WHY}`,
    'withoutOwner',
  ],
  [
    WRITER,
    '`Not sent again: a row goes again without the fields the target refused ${spent.times} ` +',
    'Not sent again: a row goes again without the fields the target refused 7 times at most.',
    'notAgain',
  ],
  [
    WRITER,
    "'validation rules of the target refused, or its lookup filters.'",
    'Not sent again: a row goes again 3 times at most without the fields the validation rules ' +
      'of the target refused, or its lookup filters.',
    'notAgainForRules',
  ],
  [
    WRITER,
    "'a field: there was none to send it again without.'",
    'A validation rule of the target, or a trigger with its code, refused the row without ' +
      'naming a field: there was none to send it again without.',
    'noField',
  ],
  [
    WRITER,
    "'not among the records the run created, which its removal deletes.'",
    'The call was sent and its answer never came back: the target may hold any of these ' +
      'records, and which of them is unknown. Counted as failed and never sent again, they are ' +
      'not among the records the run created, which its removal deletes.',
    'unanswered',
  ],
  [
    WRITER,
    "`Bulk API job ${jobId ?? ''} gave them no result of their own, and wrote records no ` +",
    'Bulk API job 750xx gave them no result of their own, and wrote records no row was matched ' +
      'to: the target may hold any of these records, and which of them is unknown.',
    'jobUnmatched',
  ],
  [
    WRITER,
    '"the records the job wrote that no row was matched to are, and the run\'s removal " +',
    'Counted as failed and never sent again, they are not among the records the run created; ' +
      "the records the job wrote that no row was matched to are, and the run's removal " +
      'deletes them.',
    'unansweredJob',
  ],
  [
    CHANGED,
    'left as it is. Set there what the run was to give it',
    NOT_WRITTEN_OVER,
    'changedMeanwhile',
  ],
  [CHANGED, 'not deleted. Look at what changed', NOT_DELETED, 'notDeletedMeanwhile'],
  [CHANGED, "'recycle bin. Bring it back from there", NOT_BROUGHT_BACK, 'leftInBinMeanwhile'],
  [CHANGED, "'Look at the record, and set there what", MAY_HOLD_THE_VALUES, 'mayHoldTheValues'],
  [
    CHANGED,
    "'Not sent: another row of its call was not.'",
    'Not sent: another row of its call was not.',
    'notSentWithAnother',
  ],
  [
    'modules/forge/stages/LookupsLeftOwed.ts',
    "'Set to another record since the run left it empty: left as it is.'",
    'Set to another record since the run left it empty: left as it is.',
    'setByOthers',
  ],
  [
    'core/common/fillWhereLeft.ts',
    "'since: left as it is. Set it in the target, or empty it there and resume the run or run it again.'",
    WHOSE_NOT_KNOWN,
    'whoseNotKnown',
  ],
  [
    'core/common/fillWhereLeft.ts',
    "'Set to another value since the run wrote the record: left as it is.'",
    'Set to another value since the run wrote the record: left as it is.',
    'valueSetByOthers',
  ],
  [
    'modules/dataops/maskedTexts.ts',
    "'It was changed after it was read, and the run stopped before it was masked again.'",
    'It was changed after it was read, and the run stopped before it was masked again.',
    'changedUnmasked',
  ],
  [
    'modules/dataops/erasureRefused.ts',
    "'value there. The rest of the record is erased. Let the org take an empty value, or ' +",
    '003xx still holds its LastName, Passport__c: the org took no other value there. The rest of ' +
      'the record is erased. Let the org take an empty value, or another one, in that field, ' +
      'then erase it again, or delete the record.',
    'stillHoldsAfterErasure',
  ],
  [
    UNLESS_CHANGED,
    "'it was read, or one its delete dates anew. Run the same again. The org said: ';",
    'Not deleted: just before its delete, the org did not say whether someone had changed it ' +
      'since it was read, or one its delete dates anew. Run the same again. The org said: reset',
    'changeNotSaid',
  ],
  [
    UNLESS_CHANGED,
    "'not say who it deletes as, to tell a change of someone from its own. Run the same again. The ' +",
    'Not deleted: just before its delete, the org dated this record later than it was read, and ' +
      'did not say who it deletes as, to tell a change of someone from its own. Run the same ' +
      'again. The org said: reset',
    'datedLater',
  ],
];

/** The notes a function or a constant writes whole: what the panel calls each, and what it holds. */
const SAID: ReadonlyArray<readonly [string, string, Record<string, string | number>]> = [
  ['relayed', RELAYED_DUPLICATE_NOTE, {}],
  ['emailNobodyDeletes', emailNobodyDeletes('02s1'), { email: '02s1' }],
  ['notLinked', notLinkedNote('Phone'), { field: 'Phone' }],
  ['notLinkedContact', notLinkedNote('Phone', 'contact-point'), { field: 'Phone' }],
  ['notAloneRows', notSentAloneNote('rows'), { max: 200 }],
  ['notAloneSpent', notSentAloneNote({ allowed: 40 }), { max: 40 }],
  ['notAloneNone', notSentAloneNote({ allowed: 0 }), {}],
  ['notAloneFailed', notSentAloneNote({ failed: 'A: b (c)' }), { why: 'A: b (c)' }],
  ['aloneInVain', sentAloneInVainNote('A: b (c)'), { why: 'A: b (c)' }],
  ['limitAlone', GOVERNOR_LIMIT_ALONE, {}],
  ['limitKeptWhole', GOVERNOR_LIMIT_KEPT_WHOLE, {}],
  ['limitSpent', governorLimitNotSplit(40), { max: 40 }],
  ['limitNone', governorLimitNotSplit(0), {}],
  ['unansweredOne', MAY_HAVE_BEEN_WRITTEN, {}],
  ['unansweredChange', MAY_HAVE_BEEN_DONE, {}],
  ['notSaidEmpty', notSaidWhy('A: b (c)'), { why: 'A: b (c)' }],
  ['changedEachTime', CHANGED_EACH_TIME, {}],
  ['changedBeforeItsDelete', LEFT_AS_CHANGED, {}],
];

const PICKLIST = 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST';
const REFUSED = { refusedBy: 'validation-rule', reason: WHY };

/** What a frozen load sent a record again with: the note's key, the fields, what the panel is told. */
const FROZEN: ReadonlyArray<readonly [string, object[], Record<string, string>]> = [
  ['without', [{ field: 'Fax' }, { field: 'Phone' }], { fields: 'Fax, Phone' }],
  [
    'with',
    [{ field: 'Tier__c', replacedWith: 'A and with B' }],
    { values: 'Tier__c = "A and with B"' },
  ],
  [
    'withoutAndWith',
    [{ field: 'Fax' }, { field: 'Tier__c', replacedWith: 'A' }],
    { fields: 'Fax', values: 'Tier__c = "A"' },
  ],
  ['reformed', [{ field: 'Email', otherForm: true }], { fields: 'Email' }],
  [
    'reformedWithout',
    [{ field: 'Email', otherForm: true }, { field: 'Fax' }],
    { fields: 'Email', others: 'Fax' },
  ],
  [
    'reformedWith',
    [
      { field: 'Email', otherForm: true },
      { field: 'Tier__c', replacedWith: 'A' },
    ],
    { fields: 'Email', values: 'Tier__c = "A"' },
  ],
  [
    'reformedWithoutAndWith',
    [
      { field: 'Email', otherForm: true },
      { field: 'Fax' },
      { field: 'Tier__c', replacedWith: 'A' },
    ],
    { fields: 'Email', others: 'Fax', values: 'Tier__c = "A"' },
  ],
];

/** A refusal by a validation rule: at the top of the page, or on fields. */
const refusal = (
  ...fields: string[]
): { statusCode: string; message: string; fields: string[] } => ({
  statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
  message: 'refused by a rule',
  fields,
});

/** A contact left refused, its address and its number unreachable. */
function rowOf(over: Partial<RefusedRow> = {}): RefusedRow {
  return {
    objectApiName: 'Contact',
    details: [refusal()] as never,
    payload: { Email: 'jane@acme.com.invalid', Phone: '+33639981234', Level__c: 'A' },
    fieldOf: (field) =>
      field === 'Email' ? { kind: 'email' } : field === 'Phone' ? { kind: 'phone' } : undefined,
    ...over,
  };
}

/** What the target answers of its rules, and of the record that holds what a row was sent. */
interface OfTheTarget {
  rule?: object;
  held?: unknown;
}
const RULES = ({ rule, held }: OfTheTarget): RefusingRules =>
  ({
    load: async () => false,
    of: () => rule,
    heldFor: () => held,
  }) as unknown as RefusingRules;

/** Every form of a contact's address and number tried, which leaves none. */
const ALL_TRIED = new Map(
  ['Email', 'Phone'].map((field) => [field, { first: '', tried: 99 }]),
) as never;

type Sentence = readonly [key: string, params: Record<string, string | number>];

/** A row left refused by a rule on none of its contact points, and the sentences the panel says of it. */
const BY_RULE: ReadonlyArray<
  readonly [string, OfTheTarget & { row: RefusedRow; tried?: never; why?: string }, Sentence[]]
> = [
  [
    'one that reads no contact point',
    { row: rowOf(), rule: { names: ['ns__No_Fax', 'No_Fax'], reads: [] } },
    [
      ['refusedByRule', { rules: 'ns__No_Fax, No_Fax' }],
      ['ruleReadsNone', {}],
    ],
  ],
  [
    'one that reads two, refused for something else too',
    { row: rowOf(), rule: { names: ['A'], reads: ['Email', 'Phone'] } },
    [
      ['refusedByRule', { rules: 'A' }],
      ['ruleReads', { fields: 'Email, Phone' }],
      ['refusedOtherwise', {}],
    ],
  ],
  [
    'one shown on another field, sent as often as a load sends',
    {
      row: rowOf({ details: [refusal('Level__c')] as never }),
      rule: { names: ['A'], reads: ['Email'] },
      why: 'already sent again 8 times, the most a load does',
    },
    [
      ['refusedByRuleOn', { rules: 'A', shownOn: 'Level__c' }],
      ['ruleReads', { fields: 'Email' }],
      ['sentSoOften', { max: 8 }],
    ],
  ],
  [
    'one shown on another field, sent as often as a load sends for the rules',
    {
      row: rowOf({ details: [refusal('Level__c')] as never }),
      rule: { names: ['A'], reads: ['Email'] },
      why:
        'already sent again 3 times without the fields the validation rules of the target ' +
        'refused, the most a load does',
    },
    [
      ['refusedByRuleOn', { rules: 'A', shownOn: 'Level__c' }],
      ['ruleReads', { fields: 'Email' }],
      ['sentForRules', { max: 3 }],
    ],
  ],
  [
    'one shown on another field, whose formula reads a field not followed',
    {
      row: rowOf({ details: [refusal('Level__c')] as never }),
      rule: {
        names: ['A'],
        partly: { reads: ['Email'], notFollowed: [{ field: 'Address_f__c', formula: true }] },
      },
      why: 'already sent again for a field a refusal named, which a load does once',
    },
    [
      ['refusedByRuleOn', { rules: 'A', shownOn: 'Level__c' }],
      ['ruleReadsFormulas', { fields: 'Address_f__c' }],
      ['wroteUnreachable', { fields: 'Email, Phone' }],
      ['sentOnceWithout', {}],
    ],
  ],
  [
    'one that reads formula fields and fields not described, no form taken',
    {
      row: rowOf(),
      tried: ALL_TRIED,
      rule: {
        names: ['A'],
        partly: {
          reads: ['Email'],
          notFollowed: [
            { field: 'One_f__c', formula: true },
            { field: 'Two_f__c', formula: true },
            { field: 'Hidden__c', formula: false },
          ],
        },
      },
    },
    [
      ['refusedByRule', { rules: 'A' }],
      ['ruleReadsFormulas', { fields: 'One_f__c, Two_f__c' }],
      ['ruleReadsUndescribed', { fields: 'Hidden__c' }],
      ['wroteUnreachable', { fields: 'Email, Phone' }],
      ['noFormTaken', {}],
    ],
  ],
  [
    'one that reads fields not described alone, gone without what it reads',
    {
      row: rowOf({ payload: { Phone: '+33639981234' } }),
      tried: ALL_TRIED,
      rule: {
        names: ['A'],
        partly: { reads: ['Email'], notFollowed: [{ field: 'Hidden__c', formula: false }] },
      },
    },
    [
      ['refusedByRule', { rules: 'A' }],
      ['ruleReadsUndescribed', { fields: 'Hidden__c' }],
      ['wroteUnreachable', { fields: 'Phone, Email' }],
      ['noFormNorWithout', { fields: 'Email' }],
    ],
  ],
  [
    'one gone without the field it reads, in vain',
    {
      row: rowOf({ payload: { Phone: '+33639981234' } }),
      tried: ALL_TRIED,
      rule: { names: ['A'], reads: ['Email'] },
    },
    [
      ['refusedByRule', { rules: 'A' }],
      ['ruleReads', { fields: 'Email' }],
      ['noFormNorWithout', { fields: 'Email' }],
    ],
  ],
  [
    'one that reads a field the target requires',
    {
      row: rowOf({ fieldOf: () => ({ kind: 'email', required: true }) }),
      tried: ALL_TRIED,
      rule: { names: ['A'], reads: ['Email'] },
    },
    [
      ['refusedByRule', { rules: 'A' }],
      ['ruleReads', { fields: 'Email' }],
      ['noFormRequired', { fields: 'Email' }],
    ],
  ],
  [
    'one whose formula the target kept to itself',
    { row: rowOf(), tried: ALL_TRIED, rule: { names: ['A'], mayLookUp: true } },
    [
      ['refusedByRule', { rules: 'A' }],
      ['ruleFormulaUnread', {}],
      ['wroteUnreachable', { fields: 'Email, Phone' }],
      ['noFormOnAGuess', {}],
    ],
  ],
  [
    'words of no rule read',
    { row: rowOf(), tried: ALL_TRIED },
    [
      ['refusedByNoRule', {}],
      ['wroteUnreachable', { fields: 'Email, Phone' }],
      ['noFormOnAGuess', {}],
    ],
  ],
  [
    'a duplicate the refusal quotes',
    {
      row: rowOf({
        details: [
          {
            ...refusal(),
            message:
              'DUPLICATE_VALUE, duplicate value found: Key__c duplicates value on record with id: 003',
          },
        ] as never,
      }),
    },
    [['quotesADuplicate', {}]],
  ],
  [
    'a duplicate the target could not be asked for',
    { row: rowOf(), held: 'unread' },
    [['duplicateUnread', { object: 'Contact' }]],
  ],
  [
    'a duplicate the target holds',
    { row: rowOf(), held: { id: '003000000000001AAA', field: 'Email' } },
    [['duplicateHeld', { object: 'Contact', field: 'Email', id: '003000000000001AAA' }]],
  ],
];

describe('what a run writes under a row the target refused, as the panel is told it', () => {
  it.each(LINES)('%s writes %s', (file, written, text, key) => {
    expect(readFileSync(path.join(SRC, file), 'utf8')).toContain(written);
    expect(rowNoteWords(text)?.key).toBe(`common.rowNote.${key}`);
  });

  it('recognizes the notes other writers borrow, on their own or after the refusal', () => {
    const left = { field: 'Phone', reason: 'refused', refusedBy: 'value' };
    expect(rowNoteWords(sentAgainNotes([{ leftOut: [left as never], errors: [WHY] }])[0])).toEqual({
      key: 'common.rowNote.without',
      params: { fields: 'Phone', why: WHY },
    });
    const given = { ...left, field: 'Kind__c', replacedWith: 'Low' } as never;
    expect(rowNoteWords(sentAgainNotes([{ leftOut: [given], errors: [WHY] }])[0])).toEqual({
      key: 'common.rowNote.with',
      params: { values: 'Kind__c = "Low"', why: WHY },
    });
    expect(rowNoteWords(withStillLockedNote(LOCKED, 3))).toEqual({
      key: 'common.rowNote.stillLocked',
      params: { count: 3 },
      after: { text: LOCKED, joint: ' — ' },
    });
    expect(rowNoteWords(stillLockedNote(1))?.params).toEqual({ count: 1 });
  });

  it.each(SAID)('recognizes %s, on its own or after a refusal', (key, note, params) => {
    const words = { key: `common.rowNote.${key}`, params };
    expect(rowNoteWords(note)).toEqual(words);
    expect(rowNoteWords(`${WHY} ${note}`)).toEqual({ ...words, after: { text: WHY, joint: ' ' } });
  });

  it.each(FROZEN)('recognizes how a frozen load sent a record again: %s', (key, fields, params) => {
    const sent = { fields: fields.map((field) => ({ ...REFUSED, ...field })), firstErrors: [WHY] };
    const [refusal, note] = errorsOfTheRefused({
      outcome: { success: false, errors: [LOCKED] },
      sent,
    } as never);
    expect(refusal).toBe(LOCKED);
    expect(rowNoteWords(note)).toEqual({
      key: `common.rowNote.${key}`,
      params: { ...params, why: WHY },
    });
  });

  it('recognizes why a frozen load sent a record no more', async () => {
    const outcome = { success: false, errors: [WHY] };
    const record = { referenceId: 'r', payload: { Name: 'A' }, outcome };
    /** What it says once it went again `times` times for what `refusedBy` says, and is refused so again. */
    const stopped = async (
      statusCode: string,
      refusedBy: 'restricted-picklist' | 'validation-rule',
      times: number,
    ): Promise<string> => {
      const again = {
        ...record,
        outcome: {
          ...outcome,
          errorDetails: [{ statusCode, message: 'bad value', fields: ['Tier__c'] }],
        },
        payload: { Tier__c: 'Gold' },
        sent: {
          fields: [],
          firstErrors: [WHY],
          tried: new Map(),
          othersLeft: Array.from({ length: times }, () => [{ refusedBy }]),
        },
      };
      const { failed } = await recordsSentAgain([again as never], {
        objectApiName: 'Contact',
        rules: RULES({}),
        fields: async () => [],
        picklistRuleFor: () => ({ action: 'keep' }) as never,
        lists: new RequiredLists(),
        firstSent: () => undefined,
      });
      return failed[0]?.errors[0] ?? '';
    };
    const after = { text: WHY, joint: ' — ' };
    expect(rowNoteWords(await stopped(PICKLIST, 'restricted-picklist', 20))).toEqual({
      key: 'common.rowNote.sentSoOften',
      params: { max: 20 },
      after,
    });
    expect(
      rowNoteWords(await stopped('FIELD_CUSTOM_VALIDATION_EXCEPTION', 'validation-rule', 3)),
    ).toEqual({ key: 'common.rowNote.sentForRules', params: { max: 3 }, after });
  });

  it.each(BY_RULE)('recognizes what a rule read by its words left: %s', (_, said, keys) => {
    const note = readByItsWordsNote(said.row, { ...said, rules: RULES(said) });
    const words = rowNoteWords(`${WHY} — ${note}`);
    expect(words?.after, note).toEqual({ text: WHY, joint: ' — ' });
    const parts = [words!, ...(words?.then ?? [])].map(({ key, params }) => [
      key.replace('common.rowNote.', ''),
      params,
    ]);
    expect(parts).toEqual(keys);
  });

  it('recognizes each of two notes of rules a row left', () => {
    const details = [refusal(), { ...refusal(), message: 'another' }];
    const rules = {
      of: (_: string, message: string) => ({
        names: [message === 'another' ? 'B' : 'A'],
        reads: [],
      }),
      heldFor: () => undefined,
    } as unknown as RefusingRules;
    const words = rowNoteWords(readByItsWordsNote(rowOf({ details }), { rules }) ?? '');
    expect(words?.params).toEqual({ rules: 'B' });
    expect(rowNoteWords(words?.after?.text ?? '')?.params).toEqual({ rules: 'A' });
  });

  it('knows no note nothing writes', () => {
    const written = [
      ...LINES.map(([, , , key]) => key),
      ...SAID.map(([key]) => key),
      ...FROZEN.map(([key]) => key),
      ...BY_RULE.flatMap(([, , parts]) => parts.map(([key]) => key)),
      'sentSoOften',
      'sentForRules',
      // Of the runs recorded when a load sent a record again once.
      'sentOnceWithout',
    ].map((key) => `common.rowNote.${key}`);
    expect(rowNoteKeys()).toEqual([...new Set(written)].sort());
  });
});
