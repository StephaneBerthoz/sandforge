import { describe, expect, it } from 'vitest';
import { PersonContactsKept } from './personContactsKept.js';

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

  it('picks nothing but a contact read under an account', () => {
    expect(picked({ ofItsParent: true, objectApiName: 'AccountContactRelation' })).toEqual([]);
    expect(picked({ ofItsParent: true, under: 'Opportunity' })).toEqual([]);
  });
});
