import { describe, expect, it } from 'vitest';

import {
  CALL_PRINTS,
  CallPrintsOfRun,
  MOST_BROKEN_CALLS_PRINTED,
  printsOfCall,
  readCallPrints,
} from './callPrints';

const AT = '2026-03-01T08:30:00.000Z';
const LATER = '2026-03-01T08:31:00.000Z';

/** The calls a text of prints names, by object and date. */
const named = (text: string | undefined): string[] =>
  readCallPrints(text ?? '').map(({ objectApiName, at }) => `${objectApiName}@${at}`);

describe('the prints of the calls of a run', () => {
  it('hold the call under way, as it is written before it goes', () => {
    const prints = new CallPrintsOfRun();
    const text = prints.sending('Account', AT, [{ Name: 'Acme' }, { Name: 'Globex' }]);
    const [call] = readCallPrints(text ?? '');
    expect(call).toMatchObject({ objectApiName: 'Account', at: AT, fields: ['Name'] });
    expect(call.shapes[0].prints).toHaveLength(2);
    expect(text).not.toMatch(/acme|globex/i);
    expect(printsOfCall([call], { objectApiName: 'account', at: AT })).toMatchObject({
      key: call.key,
    });
    expect(printsOfCall([call], { objectApiName: 'Account', at: LATER })).toBeUndefined();
  });

  it('hold no more a call that answered, once the next goes', () => {
    const prints = new CallPrintsOfRun();
    prints.sending('Account', AT, [{ Name: 'Acme' }]);
    prints.answered('Account');
    expect(named(prints.sending('Contact', LATER, [{ LastName: 'Doe' }]))).toEqual([
      `Contact@${LATER}`,
    ]);
  });

  it('go once every call answered, and stay for those that broke', () => {
    const prints = new CallPrintsOfRun();
    expect(prints.ended()).toBeUndefined();
    prints.sending('Account', AT, [{ Name: 'Acme' }]);
    prints.answered('Account');
    expect(prints.ended()).toBe('none');
    prints.sending('Account', LATER, [{ Name: 'Globex' }]);
    prints.broke('Account');
    prints.answered('Account');
    expect(named(prints.ended() as string)).toEqual([`Account@${LATER}`]);
  });

  it('may go between two calls, once for each file, while none is out and none broke', () => {
    const prints = new CallPrintsOfRun();
    expect(prints.letGo()).toBe(false);
    prints.sending('Account', AT, [{ Name: 'Acme' }]);
    prints.sending('Contact', AT, [{ LastName: 'Doe' }]);
    prints.answered('Account');
    expect(prints.letGo()).toBe(false);
    prints.answered('Contact');
    expect(prints.letGo()).toBe(true);
    expect(prints.letGo()).toBe(false);
    expect(prints.ended()).toBeUndefined();

    // The next call has a file again, under the same key; one that broke keeps it.
    prints.sending('Account', LATER, [{ Name: 'Globex' }]);
    prints.broke('Account');
    expect(prints.letGo()).toBe(false);
    expect(named(prints.ended() as string)).toEqual([`Account@${LATER}`]);
  });

  it('are none of a Bulk API job, which is read back by its id', () => {
    const prints = new CallPrintsOfRun();
    expect(prints.sending('Account', AT)).toBeUndefined();
    expect(prints.ended()).toBeUndefined();
  });

  it('stop at a bound of calls that broke, the call under way still among them', () => {
    const prints = new CallPrintsOfRun();
    for (let i = 0; i < MOST_BROKEN_CALLS_PRINTED + 5; i++) {
      prints.sending('Account', `${AT}#${i}`, [{ Name: `Acme ${i}` }]);
      prints.broke('Account');
    }
    const text = prints.sending('Contact', LATER, [{ LastName: 'Doe' }]);
    expect(named(text)).toHaveLength(MOST_BROKEN_CALLS_PRINTED + 1);
    expect(named(text).at(-1)).toBe(`Contact@${LATER}`);
  });

  it('read as none from a file that is none of theirs', () => {
    expect(readCallPrints('')).toEqual([]);
    expect(readCallPrints('{"version":2}')).toEqual([]);
    const text = new CallPrintsOfRun().sending('Account', AT, [{ Name: 'Acme' }]) ?? '';
    const broken = JSON.parse(text) as { calls: Array<{ shapes: Array<{ of: number[] }> }> };
    broken.calls[0].shapes[0].of = [7];
    expect(readCallPrints(JSON.stringify(broken))).toEqual([]);
  });

  it('are said by no JSON of the run that holds them', () => {
    const [call] = readCallPrints(
      new CallPrintsOfRun().sending('Account', AT, [{ Name: 'Acme' }]) ?? '',
    );
    const run = { runId: 'run-1', [CALL_PRINTS]: [call] };
    expect(JSON.stringify({ ...run })).toBe('{"runId":"run-1"}');
    expect(structuredClone(run)).toEqual({ runId: 'run-1' });
  });
});
