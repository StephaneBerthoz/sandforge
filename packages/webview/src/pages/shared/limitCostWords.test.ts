import { describe, expect, it } from 'vitest';
import type { SeedLimitCost } from '@sandforge/shared';
import i18n from '../../i18n';
import { limitCostWords } from './limitCostWords';

/** A cost where every record of a call of 200 went in, but for what is given. */
const words = (over: Partial<SeedLimitCost>) =>
  limitCostWords(
    {
      automation: 'Ledger_Trigger',
      limit: 'Too many SOQL queries',
      from: 200,
      extraCalls: 0,
      refusedAlone: 0,
      notTried: 0,
      allowed: 1_500,
      ...over,
    },
    i18n.t,
  );

describe('what a Salesforce limit cost a run, in words', () => {
  it('names the automation, the limit and the smaller calls, and nothing refused where all went in', () => {
    expect(words({ size: 50, extraCalls: 19 })).toEqual({
      cause:
        'Ledger_Trigger hit a Salesforce limit (Too many SOQL queries) on a call of 200 records, ' +
        'and the org refused the whole call. The run sent them again 50 at a time, which took 19 ' +
        'more API requests.',
      refused: [],
    });
  });

  it('says each reason records stayed refused for, and names no automation the refusal did not', () => {
    const { cause, refused } = words({ automation: undefined, refusedAlone: 2, notTried: 40 });
    expect(cause).toMatch(/^A trigger or a Flow of the org hit .* the whole call\.$/);
    expect(refused).toEqual([
      '2 records stayed refused: the automation passes the limit on a record sent on its own.',
      '40 records stayed refused: the run had used the 1,500 extra API requests it may take.',
    ]);
    expect(words({ notTried: 40, allowed: 0 }).refused).toEqual([
      '40 records stayed refused: too few API requests are left in the org today to try them in smaller calls.',
    ]);
  });
});
