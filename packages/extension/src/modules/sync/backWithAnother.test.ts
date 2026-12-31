import { describe, expect, it, vi } from 'vitest';

import { MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';
import { BackWithAnother } from './backWithAnother.js';

const ACCOUNT = '001000000000001AAA';
const [CONTACT, OTHER] = ['003000000000001AAA', '003000000000002AAA'];

/** An org a minute after its account and the contact under it went, a contact of no account brought back since. */
async function target(): Promise<MemoryRemovalOrg> {
  let now = Date.parse('2026-12-01T09:00:00.500Z');
  const org = new MemoryRemovalOrg(
    { Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }] },
    { now: () => now },
  );
  org.add('Account', { Id: ACCOUNT, Name: 'Held' });
  org.add('Contact', { Id: CONTACT, LastName: 'Under it', AccountId: ACCOUNT });
  org.add('Contact', { Id: OTHER, LastName: 'On its own' });
  org.trash('Account', ACCOUNT);
  org.trash('Contact', OTHER);
  await org.undelete([OTHER]);
  now += 60_000;
  return org;
}

describe('BackWithAnother', () => {
  it('counts what the org dates by the act’s own user since its first undelete, and not what was back before', async () => {
    const org = await target();
    const back = new BackWithAnother(org);

    back.begins();
    await org.undelete([ACCOUNT]);

    expect(await back.among('Contact', [CONTACT, OTHER])).toBe(1);
  });

  it('counts none another user brought back meanwhile', async () => {
    const org = await target();
    const back = new BackWithAnother(org);

    back.begins();
    org.untrash(ACCOUNT, '005000000000009AAA');

    expect(await back.among('Contact', [CONTACT])).toBe(0);
  });

  it('asks the org nothing before the act brought anything back, nor of no record', async () => {
    const org = await target();
    const query = vi.spyOn(org, 'query');
    const serverTime = vi.spyOn(org, 'serverTime');
    const back = new BackWithAnother(org);

    expect(await back.among('Contact', [CONTACT])).toBe(0);
    back.begins();
    expect(await back.among('Contact', [])).toBe(0);
    expect(query).not.toHaveBeenCalled();
    expect(serverTime).not.toHaveBeenCalled();
  });

  it('counts none when the org tells no clock, no user, or no date of the object', async () => {
    const org = await target();
    const query = org.query.bind(org);
    const [serverTime, userId] = [() => org.serverTime(), () => org.userId()];
    const dateless = async (): Promise<never> => {
      throw new Error("No such column 'LastModifiedDate' on entity 'Contact'");
    };
    const acts = [
      { query, userId },
      { query, serverTime },
      { query: dateless, serverTime, userId },
    ];
    const all = acts.map((each) => new BackWithAnother(each));
    for (const back of all) back.begins();
    await org.undelete([ACCOUNT]);

    for (const back of all) expect(await back.among('Contact', [CONTACT])).toBe(0);
  });
});
