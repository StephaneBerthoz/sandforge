import { describe, expect, it } from 'vitest';
import { tiedTargetOrg, type TiedTargetOrg } from '../../test/tiedTargetOrg.js';
import { KeptAbove, type AboveOrg } from './keptAbove.js';

const USER = '005000000000001AAA';
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ACCOUNT = id('001', 1);
const CONTACT = id('003', 1);
const CASE = id('500', 1);
const TASK = id('00T', 1);

/** An account, its contact, a case the account holds by no cascade, and a task on the contact and the case. */
function orgWithATask(): TiedTargetOrg {
  const org = tiedTargetOrg(USER);
  org.shape('Account', {
    children: [
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Case', field: 'AccountId' },
    ],
  });
  org.shape('Contact', {
    references: { AccountId: ['Account'] },
    children: [{ childSObject: 'Task', field: 'WhoId', cascadeDelete: true }],
  });
  org.shape('Case', {
    references: { AccountId: ['Account'] },
    children: [{ childSObject: 'Task', field: 'WhatId' }],
  });
  org.shape('Lead', { children: [{ childSObject: 'Task', field: 'WhoId', cascadeDelete: true }] });
  org.shape('Task', {
    references: { WhoId: ['Contact', 'Lead'], WhatId: ['Case'], OwnerId: ['Group', 'User'] },
  });
  org.add('Account', { Id: ACCOUNT });
  org.add('Contact', { Id: CONTACT, AccountId: ACCOUNT });
  org.add('Case', { Id: CASE, AccountId: ACCOUNT });
  org.add('Lead', { Id: id('00Q', 1) });
  org.add('Task', { Id: TASK, WhoId: CONTACT, WhatId: CASE, OwnerId: USER });
  return org;
}

const above = (org: TiedTargetOrg): KeptAbove => new KeptAbove(org.conn as unknown as AboveOrg);

describe('what a record left in the org hangs from', () => {
  it('stays, up to the last parent the org deletes with everything under it', async () => {
    const org = orgWithATask();
    const kept = above(org);

    await kept.leave('Task', [TASK]);

    expect(kept.holdersOf(CONTACT)).toEqual(['Task']);
    expect(kept.holdersOf(ACCOUNT)).toEqual(['Contact', 'Task']);
    // By its fifteen characters too.
    expect(kept.holdersOf(CONTACT.slice(0, 15))).toEqual(['Task']);
    expect(kept.unread).toBeUndefined();
    expect(kept.reasonOf(ACCOUNT)).toBe(
      'Kept: Contact, Task records that stay hang from them, and the org deletes such records along.',
    );
    expect(kept.reasonOf(CASE)).toBeUndefined();
  });

  it('may go where the org only clears the lookup, or where it holds nothing left', async () => {
    const kept = above(orgWithATask());

    await kept.leave('Task', [TASK]);

    expect(kept.holdersOf(CASE)).toBeUndefined();
    expect(kept.holdersOf(id('003', 2))).toBeUndefined();
  });

  it('is told apart by the first characters of its id where a lookup names several objects', async () => {
    const org = orgWithATask();
    const lead = id('00Q', 1);
    org.add('Task', { Id: id('00T', 2), WhoId: lead });
    const kept = above(org);

    await kept.leave('Task', [id('00T', 2)]);

    expect(kept.holdersOf(lead)).toEqual(['Task']);
    expect(kept.holdersOf(CONTACT)).toBeUndefined();
  });

  it('reads each record once, whoever leaves it again', async () => {
    const org = orgWithATask();
    const kept = above(org);
    await kept.leave('Task', [TASK]);
    const reads = org.events.length;

    await kept.leave('Task', [TASK]);
    await kept.leave('Contact', [CONTACT]);

    expect(org.events.length).toBe(reads);
  });

  it('asks nothing of the org while nothing is left', async () => {
    const org = orgWithATask();
    const kept = above(org);
    await kept.leave('Task', []);
    expect(org.events).toEqual([]);
    expect(kept.holdersOf(CONTACT)).toBeUndefined();
  });

  it('may be any other record when the org would not say, and the pass is told why', async () => {
    const org = orgWithATask();
    const conn = org.conn as unknown as AboveOrg;
    const kept = new KeptAbove({
      describe: (object) => conn.describe(object),
      describeGlobal: () => conn.describeGlobal(),
      query: () => Promise.reject(new Error('QUERY_TIMEOUT')),
    });

    await kept.leave('Task', [TASK]);

    expect(kept.unread).toMatch(
      /^Kept: the org did not say what the Task records that stay in it hang from \(QUERY_TIMEOUT\)/,
    );
    expect(kept.holdersOf(CONTACT)).toEqual([]);
    expect(kept.holdersOf(id('001', 77))).toEqual([]);
    expect(kept.reasonOf(CONTACT)).toBe(kept.unread);
  });

  it('may be any other record when it hangs from one of an object the org does not list', async () => {
    const org = orgWithATask();
    org.add('Task', { Id: id('00T', 3), WhoId: id('a09', 1) });
    const kept = above(org);

    await kept.leave('Task', [id('00T', 3)]);

    expect(kept.unread).toContain('no object it lists has the id a09');
    expect(kept.holdersOf(CONTACT)).toEqual([]);
  });
});
