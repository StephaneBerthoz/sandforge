import { describe, it, expect, vi } from 'vitest';
import {
  holdsPersonAccounts,
  leaveOutForAccountKind,
  personAccountFlagOf,
  personContactsOfTheClone,
} from './clonePersonAccounts.js';

const described = (...names: string[]) => ({ fields: names.map((name) => ({ name })) });
const withPersonAccounts = described('Name', 'IsPersonAccount', 'PersonContactId');
const without = described('Name');

describe('personAccountFlagOf', () => {
  it('is read of an account and a contact of an org with person accounts, of nothing else', () => {
    expect(personAccountFlagOf('Account', withPersonAccounts)).toEqual(['IsPersonAccount']);
    expect(personAccountFlagOf('Contact', described('IsPersonAccount'))).toEqual([
      'IsPersonAccount',
    ]);
    expect(personAccountFlagOf('Account', without)).toEqual([]);
    expect(personAccountFlagOf('Case', described('IsPersonAccount'))).toEqual([]);
  });
});

describe('holdsPersonAccounts', () => {
  it('tells an org with person accounts from its account or its contact', () => {
    expect(holdsPersonAccounts(described('PersonContactId'))).toBe(true);
    expect(holdsPersonAccounts(described('IsPersonAccount'))).toBe(true);
    expect(holdsPersonAccounts(without)).toBe(false);
    expect(holdsPersonAccounts(undefined)).toBe(false);
  });
});

describe('leaveOutForAccountKind', () => {
  const both = () => ({ Name: 'Ada Byron', LastName: 'Byron', Tier__pc: 'Gold', Phone: '1' });

  it('leaves out of each account the fields of the other kind', () => {
    const business = both();
    leaveOutForAccountKind('Account', { IsPersonAccount: false }, business, withPersonAccounts);
    expect(business).toEqual({ Name: 'Ada Byron', Phone: '1' });

    const person = both();
    leaveOutForAccountKind('Account', { IsPersonAccount: true }, person, withPersonAccounts);
    expect(person).toEqual({ LastName: 'Byron', Tier__pc: 'Gold', Phone: '1' });
  });

  it('keeps the name of a person account the target takes as a business one', () => {
    const person = both();
    leaveOutForAccountKind('Account', { IsPersonAccount: true }, person, without);
    expect(person).toEqual({ Name: 'Ada Byron', Phone: '1' });
  });

  it('touches no other object', () => {
    const contact = both();
    leaveOutForAccountKind('Contact', { IsPersonAccount: true }, contact, withPersonAccounts);
    expect(contact).toEqual(both());
  });
});

