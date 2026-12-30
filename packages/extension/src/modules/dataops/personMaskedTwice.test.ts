import { describe, expect, it, vi } from 'vitest';

import type { SinceLine } from './keptSince.js';
import { valueDigest } from './MaskingCheckpointStore.js';
import { PersonMaskedTwice, peopleTwiceIn, type ContactsHeld } from './personMaskedTwice.js';

const contactId = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const accountId = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;

describe('the order a masking takes its people in', () => {
  const work = (...names: string[]) => names.map((objectApiName) => ({ tally: { objectApiName } }));
  const names = (of: ReturnType<typeof work>) => of.map(({ tally }) => tally.objectApiName);
  const yes = async () => true;

  it('puts the contacts right before the accounts, whatever the order they were asked in', async () => {
    const asked = work('Lead', 'Account', 'Case', 'Contact');
    expect(await peopleTwiceIn(asked, yes)).toEqual({ first: 'Contact', second: 'Account' });
    expect(names(asked)).toEqual(['Lead', 'Contact', 'Account', 'Case']);

    const already = work('contact', 'Lead', 'account');
    expect(await peopleTwiceIn(already, yes)).toEqual({ first: 'contact', second: 'account' });
    expect(names(already)).toEqual(['contact', 'Lead', 'account']);
  });

  it('keeps the order of the run it carries on, the accounts first of one an earlier version began', async () => {
    const before = [{ objectApiName: 'Account' }, { objectApiName: 'Contact' }];
    const asked = work('Account', 'Contact');
    const twice = await peopleTwiceIn(asked, yes, before);
    expect(twice).toEqual({ first: 'Account', second: 'Contact' });
    expect(names(asked)).toEqual(['Account', 'Contact']);

    const taken = work('Account', 'Contact');
    expect(await peopleTwiceIn(taken, yes, [...before].reverse())).toEqual({
      ...{ first: 'Contact', second: 'Account' },
    });
    expect(names(taken)).toEqual(['Contact', 'Account']);
  });

  it('asks the org nothing of a run that masks one of the two, and orders none without person accounts', async () => {
    const asked = vi.fn(yes);
    expect(await peopleTwiceIn(work('Contact', 'Lead'), asked)).toBeUndefined();
    expect(asked).not.toHaveBeenCalled();
    const both = work('Account', 'Contact');
    expect(await peopleTwiceIn(both, async () => false)).toBeUndefined();
    expect(names(both)).toEqual(['Account', 'Contact']);
  });
});

