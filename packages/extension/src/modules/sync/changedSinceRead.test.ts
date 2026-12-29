import { describe, expect, it } from 'vitest';

import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { changedSinceRead, type ReadRecord } from './changedSinceRead.js';

const accountId = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;
/** The user a restore writes as, and two who are not it. */
const OWN = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';
const OTHER = '005000000000003AAA';
const own = new Set([OWN.slice(0, 15)]);

/** An org of three accounts, last changed by the colleague, on a clock a test moves. */
function accounts(): { org: MemoryRestoreOrg; pass: (ms: number) => void } {
  let now = Date.parse('2026-10-22T14:00:00.000Z');
  const org = new MemoryRestoreOrg({}, { now: () => now });
  for (const n of [1, 2, 3]) {
    org.add('Account', { Id: accountId(n), Name: `Account ${n}`, LastModifiedById: COLLEAGUE });
  }
  return { org, pass: (ms) => (now += ms) };
}

/** The accounts as a restore reads them now, with who changed them last unless told. */
async function readNow(org: MemoryRestoreOrg, who = true): Promise<ReadRecord[]> {
  const { records } = await org.query(
    `SELECT Id, LastModifiedDate${who ? ', LastModifiedById' : ''} FROM Account`,
  );
  return records as unknown as ReadRecord[];
}

const changed = async (org: MemoryRestoreOrg, read: ReadRecord[]): Promise<string[]> =>
  [...(await changedSinceRead(org, 'Account', read, own)).keys()].sort();

describe('changedSinceRead', () => {
  it('names the record someone else changed since it was read, in one read of the call’s records, and none of the others', async () => {
    const { org, pass } = accounts();
    const read = await readNow(org);
    expect(await changed(org, read)).toEqual([]);
    pass(1_000);
    org.edit('Account', accountId(2), { Name: 'Theirs' }, COLLEAGUE);

    const before = org.requests;
    expect(await changedSinceRead(org, 'Account', read, own)).toEqual(
      new Map([
        [accountId(2).slice(0, 15), { by: COLLEAGUE, at: Date.parse('2026-10-22T14:00:01.000Z') }],
      ]),
    );
    expect(org.requests - before).toBe(1);
  });

  it('leaves out what the restore’s own writers changed: its automation dates records anew as it writes others', async () => {
    const { org, pass } = accounts();
    const read = await readNow(org);
    pass(1_000);
    org.edit('Account', accountId(1), { Name: 'Set by a flow' }, OWN);

    expect(await changed(org, read)).toEqual([]);
  });

  it('tells two changes of one second apart by who made them, when who changed the record last was read', async () => {
    const { org } = accounts();
    const read = await readNow(org);
    org.edit('Account', accountId(3), { Name: 'Theirs' }, OTHER);

    expect(await changed(org, read)).toEqual([accountId(3).slice(0, 15)]);
    expect(await changed(org, await readNow(org, false))).toEqual([]);
  });

  it('names no record the org no longer gives: its write answers why', async () => {
    const { org } = accounts();
    const read = await readNow(org);
    org.trash('Account', accountId(1), COLLEAGUE);

    expect(await changed(org, read)).toEqual([]);
  });

  it('throws when the org does not answer', async () => {
    const { org } = accounts();
    const read = await readNow(org);
    org.query = () => Promise.reject(new Error('SERVER_UNAVAILABLE'));

    await expect(changed(org, read)).rejects.toThrow('SERVER_UNAVAILABLE');
  });
});
