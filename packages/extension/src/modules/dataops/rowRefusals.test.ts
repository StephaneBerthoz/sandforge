import { describe, expect, it } from 'vitest';
import { RowRefusals, wroteNothing } from './rowRefusals.js';

/** An error as jsforce gives it, of a rule on the email. */
const RULE = [
  { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'Keep the email', fields: ['Email'] },
];
const SAID = 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Keep the email [Email]';

describe('RowRefusals', () => {
  it('answers the first ten as worded, and every one by object and reason', () => {
    const refusals = new RowRefusals();
    for (let row = 0; row < 12; row++) refusals.add('Contact', RULE);
    refusals.add('Lead', [{ statusCode: 'UNABLE_TO_LOCK_ROW', message: 'locked' }]);

    const { errors, refusals: byObject } = refusals.said();
    expect(errors).toEqual(Array(10).fill({ objectApiName: 'Contact', message: SAID }));
    expect(byObject).toEqual([
      {
        objectApiName: 'Contact',
        records: 12,
        groups: [
          {
            code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
            fields: ['Email'],
            count: 12,
            example: SAID,
          },
        ],
      },
      {
        objectApiName: 'Lead',
        records: 1,
        groups: [
          {
            code: 'UNABLE_TO_LOCK_ROW',
            fields: [],
            count: 1,
            example: 'UNABLE_TO_LOCK_ROW: locked',
          },
        ],
      },
    ]);
    expect(refusals.example()).toBe(` — e.g. ${SAID}`);
  });

  it('tells the rows the org rejected from those someone changed while their update waited', () => {
    const CHANGED = [{ statusCode: 'CHANGED_SINCE_SENT', message: 'left as it is' }];
    const [first, second] = ['003000000000001AAA', '003000000000002AAA'];
    const refusals = new RowRefusals();
    refusals.add('Contact', CHANGED, first);
    expect(refusals.failedWords(1)).toBe(
      `1 left as someone changed it while its update waited to go again (Contact ${first}): the ` +
        "org refused nothing of it, and the same restore, run again, puts the backup's values " +
        'over what was typed then',
    );
    expect(refusals.whyNoneBack(1)).toBe(
      '1 record(s) changed as their update waited to go again, and left so',
    );
    // No reason of the org's to quote.
    expect(refusals.example()).toBe('');

    refusals.add('Contact', RULE, second);
    expect(refusals.failedWords(2)).toMatch(/^1 rejected by the org, 1 left as someone changed it/);
    expect(refusals.whyNoneBack(2)).toBe('The org refused the 1 record(s)');
    expect(refusals.example()).toBe(` — e.g. ${SAID}`);
    expect(refusals.changedMeanwhile()).toEqual({
      changedMeanwhile: 1,
      changedMeanwhileIds: [first],
    });
  });

  it('says of rows the org rejected that it did, as it always has', () => {
    const refusals = new RowRefusals();
    refusals.add('Contact', RULE);
    expect(refusals.failedWords(1)).toBe('1 rejected by the org');
    expect(refusals.changedMeanwhile()).toEqual({});
  });

  it('counts a row the org gave no error of, and says nothing when it refused none', () => {
    const refusals = new RowRefusals();
    expect(refusals.said()).toEqual({ errors: [] });
    expect(refusals.example()).toBe('');
    refusals.add('Contact', undefined, '003000000000001AAA');
    expect(refusals.said()).toMatchObject({
      errors: [{ objectApiName: 'Contact', id: '003000000000001AAA' }],
      refusals: [{ objectApiName: 'Contact', records: 1 }],
    });
  });
});

describe('wroteNothing', () => {
  const refused = [{ masked: 0, unanswered: 0 }];

  it('says so of a run that wrote no row and had every call answered', () => {
    expect(wroteNothing(refused, undefined, undefined)).toEqual({ wroteNothing: true });
    expect(wroteNothing([{ masked: 1, unanswered: 0 }], undefined, undefined)).toEqual({});
    // A call whose answer never came may have written.
    expect(wroteNothing([{ masked: 0, unanswered: 200 }], undefined, undefined)).toEqual({});
    // And a text it redacted of a record whose other values were refused is written.
    const half = { ...refused[0], textsAlone: { records: 1, ids: ['a'] } };
    expect(wroteNothing([half], undefined, undefined)).toEqual({});
  });

  it('does not say so of a run whose rows were all refused, one of which may be masked all the same', () => {
    // The answer to its update was lost, and someone changed it before it could go again.
    const mayBe = [{ masked: 0, unanswered: 0, mayBeMasked: 1 }];
    expect(wroteNothing(mayBe, undefined, undefined)).toEqual({});
  });

  it('says so of a resume only when the runs before it wrote nothing either', () => {
    expect(wroteNothing(refused, { wroteNothing: true }, undefined)).toEqual({
      wroteNothing: true,
    });
    expect(wroteNothing(refused, {}, undefined)).toEqual({});
  });

  it('reads it, of a run in slices, from the slices of its set', () => {
    const set = (masked: number) =>
      ({ objects: [{ slices: [{ masked: 0 }, { masked }] }] }) as never;
    expect(wroteNothing(refused, undefined, set(0))).toEqual({ wroteNothing: true });
    expect(wroteNothing(refused, undefined, set(3))).toEqual({});
    // Resumed, the run before it says it too: a slice whose call broke counts none masked.
    expect(wroteNothing(refused, { wroteNothing: true }, set(0))).toEqual({ wroteNothing: true });
    expect(wroteNothing(refused, { wroteNothing: true }, set(3))).toEqual({});
    expect(wroteNothing(refused, {}, set(0))).toEqual({});
  });

  it('counts as written the rows a resume read back as masked by a call that broke', () => {
    const readBack = [{ masked: 0, unanswered: 0, alreadyMasked: 100 }];
    expect(wroteNothing(readBack, { wroteNothing: true }, undefined)).toEqual({});
    expect(wroteNothing([{ ...refused[0], alreadyMasked: 0 }], undefined, undefined)).toEqual({
      wroteNothing: true,
    });
  });
});