describe('personContactsOfTheClone', () => {
  const target = described('LastName', 'IsPersonAccount');
  const rows = [
    { Id: '003a', AccountId: '001a', IsPersonAccount: true },
    { Id: '003b', AccountId: '001b', IsPersonAccount: false },
  ];

  it('links the contact of a person account to the one the platform wrote with it', async () => {
    const query = vi.fn(async () => [{ Id: '001T', PersonContactId: '003T' }]);
    const found = await personContactsOfTheClone({
      objectApiName: 'Contact',
      rows,
      target,
      copied: new Set(['Account', 'Contact']),
      writtenAs: (id) => (id === '001a' ? '001T' : undefined),
      query,
    });
    expect(found.linked).toEqual(new Map([['003a', '003T']]));
    expect(found.heldBack.size).toBe(0);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("Id IN ('001T')"));
  });

  it('looks for an account the clone did not write under the id it has in the source', async () => {
    const found = await personContactsOfTheClone({
      objectApiName: 'Contact',
      rows,
      target,
      copied: new Set(['Contact']),
      writtenAs: () => undefined,
      query: async () => [{ Id: '001a', PersonContactId: '003T' }],
    });
    expect(found.linked).toEqual(new Map([['003a', '003T']]));
  });

  it("never links the contact of an account the target refused to the target's own", async () => {
    // A sandbox made from the source holds the account and its contact under
    // the source's ids: what named the contact went in under the target's.
    const query = vi.fn(async () => [{ Id: '001a', PersonContactId: '003T' }]);
    const refused = await personContactsOfTheClone({
      objectApiName: 'Contact',
      rows,
      target,
      copied: new Set(['Account', 'Contact']),
      accountsRead: new Set(['001a']),
      writtenAs: () => undefined,
      query,
    });
    expect(refused.linked.size).toBe(0);
    expect([...refused.heldBack]).toEqual([
      ['003a', expect.stringContaining('this clone read and could not write')],
    ]);
    expect(query).not.toHaveBeenCalled();
  });

  it('sends as any contact the one of an account the target took as a business account', async () => {
    const found = await personContactsOfTheClone({
      objectApiName: 'Contact',
      rows,
      target,
      copied: new Set(['Account', 'Contact']),
      writtenAs: () => '001T',
      query: async () => [{ Id: '001T', PersonContactId: null }],
    });
    expect(found).toEqual({ linked: new Map(), heldBack: new Map() });
  });

  it('holds back the contacts whose account is not in the target, or could not be asked for', async () => {
    const absent = await personContactsOfTheClone({
      objectApiName: 'Contact',
      rows,
      target,
      copied: new Set(['Contact']),
      writtenAs: () => undefined,
      query: async () => [],
    });
    expect([...absent.heldBack]).toEqual([
      ['003a', expect.stringContaining('Add Account to the clone')],
    ]);

    const unread = await personContactsOfTheClone({
      objectApiName: 'Contact',
      rows,
      target,
      copied: new Set(['Account', 'Contact']),
      writtenAs: () => '001T',
      query: async () => {
        throw new Error('REQUEST_LIMIT_EXCEEDED');
      },
    });
    expect([...unread.heldBack]).toEqual([
      ['003a', expect.stringContaining('could not be looked up (REQUEST_LIMIT_EXCEEDED)')],
    ]);
  });

  it('says why the account is missing, not to add Account, when the clone copies Account and the target refused it', async () => {
    const refused = await personContactsOfTheClone({
      objectApiName: 'Contact',
      rows,
      target,
      copied: new Set(['Account', 'Contact']),
      writtenAs: () => undefined,
      query: async () => [],
    });
    const [[id, why]] = [...refused.heldBack];
    expect(id).toBe('003a');
    expect(why).toMatch(/^PERSON_ACCOUNT_NOT_WRITTEN: /);
    expect(why).not.toContain('Add Account to the clone');
    expect(why).toContain('Under Account, these results say why the account was not written');
    expect(why).toContain('Delete what this run created');
  });

  it('tells an account the target refused from one the filter on Account left out', async () => {
    const held = async (accountsRead: ReadonlySet<string>): Promise<string | undefined> => {
      const { heldBack } = await personContactsOfTheClone({
        objectApiName: 'Contact',
        rows,
        target,
        copied: new Set(['Account', 'Contact']),
        accountsRead,
        writtenAs: () => undefined,
        query: async () => [],
      });
      return heldBack.get('003a');
    };

    const refused = await held(new Set(['001a', '001b']));
    expect(refused).toMatch(/^PERSON_ACCOUNT_NOT_WRITTEN: /);
    expect(refused).toContain('Under Account, these results say why the account was not written.');
    expect(refused).not.toContain('filter');

    // Sent to the results under Account, a person found nothing of it there.
    const filtered = await held(new Set(['001b']));
    expect(filtered).toMatch(/^PERSON_ACCOUNT_NOT_WRITTEN: /);
    expect(filtered).toContain('the filter on Account left out of this clone');
    expect(filtered).not.toContain('these results say why');
  });

  it('asks nothing of a target without person accounts, nor for another object', async () => {
    const query = vi.fn(async () => []);
    const said = { rows, copied: new Set(['Contact']), writtenAs: () => undefined, query };
    await personContactsOfTheClone({ ...said, objectApiName: 'Contact', target: without });
    await personContactsOfTheClone({ ...said, objectApiName: 'Case', target });
    expect(query).not.toHaveBeenCalled();
  });
});
