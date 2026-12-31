import { describe, expect, it, vi } from 'vitest';

import { cpuTimer } from '../../test/cpuTime.js';
import { MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';
import { alongRequestsOf, type BinReads, ComesAlong, tellingWhatComesAlong } from './comesAlong.js';
import type { MaskingsTold } from './maskingsTold.js';

/** An id shaped as the org gives one, of an object's prefix, numbered. */
const idOf = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ACCOUNT = idOf('001', 1);
const OTHER = idOf('001', 2);
const CASE = idOf('500', 1);
const CONTACT = idOf('003', 1);
const ALONE = idOf('003', 2);
const OF_OTHER = idOf('003', 3);
const EMAIL = idOf('02s', 1);

const NOW = Date.parse('2026-03-01T10:00:00.000Z');
const LONG_AGO = '2026-01-01T00:00:00.000Z';
const lookup = (name: string, ...referenceTo: string[]) => ({
  name,
  type: 'reference',
  referenceTo,
});

/**
 * Two accounts, a case under the first with an email under it, a contact under
 * each, and one under the first deleted on its own months before.
 */
function sales(): MemoryRemovalOrg {
  let now = Date.parse('2026-01-15T10:00:00.000Z');
  const org = new MemoryRemovalOrg(
    {
      Account: [
        { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
        { childSObject: 'Case', field: 'AccountId', cascadeDelete: true },
      ],
      Case: [{ childSObject: 'EmailMessage', field: 'ParentId', cascadeDelete: true }],
    },
    { now: () => now },
  );
  org.changeSchema('Contact', [
    lookup('AccountId', 'Account'),
    lookup('OwnerId', 'User'),
    lookup('MasterRecordId', 'Contact'),
  ]);
  org.changeSchema('Case', [lookup('AccountId', 'Account')]);
  org.changeSchema('EmailMessage', [lookup('ParentId', 'Case')]);
  for (const id of [ACCOUNT, OTHER]) org.add('Account', { Id: id }, LONG_AGO);
  org.add('Case', { Id: CASE, AccountId: ACCOUNT }, LONG_AGO);
  org.add('EmailMessage', { Id: EMAIL, ParentId: CASE }, LONG_AGO);
  for (const [id, account] of [
    [CONTACT, ACCOUNT],
    [ALONE, ACCOUNT],
    [OF_OTHER, OTHER],
  ]) {
    org.add('Contact', { Id: id, AccountId: account }, LONG_AGO);
  }
  org.trash('Contact', ALONE);
  now = NOW;
  return org;
}

const since = async (): Promise<Date> => new Date(NOW - 10_000);

describe('what comes back from the recycle bin with the records an undelete names', () => {
  it('is what was deleted with them since, however far down, and no record of another or deleted before', async () => {
    const org = sales();
    await org.destroy('Account', [ACCOUNT, OTHER]);

    const bin = new ComesAlong(org, ['Contact', 'EmailMessage'], since);

    expect(await bin.along([ACCOUNT])).toEqual([
      { objectApiName: 'Contact', ids: [CONTACT] },
      { objectApiName: 'EmailMessage', ids: [EMAIL] },
    ]);
    expect(await bin.along([OTHER, ACCOUNT])).toEqual([
      { objectApiName: 'Contact', ids: [OF_OTHER] },
    ]);
    expect(bin.unread.size).toBe(0);
    // Each comes back as it was found to.
    await org.undelete([ACCOUNT]);
    expect(org.all('Contact').map(({ Id }) => Id)).toEqual([CONTACT]);
    expect(org.all('EmailMessage').map(({ Id }) => Id)).toEqual([EMAIL]);
  });

  it('is the task of an email too, which names its email nowhere, and no email of a task', async () => {
    const [task, alone] = [idOf('00T', 1), idOf('00T', 2)];
    const org = sales();
    org.changeSchema('Task', [lookup('WhoId', 'Contact', 'Lead'), lookup('OwnerId', 'User')]);
    org.changeSchema('EmailMessage', [lookup('ParentId', 'Case'), lookup('ActivityId', 'Task')]);
    const answered = idOf('02s', 2);
    org.add('Task', { Id: task, WhoId: null }, LONG_AGO);
    org.add('Task', { Id: alone, WhoId: null }, LONG_AGO);
    org.add('EmailMessage', { Id: answered, ParentId: CASE, ActivityId: task }, LONG_AGO);
    await org.destroy('Task', [alone]);
    await org.destroy('Account', [ACCOUNT]);

    const bin = new ComesAlong(org, ['Task'], since);

    expect(await bin.along([alone])).toEqual([]);
    expect(await bin.along([ACCOUNT])).toEqual([{ objectApiName: 'Task', ids: [task] }]);
    // As the org brings it back.
    await org.undelete([ACCOUNT]);
    expect(org.all('Task').map(({ Id }) => Id)).toEqual([task]);
  });

  it('is read to the last page, whatever the org puts in one', async () => {
    const contacts = [1, 2, 3, 4, 5].map((n) => ({ Id: idOf('003', n), AccountId: ACCOUNT }));
    const queryDeleted = vi.fn(async (soql: string) => {
      const after = /Id > '(\w+)'/.exec(soql)?.[1] ?? '';
      return { records: contacts.filter(({ Id }) => Id > after).slice(0, 2) };
    });
    const describeGlobal = async () => ({
      sobjects: [
        { name: 'Contact', keyPrefix: '003' },
        { name: 'Account', keyPrefix: '001' },
        { name: 'Lead', keyPrefix: '00Q' },
      ],
    });
    const describe = vi.fn(async (name: string) => ({
      fields: name === 'Contact' ? [lookup('AccountId', 'Account', 'Lead')] : [],
    }));

    const bin = new ComesAlong({ queryDeleted, describe, describeGlobal }, ['Contact'], since);

    expect(await bin.along([ACCOUNT])).toEqual([
      { objectApiName: 'Contact', ids: contacts.map(({ Id }) => Id) },
    ]);
    expect(queryDeleted.mock.calls[0][0]).toBe(
      'SELECT Id, AccountId FROM Contact WHERE IsDeleted = true AND ' +
        'SystemModstamp >= 2026-03-01T09:59:50Z ORDER BY Id LIMIT 2000',
    );
    // The bin of a lead, which no contact names, is not looked in.
    expect(describe.mock.calls.map(([name]) => name)).toEqual(['Contact', 'Account']);
  });

  it('is told in seconds for an account a hundred and fifty thousand contacts went with', async () => {
    const contacts = Array.from({ length: 150_000 }, (_, n) => ({
      Id: idOf('003', n + 1),
      AccountId: ACCOUNT,
    }));
    let page = 0;
    const org: BinReads = {
      queryDeleted: async () => ({ records: contacts.slice(page, (page += 2000)) }),
      describe: async (name) => ({
        fields: name === 'Contact' ? [lookup('AccountId', 'Account')] : [],
      }),
      describeGlobal: async () => ({
        sobjects: [
          { name: 'Contact', keyPrefix: '003' },
          { name: 'Account', keyPrefix: '001' },
        ],
      }),
    };
    const bin = new ComesAlong(org, ['Contact'], since);
    // Its bin read before, what takes the time is what this machine does with it.
    expect(await bin.along([OTHER])).toEqual([]);

    const worked = cpuTimer();
    const [found] = await bin.along([ACCOUNT]);

    expect(worked()).toBeLessThan(5_000);
    expect(found.ids).toHaveLength(contacts.length);
    expect(found.ids.at(-1)).toBe(contacts.at(-1)?.Id);
  }, 300_000);
});

describe('an undelete that tells the maskings left stopped what comes along', () => {
  const heldAt = new Date(NOW).toISOString();
  const aheadMs = async (): Promise<number> => -10_000;

  function stoppedOn(objects: string[]) {
    const told: string[] = [];
    const maskings = {
      goneThrough: () => objects,
      before: async (objectApiName: string, rows: Array<{ id: string }>, undeleted, at) => {
        told.push(`${objectApiName} ${rows.map(({ id }) => id).join()} ${undeleted} ${at}`);
      },
    } as MaskingsTold;
    return { told, maskings };
  }

  it('tells each before the call that brings it back', async () => {
    const org = sales();
    await org.destroy('Account', [ACCOUNT]);
    const { told, maskings } = stoppedOn(['Contact']);

    const act = tellingWhatComesAlong(
      maskings,
      org,
      async (ids) => {
        told.push(`undelete ${ids.join()}`);
        return org.undelete(ids);
      },
      { heldAt, aheadMs },
    );
    await act.undelete([ACCOUNT]);

    expect(told).toEqual([`Contact ${CONTACT} true ${heldAt}`, `undelete ${ACCOUNT}`]);
    expect(act.notes()).toEqual([]);
    expect(act.notices()).toEqual([]);
  });

  it('says of which objects they could not be looked for and what to run then, and brings the records back all the same', async () => {
    const org = sales();
    await org.destroy('Account', [ACCOUNT]);
    org.refuseRead.set('Contact', { errorCode: 'QUERY_TIMEOUT', message: 'Your query timed out' });
    const { told, maskings } = stoppedOn(['Contact']);

    const act = tellingWhatComesAlong(maskings, org, (ids) => org.undelete(ids), {
      heldAt,
      aheadMs,
    });
    await act.undelete([ACCOUNT]);

    expect(told).toEqual([]);
    expect(org.all('Contact').map(({ Id }) => Id)).toContain(CONTACT);
    expect(act.notes()).toEqual([
      expect.stringMatching(
        /^Which Contact records came back .+ could not be read \(.*Your query timed out\).+ run that masking again as a new run: it goes over every record\.$/,
      ),
    ]);
    // By the code the panel words it by, with the same reason.
    expect(act.notices()).toEqual([
      {
        code: 'MASKING_NOT_TOLD',
        params: { object: 'Contact', why: expect.stringContaining('Your query timed out') },
      },
    ]);
  });

  it('reads nothing of the org when no masking is left stopped on it', async () => {
    const org = sales();
    await org.destroy('Account', [ACCOUNT]);
    const before = org.requests;
    const undelete = async (): Promise<unknown> => [];

    const act = tellingWhatComesAlong(stoppedOn([]).maskings, org, undelete, { heldAt, aheadMs });

    expect(act.undelete).toBe(undelete);
    expect(tellingWhatComesAlong(undefined, org, undelete, { heldAt, aheadMs }).undelete).toBe(
      undelete,
    );
    expect(org.requests).toBe(before);
    expect(alongRequestsOf(stoppedOn([]).maskings, heldAt)).toBe(0);
    expect(alongRequestsOf(stoppedOn(['Contact']).maskings, heldAt)).toBe(5);
  });
});
