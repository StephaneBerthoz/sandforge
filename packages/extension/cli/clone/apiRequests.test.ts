import { describe, expect, it } from 'vitest';

import type { ApiBudgetCheck } from '../../src/modules/forge/ForgeRunGate.js';
import {
  apiRequestsLine,
  cloneApiRequestsJson,
  moreIfRefused,
  requestsPastTheirPrice,
  requestsPastTheirPriceLines,
  requestsTheDryRunSpares,
} from './apiRequests.js';

const priced = (estimate: number, duplicates?: number): ApiBudgetCheck => ({
  verdict: 'fits',
  estimate,
  max: 15_000,
  remaining: 14_000,
  ...(duplicates !== undefined ? { parts: { run: estimate - duplicates, duplicates } } : {}),
});

describe('the API requests a clone says before it writes', () => {
  it('say that more may go, beside the figure, whether or not the target says what it has left', () => {
    expect(apiRequestsLine(priced(131), 'TGT', moreIfRefused('TGT'))).toBe(
      '  API requests: about 131 (more if TGT refuses records, which then go again), of the 14000 ' +
        'TGT has left of its 15000 a day',
    );
    const unread: ApiBudgetCheck = { verdict: 'unread', estimate: 131, unread: 'refused' };
    expect(apiRequestsLine(unread, 'TGT', moreIfRefused('TGT'))).toBe(
      '  API requests: about 131 (more if TGT refuses records, which then go again); what TGT has ' +
        'left today could not be read (refused)',
    );
  });
});

describe('the API requests a clone sent past its price', () => {
  it('are said with what went again, and why', () => {
    // Two rows a validation rule refused, sent again without their phone, and
    // one read its price did not foresee: 131 said, 134 sent.
    expect(
      requestsPastTheirPriceLines(134, priced(131), [{ why: 'fields', calls: 2 }], 'TGT'),
    ).toEqual([
      'API requests: 134 sent to TGT, 3 more than the 131 said before the first write. Calls sent ' +
        'again: 2 without the fields TGT refused. The other 1 are requests its price did not foresee.',
    ]);
  });

  it('are said in the words of each reason, those the price counted left out', () => {
    const again = [
      { why: 'duplicateRule', calls: 5 },
      { why: 'lock', calls: 3 },
      { why: 'limit', calls: 2 },
      { why: 'address', calls: 2 },
      { why: 'unreached', calls: 1 },
    ] as const;
    expect(requestsPastTheirPriceLines(22, priced(16, 4), again, 'TGT')).toEqual([
      'API requests: 22 sent to TGT, 6 more than the 16 said before the first write. Calls sent ' +
        'again: 1 for the records a duplicate rule refused, each on its own; 3 for the records TGT ' +
        "could not lock; 2 in smaller calls, for a limit of TGT's automation; 2 for the email " +
        'relations TGT refused for one its email does not hold the address of; 1 as they never reached TGT.',
    ]);
    // Every one of them counted: nothing of a rule is left to say.
    expect(requestsPastTheirPrice(6, priced(5, 5), [{ why: 'duplicateRule', calls: 5 }])).toEqual({
      pastEstimate: 1,
      sentAgain: [],
    });
  });

  it('say so when nothing went again', () => {
    expect(requestsPastTheirPriceLines(12, priced(10), undefined, 'TGT')).toEqual([
      'API requests: 12 sent to TGT, 2 more than the 10 said before the first write. They are ' +
        'requests its price did not foresee.',
    ]);
  });

  it('are nothing within the price, or of a run no gate priced', () => {
    const again = [{ why: 'fields', calls: 2 }] as const;
    expect(requestsPastTheirPriceLines(131, priced(131), again, 'TGT')).toEqual([]);
    expect(requestsPastTheirPrice(131, undefined, again)).toBeUndefined();
  });

  it('are named in the summary of a run that wrote, and in no other', () => {
    const sent = { target: 134, source: 9 };
    const again = [{ why: 'fields', calls: 2 }] as const;
    expect(cloneApiRequestsJson(sent, { target: priced(131) }, undefined, again)).toEqual({
      target: { ...priced(131), sent: 134, pastEstimate: 3, sentAgain: again },
      source: { sent: 9 },
    });
    expect(cloneApiRequestsJson(sent, { target: priced(131) })).toEqual({
      target: { ...priced(131), sent: 134 },
      source: { sent: 9 },
    });
  });
});

describe('requestsTheDryRunSpares', () => {
  it('counts for a dry run the read of its user its run sends before the gate', () => {
    expect(requestsTheDryRunSpares(true, {})).toBe(1);
    expect(requestsTheDryRunSpares(false, {})).toBe(0);
  });

  it('counts none once the connection knows its user, whom it asks for once', () => {
    expect(requestsTheDryRunSpares(true, { userInfo: { id: '005000000000001AAA' } })).toBe(0);
  });
});
