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
import { sentAgainNote } from '../../modules/forge/stages/BatchWriter.js';
import { notLinkedNote } from '../../modules/forge/uniquePersonalFields.js';
import { MAY_HAVE_BEEN_WRITTEN } from './brokenCall.js';
import { stillLockedNote, withStillLockedNote } from './lockedRows.js';

const SRC = path.join(__dirname, '..', '..');
const WRITER = 'modules/forge/stages/BatchWriter.ts';
const LOADER = 'modules/frozendataset/FrozenDatasetLoader.ts';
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
    '`Not sent again: a row goes again without the fields the target refused ` +',
    'Not sent again: a row goes again without the fields the target refused 7 times at most.',
    'notAgain',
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
    "'not among the records the run created, which removing its records takes back.'",
    'The call was sent and its answer never came back: the target may hold any of these ' +
      'records, and which of them is unknown. Counted as failed and never sent again, they are ' +
      'not among the records the run created, which removing its records takes back.',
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
    '"the records the job wrote that no row was matched to are, and removing the run\'s records " +',
    'Counted as failed and never sent again, they are not among the records the run created; ' +
      "the records the job wrote that no row was matched to are, and removing the run's records " +
      'takes them back.',
    'unansweredJob',
  ],
  [
    LOADER,
    '`Sent again ${howSentAgain(row.fields)} after the first refusal: ${',
    `Sent again with Tier__c set to "Silver" after the first refusal: ${WHY}`,
    'with',
  ],
  [
    LOADER,
    '`${f.field} set to "${f.replacedWith}"`',
    `Sent again without Kind__c and with Tier__c set to "Silver" after the first refusal: ${WHY}`,
    'withoutAndWith',
  ],
];

/** The notes a function or a constant writes whole: what the panel calls each, and what it holds. */
const SAID: ReadonlyArray<readonly [string, string, Record<string, string | number>]> = [
  ['relayed', RELAYED_DUPLICATE_NOTE, {}],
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
];

describe('what a run writes under a row the target refused, as the panel is told it', () => {
  it.each(LINES)('%s writes %s', (file, written, text, key) => {
    expect(readFileSync(path.join(SRC, file), 'utf8')).toContain(written);
    expect(rowNoteWords(text)?.key).toBe(`common.rowNote.${key}`);
  });

  it('recognizes the notes other writers borrow, on their own or after the refusal', () => {
    const left = { field: 'Phone', reason: 'refused', refusedBy: 'value' } as never;
    expect(rowNoteWords(sentAgainNote([left], [WHY]))).toEqual({
      key: 'common.rowNote.without',
      params: { fields: 'Phone', why: WHY },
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

  it('knows no note nothing writes', () => {
    const written = [...LINES.map(([, , , key]) => key), ...SAID.map(([key]) => key)].map(
      (key) => `common.rowNote.${key}`,
    );
    expect(rowNoteKeys()).toEqual([...new Set(written)].sort());
  });
});