describe('what a run left on the contact a person account is', () => {
  const FIELDS = () => ['Email', 'Phone'];

  /** A run over contacts held in `held`, the lines it keeps by snapshot, and the snapshots read. */
  function runOver(
    held: readonly ContactsHeld[] = [{ snapshotId: 's-1' }],
    options: { carriesOn?: boolean; first?: string } = {},
  ) {
    const kept = new Map<string, SinceLine[]>();
    const read: string[] = [];
    const { first = 'Contact', carriesOn = false } = options;
    const people = new PersonMaskedTwice({
      twice: { first, second: first === 'Contact' ? 'Account' : 'Contact' },
      lines: async (snapshotId) => {
        read.push(snapshotId);
        return (async function* () {
          yield (kept.get(snapshotId) ?? []) as unknown as Array<Record<string, unknown>>;
        })();
      },
      keep: async (snapshotId, _object, lines) => {
        kept.set(snapshotId, [...(kept.get(snapshotId) ?? []), ...lines]);
      },
      held: () => held,
      carriesOn,
    });
    return { people, kept, read };
  }

  const contact = (n: number, email: string | null = `p${n}@example.com`) => ({
    ...{ Id: contactId(n), Email: email, Phone: null },
  });
  const account = (n: number) => ({
    ...{ Id: accountId(n), IsPersonAccount: true, PersonContactId: contactId(n) },
  });
  const done = () => ({ done: true, wrote: true });
  const refused = () => ({ done: false, wrote: false });

  it('is what it sent, what the contact held in the other fields, and nothing of a field it does not mask', async () => {
    const { people } = runOver();
    await people.read('s-1', 'Contact', [contact(1), contact(2, null)], FIELDS, false);
    const sent = [{ Id: contactId(1), Email: 'masked1@example.invalid' }];
    await people.answered('Contact', sent, done, () => undefined);
    // The second held nothing to mask: said as the next object comes.
    await people.sayTheRest();
    await people.load('Account');

    const one = people.contactOf('Account', account(1));
    expect(one).toMatchObject({ id: contactId(1), snapshotId: 's-1', refused: false });
    expect(one?.left('PersonEmail')).toBe(valueDigest('masked1@example.invalid'));
    expect(one?.left('Phone')).toBe(valueDigest(null));
    expect(one?.left('PersonTitle')).toBeUndefined();
    expect(one?.left('BillingStreet')).toBeUndefined();
    expect(people.contactOf('Account', account(2))?.left('PersonEmail')).toBe(valueDigest(null));
    expect(people.contactOf('Account', account(3))).toBeUndefined();
    const business = { ...account(1), IsPersonAccount: false };
    expect(people.contactOf('Account', business)).toBeUndefined();
    expect(people.contactOf('Contact', account(1))).toBeUndefined();
  });

  it('is what a contact the org refused held, and what its account was sent is kept for it to be tried again by', async () => {
    const { people, kept } = runOver();
    await people.read('s-1', 'Contact', [contact(1), contact(2)], FIELDS, false);
    const sent = [1, 2].map((n) => ({ Id: contactId(n), Email: `masked${n}` }));
    const answers = [refused(), done()];
    await people.answered(
      ...(['Contact', sent] as const),
      (at) => answers[at],
      () => undefined,
    );
    await people.load('Account');
    const one = people.contactOf('Account', account(1));
    expect(one?.refused).toBe(true);
    expect(one?.left('PersonEmail')).toBe(valueDigest('p1@example.com'));

    kept.clear();
    const rows = [1, 2].map((n) => ({
      ...{ Id: accountId(n), PersonEmail: `again${n}`, BillingStreet: 'x' },
    }));
    await people.answered('Account', rows, done, (id) => account(id === accountId(1) ? 1 : 2));
    expect(kept.get('s-1')).toEqual([{ Id: contactId(1), sent: { Email: valueDigest('again1') } }]);
  });

  it('is told of a contact masked at last, and of one read back that holds what a lost call had sent', async () => {
    const { people } = runOver();
    await people.read('s-1', 'Contact', [contact(1)], FIELDS, false);
    await people.answered('Contact', [{ Id: contactId(1), Email: 'a' }], refused, () => undefined);
    await people.read('s-1', 'Contact', [contact(1)], FIELDS, false);
    await people.answered('Contact', [{ Id: contactId(1), Email: 'b' }], done, () => undefined);
    await people.readBack('s-1', 'Contact', [contact(2, 'masked2')], FIELDS);
    await people.load('Account');
    const [one, two] = [1, 2].map((n) => people.contactOf('Account', account(n)));
    expect([one?.refused, one?.left('PersonEmail')]).toEqual([false, valueDigest('b')]);
    expect(two?.left('PersonEmail')).toBe(valueDigest('masked2'));
  });

  it('keeps with the contact what was kept of its account, under the contact\u2019s names, of the fields both mask', async () => {
    const { people, kept } = runOver();
    await people.read('s-1', 'Contact', [contact(1)], FIELDS, false);
    await people.sayTheRest();
    await people.load('Account');
    const one = people.contactOf('Account', account(1));
    if (!one) throw new Error('no contact');
    kept.clear();
    await people.alsoOnContact(one, { Id: accountId(1), unsure: { BillingStreet: 'x' } });
    expect(kept.size).toBe(0);
    await people.alsoOnContact(one, {
      ...{ Id: accountId(1), now: { PersonEmail: 'typed', BillingStreet: 'x' } },
      unsure: { Phone: '1' },
    });
    expect(kept.get('s-1')).toEqual([
      { Id: contactId(1), now: { Email: 'typed' }, unsure: { Phone: '1' } },
    ]);
  });

  it('reads, of a run in slices, what is kept of those that hold the contacts of a page, and holds four at most', async () => {
    const slices = [1, 2, 3, 4, 5, 6].map((n) => ({
      snapshotId: `s-${n}`,
      ...(n > 1 ? { afterId: contactId((n - 1) * 10) } : {}),
      lastId: contactId(n * 10),
    }));
    const { people, read } = runOver(slices);
    for (const [i, { snapshotId }] of slices.entries()) {
      await people.read(snapshotId, 'Contact', [contact(i * 10 + 1)], FIELDS, false);
    }
    await people.sayTheRest();
    await people.load('Account', [account(1), account(11), { Id: accountId(99) }]);
    await people.load('Account', [account(1), account(12)]);
    expect(read).toEqual(['s-1', 's-2']);
    expect(people.contactOf('Account', account(11))?.snapshotId).toBe('s-2');

    await people.load('Account', [account(21), account(31), account(41)]);
    expect(people.contactOf('Account', account(41))?.snapshotId).toBe('s-5');
    await people.load('Account', [account(1)]);
    expect(read).toEqual(['s-1', 's-2', 's-3', 's-4', 's-5', 's-1']);
  });

  it('tells a contact made late by the slice that holds it, not by the one its Id falls in', async () => {
    const late = { snapshotId: 's-late', afterId: contactId(4), lastId: contactId(6) };
    const { people } = runOver([{ snapshotId: 's-1', lastId: contactId(10) }, late]);
    await people.read('s-1', 'Contact', [contact(3)], FIELDS, false);
    await people.read('s-late', 'Contact', [contact(5)], FIELDS, false);
    await people.sayTheRest();
    await people.load('Account', [account(3), account(5)]);
    expect(people.contactOf('Account', account(3))?.snapshotId).toBe('s-1');
    expect(people.contactOf('Account', account(5))?.snapshotId).toBe('s-late');
  });

  it('says a person a run it carries on kept nothing of may hold what that one wrote', () => {
    const { people } = runOver(undefined, { carriesOn: true });
    expect(people.mayBeTheRuns('Account', account(1), ['PersonEmail'])).toBe(true);
    expect(people.mayBeTheRuns('Account', account(1), ['BillingStreet'])).toBe(false);
    expect(people.mayBeTheRuns('Account', { Id: accountId(1) }, ['Phone'])).toBe(false);
    expect(people.mayBeTheRuns('Contact', contact(1), ['Email'])).toBe(false);
    expect(runOver().people.mayBeTheRuns('Account', account(1), ['PersonEmail'])).toBe(false);

    const accountsFirst = runOver(undefined, { carriesOn: true, first: 'Account' }).people;
    expect(accountsFirst.mayBeTheRuns('Contact', contact(1), ['Email'])).toBe(true);
    expect(accountsFirst.mayBeTheRuns('Account', account(1), ['PersonEmail'])).toBe(false);
  });
});
