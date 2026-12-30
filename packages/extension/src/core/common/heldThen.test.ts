import { describe, expect, it } from 'vitest';
import { idOf, manager, SharedOrg } from '../../test/sharedOrg.js';
import { FILLED_PER_CALL } from './fillWhereLeft.js';
import { HeldThen } from './heldThen.js';

const REPORTS_TO = 'ReportsToId';
const lookups = (count: number, from = 1): { id: string; field: string }[] =>
  Array.from({ length: count }, (_, at) => ({ id: idOf(from + at), field: REPORTS_TO }));

describe('what the lookups of the records a run wrote over held then', () => {
  it('is read at once, as the call answers, whatever someone gives them after', async () => {
    const org = new SharedOrg(2);
    org.edit(idOf(1), { ReportsToId: manager(8) });
    const then = new HeldThen(org.org, 'Contact');
    then.note(lookups(2));
    // Given while the run goes on with its other calls.
    await Promise.resolve();
    org.edit(idOf(1), { ReportsToId: manager(9) });
    await then.read();

    expect(then.of(idOf(1), REPORTS_TO)).toBe(manager(8));
    expect(then.of(idOf(2), REPORTS_TO)).toBeNull();
    expect(org.asked).toHaveLength(1);
  });

  it('is asked once a record, by an Id of either length', async () => {
    const org = new SharedOrg(1);
    org.edit(idOf(1), { ReportsToId: manager(8) });
    const then = new HeldThen(org.org, 'Contact');
    then.note(lookups(1));
    await then.read();
    org.edit(idOf(1), { ReportsToId: manager(9) });
    then.note([{ id: idOf(1).slice(0, 15), field: REPORTS_TO }]);
    await then.read();

    expect(org.asked).toHaveLength(1);
    expect(then.of(idOf(1).slice(0, 15), REPORTS_TO)).toBe(manager(8));
  });

  it('is read two hundred records a request, and in none for no lookup', async () => {
    const org = new SharedOrg(FILLED_PER_CALL + 1);
    const then = new HeldThen(org.org, 'Contact');
    then.note([]);
    await then.read();
    expect(org.asked).toEqual([]);

    then.note(lookups(FILLED_PER_CALL + 1));
    await then.read();
    expect(org.asked).toHaveLength(2);
    expect(then.of(idOf(FILLED_PER_CALL + 1), REPORTS_TO)).toBeNull();
  });

  it('is not known of a record the org would not say, nor of one it does not show', async () => {
    const org = new SharedOrg(1);
    org.refuses = new Error('QUERY_TIMEOUT: no');
    const then = new HeldThen(org.org, 'Contact');
    then.note(lookups(1));
    await expect(then.read()).resolves.toBeUndefined();
    org.refuses = undefined;
    then.note(lookups(2));
    await then.read();

    expect(then.of(idOf(1), REPORTS_TO)).toBeUndefined();
    expect(then.of(idOf(2), REPORTS_TO)).toBeUndefined();
    expect(then.of(idOf(1), 'Second__c')).toBeUndefined();
  });
});
