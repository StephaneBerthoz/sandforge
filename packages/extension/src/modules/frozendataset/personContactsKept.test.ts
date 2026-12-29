import { describe, expect, it } from 'vitest';
import { PersonContactsKept, contactsGoneWith } from './personContactsKept.js';

const ACCOUNT = '001000000000001AAA';
const CONTACT = '003000000000001AAA';
const KEY = CONTACT.slice(0, 15);

/** What it picks of one contact read under an account the purge keeps, as `over` says it. */
function picked(
  over: { active?: boolean; ofItsParent?: true; under?: string; objectApiName?: string },
  told: { withALoad?: boolean; leftAlone?: boolean } = {},
): Array<[string, string]> {
  const kept = new PersonContactsKept(
    (key) => key === KEY && told.withALoad === true,
    (key) => key === KEY && told.leftAlone === true,
  );
  const { under = 'Account', objectApiName = 'Contact', active = true, ofItsParent } = over;
  kept.see(
    { objectApiName, key: KEY, active, ...(ofItsParent ? { ofItsParent } : {}) },
    { id: CONTACT, under: { objectApiName: under, id: ACCOUNT } },
  );
  return [...kept.accounts];
}

describe('PersonContactsKept', () => {
  it('picks the active contact of a person account, with that account, told by its flag or by the load', () => {
    expect(picked({ ofItsParent: true })).toEqual([[CONTACT, ACCOUNT]]);
    expect(picked({}, { withALoad: true })).toEqual([[CONTACT, ACCOUNT]]);
  });

  it('picks neither a contact someone made under the account, an inactive one, nor one to leave alone', () => {
    expect(picked({})).toEqual([]);
    expect(picked({ ofItsParent: true, active: false })).toEqual([]);
    expect(picked({ ofItsParent: true }, { leftAlone: true })).toEqual([]);
  });

  it('picks one the load matched for the contact of a person account, whose match it takes back, and leaves one matched for another', () => {
    const matchedFor = (referenceId: string): [string[], string[], string[]] => {
      const mapping = new Map([
        [referenceId, CONTACT],
        ['Contact-000009', '003000000000009AAA'],
      ]);
      const reused = new Set(mapping.keys());
      const kept = new PersonContactsKept(
        () => false,
        () => false,
        (key) => (key === KEY ? referenceId : undefined),
        new Map([['Contact-000001', 'Account-000001']]),
      );
      kept.see(
        { objectApiName: 'Contact', key: KEY, active: true, ofItsParent: true },
        { id: CONTACT, under: { objectApiName: 'Account', id: ACCOUNT } },
      );
      kept.unmatch({ mapping, reused });
      return [[...kept.accounts.keys()], [...mapping.keys()], [...reused]];
    };

    expect(matchedFor('Contact-000001')).toEqual([
      [CONTACT],
      ['Contact-000009'],
      ['Contact-000009'],
    ]);
    const both = ['Contact-000002', 'Contact-000009'];
    expect(matchedFor('Contact-000002')).toEqual([[], both, both]);
  });

  it('picks nothing but a contact read under an account', () => {
    expect(picked({ ofItsParent: true, objectApiName: 'AccountContactRelation' })).toEqual([]);
    expect(picked({ ofItsParent: true, under: 'Opportunity' })).toEqual([]);
  });
});

describe('contactsGoneWith', () => {
  it('names the contact of each account given that a load wrote as a person account, whichever length its id is written in', () => {
    const load = {
      mapping: new Map([
        ['Account-000001', ACCOUNT],
        ['Account-000002', '001000000000002AAA'],
        ['Contact-000001', CONTACT],
        ['Contact-000002', '003000000000002AAA'],
      ]),
      personContacts: { 'Contact-000001': 'Account-000001', 'Contact-000002': 'Account-000002' },
    };

    expect(contactsGoneWith([load], [ACCOUNT.slice(0, 15)])).toEqual([KEY]);
    expect(contactsGoneWith([{ mapping: load.mapping }], [ACCOUNT])).toEqual([]);
    expect(contactsGoneWith([load], [])).toEqual([]);
  });
});
