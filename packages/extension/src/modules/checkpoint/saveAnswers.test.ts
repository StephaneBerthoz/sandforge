import { describe, expect, it } from 'vitest';

import { RULE_WORDS, RULE_WORDS_SAID } from '../../test/refusalSaid.js';
import { saveAnswersOf } from './saveAnswers.js';

describe('saveAnswersOf', () => {
  it('gives one answer a record, in their order, with the org’s words for one it refused', () => {
    expect(
      saveAnswersOf([
        { success: true, id: '001000000000001AAA', errors: [] },
        {
          success: false,
          id: null,
          errors: [
            {
              statusCode: 'FIELD_INTEGRITY_EXCEPTION',
              message: 'only one of unit price or total price may be specified',
            },
            'REQUIRED_FIELD_MISSING',
          ],
        },
      ]),
    ).toEqual([
      { success: true, id: '001000000000001AAA' },
      {
        success: false,
        error:
          'FIELD_INTEGRITY_EXCEPTION: only one of unit price or total price may be specified; REQUIRED_FIELD_MISSING',
      },
    ]);
  });

  it('gives the words of a rule as its author wrote them', () => {
    const errors = [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: RULE_WORDS_SAID }];
    expect(saveAnswersOf({ success: false, errors })).toEqual([
      { success: false, error: `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE_WORDS}` },
    ]);
  });

  it('reads a single answer as a list of one, and one that is no answer as a refusal without words', () => {
    expect(saveAnswersOf({ success: true, id: '001000000000002AAA' })).toEqual([
      { success: true, id: '001000000000002AAA' },
    ]);
    expect(saveAnswersOf([null, { id: '001000000000003AAA' }])).toEqual([
      { success: false },
      { success: false },
    ]);
    expect(saveAnswersOf([{ success: false, errors: [{}] }])).toEqual([{ success: false }]);
  });

  it('keeps the fields the org named, and the words of one whose fields are none', () => {
    const refusal = { statusCode: 'INVALID_OPERATION', message: 'no' };
    const answered = (fields: unknown) => ({ success: false, errors: [{ ...refusal, fields }] });

    expect(
      saveAnswersOf([['ToAddress', 'CcAddress'], [], null, 'ToAddress'].map(answered)),
    ).toEqual([
      {
        success: false,
        error: 'INVALID_OPERATION: no',
        named: ['ToAddress', 'CcAddress'],
      },
      ...Array.from({ length: 3 }, () => ({ success: false, error: 'INVALID_OPERATION: no' })),
    ]);
  });
});
