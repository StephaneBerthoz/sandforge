import { describe, expect, it } from 'vitest';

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
});
