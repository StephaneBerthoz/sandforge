import { describe, expect, it } from 'vitest';
import { PersonAccountOrg, type OrgRow } from '../../test/personAccountOrg.js';
import { sayIn } from '../../test/sayIn.js';
import type { OrgReader } from './RealtimeApplier.js';
import {
  HELD_BY_ITS_ACCOUNT,
  changedBesideSoql,
  mayBePersonContacts,
  personContactsMet,
} from './personContactChanges.js';

const ADA = '001000000000002AAA';
const CONTACT = '003000000000002AAA';

const readerOf = (org: PersonAccountOrg): OrgReader => ({
  describe: async (object) => org.describe(object),
  query: (soql) => org.query(soql),
});
/** An org that holds Ada under the ids of the source. */
function adaIn(org: PersonAccountOrg): PersonAccountOrg {
  org.held.set(ADA, {
    object: 'Account',
    LastName: 'Lovelace',
    Number__c: 'A-2',
    IsPersonAccount: true,
    PersonContactId: CONTACT,
  });
  org.held.set(CONTACT, {
    object: 'Contact',
    LastName: 'Lovelace',
    AccountId: ADA,
    IsPersonAccount: true,
  });
  return org;
}
const found = (
  target: PersonAccountOrg,
  over: Partial<Parameters<typeof personContactsMet>[0]> = {},
  values: OrgRow = { IsPersonAccount: true, AccountId: ADA },
) =>
  personContactsMet({
    changes: [{ recordId: CONTACT, values }],
    source: readerOf(adaIn(new PersonAccountOrg())),
    target: readerOf(target),
    fields: ['Level__c'],
    ...over,
  });

describe('mayBePersonContacts', () => {
  it('is for the contacts of a target with person accounts', () => {
    expect(mayBePersonContacts('Contact', new Set(['IsPersonAccount']))).toBe(true);
    expect(mayBePersonContacts('Contact', new Set(['Name']))).toBe(false);
    expect(mayBePersonContacts('Account', new Set(['IsPersonAccount']))).toBe(false);
    expect([...HELD_BY_ITS_ACCOUNT]).toContain('AccountId');
  });
});

describe('personContactsMet', () => {
  it('finds the contact by its account’s own id where the session writes no account', async () => {
    const target = adaIn(new PersonAccountOrg());
    const source = adaIn(new PersonAccountOrg());

    const met = await found(target, { source: readerOf(source) });

    expect(met.get(CONTACT)).toEqual({ row: { Id: CONTACT, Level__c: null } });
    // The change said all of it: the source was asked nothing.
    expect(source.asked).toEqual([]);
  });

  it('finds it by the key the session matches accounts on, whatever its case', async () => {
    const target = new PersonAccountOrg();
    const account = target.hold('Account', { LastName: 'Lovelace', Number__c: 'a-2' });

    const met = await found(target, {
      accountKey: { keyField: 'Number__c', keySource: 'Number__c' },
    });

    expect(met.get(CONTACT)).toMatchObject({
      row: { Id: target.held.get(account)?.PersonContactId },
    });
  });

  it('says none where two accounts hold that key, and names it', async () => {
    const target = new PersonAccountOrg();
    for (const LastName of ['Lovelace', 'Byron']) {
      target.hold('Account', { LastName, Number__c: 'A-2' });
    }

    const met = await found(target, {
      accountKey: { keyField: 'Number__c', keySource: 'Number__c' },
    });

    expect(met.get(CONTACT)).toEqual({
      error: expect.stringContaining('2 records of Account in the target have Number__c = A-2'),
    });
  });

  it('says why it finds none in the language it is given', async () => {
    const say = sayIn('fr');
    const accountKey = { keyField: 'Number__c', keySource: 'Number__c' };
    const twice = new PersonAccountOrg();
    for (const LastName of ['Lovelace', 'Byron']) {
      twice.hold('Account', { LastName, Number__c: 'A-2' });
    }

    const said = [
      await found(new PersonAccountOrg(), { say }),
      await found(new PersonAccountOrg(), { say, accountKey }),
      await found(twice, { say, accountKey }),
    ].map((met) => met.get(CONTACT));

    expect(said).toEqual([
      {
        error: expect.stringMatching(
          /^C'est le contact d'un compte personnel.* Cochez aussi « Synchronisation automatique »/,
        ),
      },
      { error: expect.stringMatching(/^C'est le contact d'un compte personnel.* dit pourquoi/) },
      {
        error: expect.stringContaining('2 enregistrements Account de la cible ont Number__c = A-2'),
      },
    ]);
  });

  it('leaves as any contact one of a business account, on either side, or that the source does not tell', async () => {
    const business = new PersonAccountOrg();
    business.hold('Account', { Name: 'Acme' }, ADA);
    expect((await found(business)).size).toBe(0);

    const none = { IsPersonAccount: false, AccountId: ADA };
    expect((await found(new PersonAccountOrg(), {}, none)).size).toBe(0);

    const hidden = adaIn(new PersonAccountOrg()).hide('Contact', 'IsPersonAccount');
    const met = await found(new PersonAccountOrg(), { source: readerOf(hidden) }, {});
    expect(met.size).toBe(0);
  });
});

describe('changedBesideSoql', () => {
  it('reads the contact of the accounts written, and the account of the contacts', () => {
    expect(changedBesideSoql('Account', [ADA], 'LastModifiedDate')).toBe(
      `SELECT Id, LastModifiedDate, AccountId FROM Contact WHERE IsPersonAccount = true AND AccountId IN ('${ADA}')`,
    );
    expect(changedBesideSoql('Contact', [CONTACT], 'LastModifiedDate, LastModifiedById')).toBe(
      `SELECT Id, LastModifiedDate, LastModifiedById, PersonContactId FROM Account WHERE PersonContactId IN ('${CONTACT}')`,
    );
    expect(changedBesideSoql('Case', [CONTACT], 'LastModifiedDate')).toBeUndefined();
  });
});
