import { describe, it, expect } from 'vitest';
import { rowNoteKeys, rowNoteWords } from './row-notes.js';

const LOCKED = 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record';

describe('rowNoteWords', () => {
  it('tells a row sent again for a lock, on its own line or after what the target said', () => {
    expect(
      rowNoteWords(
        'Sent again 3 times, the target still could not lock a record the write needed.',
      ),
    ).toEqual({ key: 'common.rowNote.stillLocked', params: { count: 3 } });
    expect(
      rowNoteWords(
        `${LOCKED} — sent again 3 times, waiting longer each time: the target still could not ` +
          'lock a record the write needed',
      ),
    ).toEqual({
      key: 'common.rowNote.stillLocked',
      params: { count: 3 },
      after: { text: LOCKED, joint: ' — ' },
    });
    expect(
      rowNoteWords(
        `${LOCKED} — sent again once, waiting longer each time: the target still could not ` +
          'lock a record the write needed',
      )?.params,
    ).toEqual({ count: 1 });
  });

  it('tells what a row went again without, or with, and what the target had said', () => {
    expect(
      rowNoteWords('Sent again without Phone, Fax after the first refusal: A: b [Phone]'),
    ).toEqual({
      key: 'common.rowNote.without',
      params: { fields: 'Phone, Fax', why: 'A: b [Phone]' },
    });
    expect(rowNoteWords('Sent again without Phone too after the 8th refusal: A: b')).toEqual({
      key: 'common.rowNote.without',
      params: { fields: 'Phone', why: 'A: b' },
    });
    expect(
      rowNoteWords(
        'Sent again with Phone in another form that reaches no one and without Fax after the ' +
          'second refusal: A: b',
      ),
    ).toEqual({
      key: 'common.rowNote.reformedWithout',
      params: { fields: 'Phone', others: 'Fax', why: 'A: b' },
    });
    expect(
      rowNoteWords(
        'Sent again without Tier__c and with Kind__c set to "Silver and with gold" after the ' +
          'first refusal: A: b',
      ),
    ).toEqual({
      key: 'common.rowNote.withoutAndWith',
      params: { fields: 'Tier__c', values: 'Kind__c = "Silver and with gold"', why: 'A: b' },
    });
  });

  it('tells a row the lists refuse too often from one the rules do', () => {
    expect(
      rowNoteWords(
        'Not sent again: a row goes again without the fields the target refused 20 times at most.',
      ),
    ).toEqual({ key: 'common.rowNote.notAgain', params: { max: 20 } });
    expect(
      rowNoteWords(
        'Not sent again: a row goes again 3 times at most without the fields the validation ' +
          'rules of the target refused, or its lookup filters.',
      ),
    ).toEqual({ key: 'common.rowNote.notAgainForRules', params: { max: 3 } });
    expect(
      rowNoteWords(
        'A: b — Already sent again 3 times without the fields the validation rules of the ' +
          'target refused, the most a load does, it was not sent again.',
      ),
    ).toEqual({
      key: 'common.rowNote.sentForRules',
      params: { max: 3 },
      after: { text: 'A: b', joint: ' — ' },
    });
  });

  it('tells why a row did not go again, at the end of the line another text begins', () => {
    const noField =
      'A validation rule of the target, or a trigger with its code, refused the row without ' +
      'naming a field: there was none to send it again without.';
    expect(rowNoteWords(noField)).toEqual({ key: 'common.rowNote.noField', params: {} });
    expect(rowNoteWords(`A: b. ${noField}`)).toEqual({
      key: 'common.rowNote.noField',
      params: {},
      after: { text: 'A: b.', joint: ' ' },
    });
    expect(
      rowNoteWords(
        'Not sent in smaller calls: the run had spent the 40 smaller calls it allows itself.',
      ),
    ).toEqual({ key: 'common.rowNote.limitSpent', params: { max: 40 } });
    expect(
      rowNoteWords(
        'Not linked to the record the target names: Phone is a field the run anonymizes or ' +
          'cuts, and a row is linked only by a field written as read, whatever value the run ' +
          'wrote in it.',
      ),
    ).toEqual({ key: 'common.rowNote.notLinked', params: { field: 'Phone' } });
  });

  it('reads the longest line an org answers with in no time', () => {
    const long = 'Not sent again, sent again — '.repeat(20_000);
    const start = performance.now();
    expect(rowNoteWords(long)).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it('leaves what the target said, and a line of no note it knows, as they came', () => {
    expect(rowNoteWords(LOCKED)).toBeUndefined();
    expect(rowNoteWords('Not sent again: the load was cancelled first')).toBeUndefined();
    expect(rowNoteWords('FIELD_CUSTOM_VALIDATION_EXCEPTION: Sent again without a reason')).toBe(
      undefined,
    );
  });

  it('names each of its keys once', () => {
    const keys = rowNoteKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((key) => key.startsWith('common.rowNote.'))).toBe(true);
  });
});
