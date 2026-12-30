import { describe, expect, it } from 'vitest';
import {
  changedMeanwhile,
  changedMeanwhileSentence,
  firstRefusal,
  noteChangedMeanwhile,
  refusedByTheOrg,
  type ChangedMeanwhile,
} from './changedMeanwhile.js';

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const refusal = (statusCode: string) => [{ statusCode, message: 'said', fields: [] }];
const noted = (rows: number, code = 'CHANGED_SINCE_SENT'): ChangedMeanwhile => {
  const tally: ChangedMeanwhile = {};
  for (let n = 1; n <= rows; n++) noteChangedMeanwhile(tally, idOf(n), refusal(code));
  return tally;
};

describe('the records left as someone changed them', () => {
  it('are told from those the org refused, and from those that may be written all the same', () => {
    expect(noted(2)).toEqual({ changedMeanwhile: 2, changedMeanwhileIds: [idOf(1), idOf(2)] });
    expect(noted(1, 'FIELD_CUSTOM_VALIDATION_EXCEPTION')).toEqual({});
    expect(noted(1, 'MAY_BE_WRITTEN_THEN_CHANGED')).toEqual({});

    // One the answer does not name is counted all the same.
    const tally: ChangedMeanwhile = {};
    noteChangedMeanwhile(tally, undefined, ['CHANGED_SINCE_SENT: left as it is']);
    expect(tally).toEqual({ changedMeanwhile: 1 });
    expect(changedMeanwhile([tally, noted(2), {}])).toBe(3);
  });

  it('are not among the Ids the org refused, nor their reason the one quoted of it', () => {
    expect(refusedByTheOrg([idOf(1), idOf(3)], noted(1))).toEqual([idOf(3)]);
    expect(refusedByTheOrg(undefined, noted(1))).toEqual([]);

    const theirs = { message: 'CHANGED_SINCE_SENT: This record was changed in the org' };
    const rule = { message: 'Phone must be written +33' };
    expect(firstRefusal([theirs, rule])).toBe(rule);
    expect(firstRefusal([theirs])).toBeUndefined();
  });

  it('are said by the first of their Ids, with what masks them, and not at all when there is none', () => {
    const one = [{ objectApiName: 'Contact', ...noted(1) }];
    expect(changedMeanwhileSentence(one, true)).toBe(
      ` 1 left as someone changed it while its update waited to go again (Contact ${idOf(1)}): ` +
        'the org refused nothing of it, and a resume masks what was typed then.',
    );
    const many = [{ objectApiName: 'Lead' }, { objectApiName: 'Contact', ...noted(7) }];
    expect(changedMeanwhileSentence(many, false)).toBe(
      ' 7 left as someone changed them while their update waited to go again (Contact ' +
        `${[1, 2, 3, 4, 5].map(idOf).join(', ')}, …): the org refused nothing of them, and a new ` +
        'run masks what was typed then.',
    );
    expect(changedMeanwhileSentence([{ objectApiName: 'Lead' }], true)).toBe('');
  });
});
