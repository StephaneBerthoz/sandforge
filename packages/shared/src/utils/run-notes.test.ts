import { describe, expect, it } from 'vitest';
import { namedAndMore, runNoteKeys, runNoteWords, runNoteWordings } from './run-notes.js';

const FICTION =
  'Not linked to the record the target names: Phone holds a phone number of the range kept for ' +
  "fiction, which two people may share, and that record does not carry this one's name.";
const APART =
  "To have it written as a new record, give it another number in the source, or turn the target's " +
  'duplicate rule off while the run writes.';

describe('runNoteWords', () => {
  it('tells why a refused row is linked to none, and each way to have it written', () => {
    expect(runNoteWords(`${FICTION} ${APART}`)).toEqual({
      before: '',
      words: [
        { key: 'runNotes.row.numberOther', params: { fields: 'Phone' } },
        {
          key: 'runNotes.row.toWriteApart',
          params: {
            ways: [
              { key: 'runNotes.ways.anotherNumber', params: {} },
              { key: 'runNotes.ways.ruleOff', params: {} },
            ],
          },
        },
      ],
      after: '',
    });
  });

  it('keeps apart what the target said before, the code of a line, and the fields named after', () => {
    const refusal = 'DUPLICATE_VALUE: duplicate value found: <unknown> on record.';
    expect(runNoteWords(`${refusal} ${FICTION} [Phone, Fax__c]`)).toMatchObject({
      before: `${refusal} `,
      after: ' [Phone, Fax__c]',
    });
    expect(
      runNoteWords(
        'PARENT_REFUSED: the Account record its AccountId names was refused in this run.',
      ),
    ).toEqual({
      before: 'PARENT_REFUSED: ',
      words: [
        { key: 'runNotes.parent.refused', params: { parent: 'Account', field: 'AccountId' } },
      ],
      after: '',
    });
  });

  it('tells why a row of a seed was not written, however far up the reason is', () => {
    expect(
      runNoteWords(
        'Contact C-3 not written: its Account A-1 was not written, as its Account A-0 was refused ' +
          '(REQUIRED_FIELD_MISSING: Name).',
      )?.words,
    ).toEqual([
      {
        key: 'runNotes.seed.rowNotWritten',
        params: {
          object: 'Contact',
          key: 'C-3',
          why: [
            {
              key: 'runNotes.seed.rowParentHeld',
              params: {
                parent: 'Account',
                key: 'A-1',
                cause: [
                  {
                    key: 'runNotes.seed.rowParentRefused',
                    params: { parent: 'Account', key: 'A-0', why: 'REQUIRED_FIELD_MISSING: Name' },
                  },
                ],
              },
            },
          ],
        },
      },
    ]);
  });

  it('tells each field rows went again without, and the value another got, in the target’s words', () => {
    const words = runNoteWords(
      '3 record(s) written again without the fields the target refused them on, 2 written without ' +
        'Tier__c: a validation rule of the target refused it, Tier, or 2 of them; else none, 1 ' +
        'written with Kind__c set to "New": a restricted picklist of the target refused its ' +
        'value, bad value for Kind.',
    )?.words;
    expect(words).toEqual([
      { key: 'runNotes.left.records', params: { count: 3 } },
      {
        key: 'runNotes.left.without',
        params: {
          number: '2',
          field: 'Tier__c',
          by: [{ key: 'runResults.writtenWithoutFields.byValidationRule', params: {} }],
          why: 'Tier, or 2 of them; else none',
        },
      },
      {
        key: 'runNotes.left.with',
        params: {
          number: '1',
          field: 'Kind__c',
          value: 'New',
          by: [{ key: 'runResults.writtenWithoutFields.byRestrictedPicklist', params: {} }],
          why: 'bad value for Kind.',
        },
      },
    ]);
  });

  it('reads a reason after the record it is the reason of, named with its object or alone', () => {
    // The second pass of a clone says a refusal after the record a lookup is left empty at.
    const why = 'the Account record its AccountId names was refused in this run.';
    const words = [
      { key: 'runNotes.parent.refused', params: { parent: 'Account', field: 'AccountId' } },
    ];
    for (const record of ['Contact 003000000000001AAA', '003000000000001AAA', '003000000000001']) {
      expect(runNoteWords(`${record}: PARENT_REFUSED: ${why}`), record).toEqual({
        before: `${record}: PARENT_REFUSED: `,
        words,
        after: '',
      });
    }
    // What the target said of it is left as it came.
    expect(runNoteWords('Contact 003000000000001AAA: A phone is asked.')).toBeUndefined();
  });

  it('leaves as they came the words of the target, and a sentence that only looks like a run’s', () => {
    for (const line of [
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone holds a phone number of the wrong country.',
      'Skipped: ask the owner of this org.',
      'DUPLICATE_VALUE: Not linked to the record the target names: ask your admin.',
      'To have it written, ask your admin.',
      '3 record(s) written again without the fields the target refused them on, and more.',
      'Une règle de validation a refusé cet enregistrement.',
      '',
    ]) {
      expect(runNoteWords(line), line).toBeUndefined();
    }
  });

  it('reads a long refusal at once', () => {
    const long = `CODE: ${'Skipped: Written without, to have it linked; '.repeat(400)}`;
    const before = performance.now();
    runNoteWords(long);
    expect(performance.now() - before).toBeLessThan(2_000);
  });

  it('names no key twice, and each by a wording', () => {
    const keys = runNoteKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBeGreaterThan(100);
    expect(runNoteWordings().every((said) => said.length > 0)).toBe(true);
  });
});

describe('namedAndMore', () => {
  it('tells the fields named from how many more there are', () => {
    expect(namedAndMore('A__c, B__c and 3 more')).toEqual({ fields: 'A__c, B__c', more: '3' });
    expect(namedAndMore('A__c, B__c')).toBeUndefined();
    expect(namedAndMore(3)).toBeUndefined();
  });
});
