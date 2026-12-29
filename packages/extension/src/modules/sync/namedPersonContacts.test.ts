import { describe, expect, it } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { PersonAccountOrg, type OrgRow } from '../../test/personAccountOrg.js';
import {
  NAMING_ROWS_PER_STATEMENT,
  contactsNamed,
  personLookupsLeftEmpty,
  tiePersonContactsNamed,
  type PersonContactReads,
} from './namedPersonContacts.js';
import { SyncRunLinks } from './syncRowPreparation.js';

const ADA = '001000000000002AAA';
const ADA_CONTACT = '003000000000002AAA';
const BOB = '003000000000001AAA';
const CASE = '500000000000001AAA';
const PERSON: OrgRow = { LastName: 'Lovelace', IsPersonAccount: true };

const caseConfig = (over: Partial<SyncObjectConfig> = {}): SyncObjectConfig => ({
  objectApiName: 'Case',
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
  ...over,
});

/** The source: Ada a person account, Bob a contact, and her case. */
function source(): PersonAccountOrg {
  const org = new PersonAccountOrg();
  org.held.set(ADA, { ...PERSON, object: 'Account', PersonContactId: ADA_CONTACT });
  org.held.set(ADA_CONTACT, { ...PERSON, object: 'Contact', AccountId: ADA });
  org.held.set(BOB, { LastName: 'Bolt', IsPersonAccount: false, object: 'Contact' });
  org.held.set(CASE, { object: 'Case', Subject: 'Notes', ContactId: ADA_CONTACT });
  return org;
}

const readsOf = (from: PersonAccountOrg, target: PersonAccountOrg): PersonContactReads => ({
  source: (soql) => from.query(soql),
  target: (soql) => target.query(soql),
  sourceHasPersonAccounts: async () => true,
});

describe('contactsNamed', () => {
  it('names each contact a lookup holds once, but those of the same write and what no lookup holds', () => {
    const rows = [
      { Id: BOB, ReportsToId: ADA_CONTACT, Subject: BOB },
      { Id: ADA_CONTACT, ReportsToId: ADA_CONTACT.slice(0, 15), AccountId: ADA },
      { ReportsToId: null, WhoId: '00Q000000000001AAA' },
    ];
    const references = new Set(['ReportsToId', 'AccountId', 'WhoId']);

    expect(contactsNamed(rows, references)).toHaveLength(1);
    expect(contactsNamed(rows, references, [ADA_CONTACT, undefined])).toEqual([]);
  });
});

describe('tiePersonContactsNamed', () => {
  it('ties the contact of a person account to the one the target holds, and leaves any other', async () => {
    const target = new PersonAccountOrg();
    const account = target.hold('Account', { LastName: 'Lovelace' });
    const links = new SyncRunLinks(new Map([[ADA.slice(0, 15), account]]));

    const tied = await tiePersonContactsNamed({
      ids: [ADA_CONTACT, BOB],
      links,
      reads: readsOf(source(), target),
    });

    const contact = String(target.held.get(account)?.PersonContactId);
    expect(tied).toEqual([[ADA_CONTACT, contact]]);
    expect(links.targetOf(ADA_CONTACT)).toBe(contact);
    expect(links.targetOf(BOB)).toBeUndefined();
    expect(links.personContactHeld(BOB)).toBeUndefined();
  });

  it('is told by the target’s account where the source’s user may not read IsPersonAccount', async () => {
    const target = new PersonAccountOrg();
    const account = target.hold('Account', { LastName: 'Lovelace' });
    const links = new SyncRunLinks(new Map([[ADA.slice(0, 15), account]]));

    await tiePersonContactsNamed({
      ids: [ADA_CONTACT],
      links,
      reads: readsOf(source().hide('Contact', 'IsPersonAccount'), target),
    });

    expect(links.targetOf(ADA_CONTACT)).toBe(target.held.get(account)?.PersonContactId);
  });

  it('holds nothing back where the source’s user reads no contact, which no later run could tell', async () => {
    const links = new SyncRunLinks();
    const reads: PersonContactReads = {
      source: async () => {
        throw new Error("INVALID_TYPE: sObject type 'Contact' is not supported.");
      },
      target: async () => [],
      sourceHasPersonAccounts: async () => true,
    };

    expect(await tiePersonContactsNamed({ ids: [ADA_CONTACT], links, reads })).toEqual([]);
    expect(links.personContactHeld(ADA_CONTACT)).toBeUndefined();
  });

  it('holds back what names a contact the source does not say of, when the target’s account could not be read', async () => {
    const links = new SyncRunLinks();
    const reads: PersonContactReads = {
      ...readsOf(source().hide('Contact', 'IsPersonAccount'), new PersonAccountOrg()),
      target: async () => {
        throw new Error('QUERY_TIMEOUT: too long');
      },
    };

    expect(await tiePersonContactsNamed({ ids: [ADA_CONTACT, BOB], links, reads })).toEqual([]);
    expect(links.personContactHeld(ADA_CONTACT)?.reason).toContain('QUERY_TIMEOUT: too long');
    // Of no account, he is no person account's.
    expect(links.personContactHeld(BOB)).toBeUndefined();
  });

  it('asks two hundred contacts a statement', async () => {
    const asked: string[] = [];
    const ids = Array.from({ length: 401 }, (_, n) => `003${String(n).padStart(12, '0')}AAA`);
    await tiePersonContactsNamed({
      ids,
      links: new SyncRunLinks(),
      reads: {
        source: async (soql) => {
          asked.push(soql);
          return [];
        },
        target: async () => [],
        sourceHasPersonAccounts: async () => true,
      },
    });

    expect(asked).toHaveLength(3);
  });
});

describe('personLookupsLeftEmpty', () => {
  /** What is owed of her case, copied without its contact, under a configuration. */
  async function owedOf(config: SyncObjectConfig, from = source()) {
    const target = new PersonAccountOrg();
    const copy = target.hold('Case', { Subject: 'Notes', ContactId: null });
    const found = await personLookupsLeftEmpty({
      objects: [config],
      earlier: new Map([[CASE.slice(0, 15), copy]]),
      describe: async (object) => target.writeFields(object),
      reads: readsOf(from, target),
    });
    return { copy, found };
  }

  it('finds the copies whose lookup is empty, by the field the configuration takes it from', async () => {
    const { copy, found } = await owedOf(caseConfig());

    expect(found.owed.get('Case')).toEqual([
      { target: copy, field: 'ContactId', parent: ADA_CONTACT, source: CASE },
    ]);
    expect(found.looked).toEqual(['Case']);

    const from = source().show('Case', 'Person__c');
    const row = from.held.get(CASE) as OrgRow;
    Object.assign(row, { Person__c: ADA_CONTACT, ContactId: null });
    const renamed = await owedOf(
      caseConfig({
        fieldMappings: [{ sourceField: 'Person__c', targetField: 'ContactId', type: 'rename' }],
      }),
      from,
    );
    expect(renamed.found.owed.get('Case')).toMatchObject([{ field: 'ContactId' }]);
  });

  it.each([
    ['leaves out', caseConfig({ excludedFields: ['ContactId'] })],
    [
      'gives a value of its own',
      caseConfig({
        addOnFields: [{ fieldApiName: 'ContactId', value: BOB, overwriteExisting: true }],
      }),
    ],
    [
      'takes to another field',
      caseConfig({
        fieldMappings: [{ sourceField: 'ContactId', targetField: 'Subject', type: 'rename' }],
      }),
    ],
  ])('owes nothing of a lookup the configuration %s', async (_how, config) => {
    const { found } = await owedOf(config);

    expect(found.owed.size).toBe(0);
    expect(found.looked).toEqual(['Case']);
  });

  it('looks at nothing of a lookup the source has not, and says of an object why it could not be looked at', async () => {
    const hidden = await owedOf(caseConfig(), source().hide('Case', 'ContactId'));
    expect(hidden.found).toMatchObject({ looked: ['Case'], owed: new Map() });

    const from = source();
    const timedOut = Object.assign(Object.create(from) as PersonAccountOrg, {
      query: async () => {
        throw new Error('QUERY_TIMEOUT: too long');
      },
    });
    const { found } = await owedOf(caseConfig(), timedOut);
    expect(found.looked).toEqual([]);
    expect([...found.unread]).toEqual([['Case', 'QUERY_TIMEOUT: too long']]);
  });

  it('tells her contact by her account where the source’s user may not read IsPersonAccount', async () => {
    const from = source().hide('Contact', 'IsPersonAccount');
    // A case of Bob's, whose contact no run copied, is owed nothing.
    from.held.set('500000000000002AAA', { object: 'Case', Subject: 'Bolts', ContactId: BOB });
    const target = new PersonAccountOrg();
    const [hers, his] = ['Notes', 'Bolts'].map((Subject) =>
      target.hold('Case', { Subject, ContactId: null }),
    );

    const found = await personLookupsLeftEmpty({
      objects: [caseConfig()],
      earlier: new Map([
        [CASE.slice(0, 15), hers],
        ['500000000000002', his],
      ]),
      describe: async (object) => target.writeFields(object),
      reads: readsOf(from, target),
    });

    expect(found.owed.get('Case')).toEqual([
      { target: hers, field: 'ContactId', parent: ADA_CONTACT, source: CASE },
    ]);
    expect(found.looked).toEqual(['Case']);
    expect(found.unread.size).toBe(0);
  });

  it('tells the contact another reports to the same way, over their relationship', async () => {
    const from = source().hide('Contact', 'IsPersonAccount');
    Object.assign(from.held.get(BOB) as OrgRow, { ReportsToId: ADA_CONTACT });
    const target = new PersonAccountOrg();
    const bob = target.hold('Contact', { LastName: 'Bolt', ReportsToId: null });

    const found = await personLookupsLeftEmpty({
      objects: [caseConfig({ objectApiName: 'Contact' })],
      earlier: new Map([[BOB.slice(0, 15), bob]]),
      describe: async (object) => target.writeFields(object),
      reads: readsOf(from, target),
    });

    expect(found.owed.get('Contact')).toEqual([
      { target: bob, field: 'ReportsToId', parent: ADA_CONTACT, source: BOB },
    ]);
  });

  it('is not done with an object whose contacts neither the flag nor their accounts tell', async () => {
    const from = source().hide('Contact', 'IsPersonAccount').hide('Account', 'PersonContactId');

    const { found } = await owedOf(caseConfig(), from);

    expect(found.looked).toEqual([]);
    expect(found.unread.get('Case')).toContain("No such column 'PersonContactId'");
  });

  it.each([
    'MALFORMED_QUERY: unexpected token',
    "INVALID_QUERY_FILTER_OPERATOR: field 'ContactId' can not be filtered in a query call",
    "INVALID_TYPE: sObject type 'Contact' is not supported.",
  ])('is not done with an object whose statement the source refuses: %s', async (refusal) => {
    const from = source();
    const refusing = Object.assign(Object.create(from) as PersonAccountOrg, {
      query: async () => {
        throw new Error(refusal);
      },
    });

    const { found } = await owedOf(caseConfig(), refusing);

    expect(found.looked).toEqual([]);
    expect([...found.unread]).toEqual([['Case', refusal]]);
  });

  it('reads every record of the source that names one, a slice after the other', async () => {
    const asked: string[] = [];
    const slice = (from: number, count: number): OrgRow[] =>
      Array.from({ length: count }, (_, n) => ({
        Id: `500${String(from + n).padStart(12, '0')}AAA`,
        ContactId: ADA_CONTACT,
      }));
    const target = new PersonAccountOrg();
    const answers = [
      slice(0, NAMING_ROWS_PER_STATEMENT),
      slice(NAMING_ROWS_PER_STATEMENT, 3),
      [],
      [],
    ];
    const earlier = new Map(
      answers.flat().map(({ Id }) => [String(Id).slice(0, 15), String(Id)] as const),
    );

    const found = await personLookupsLeftEmpty({
      objects: [caseConfig()],
      earlier,
      describe: async (object) => target.writeFields(object),
      reads: {
        source: async (soql) => {
          asked.push(soql);
          return answers.shift() ?? [];
        },
        target: async (soql) =>
          [...soql.matchAll(/'(\w+)'/g)].map(([, Id]) => ({ Id, ContactId: null })),
      },
    });

    expect(found.owed.get('Case')).toHaveLength(NAMING_ROWS_PER_STATEMENT + 3);
    expect(asked[1]).toContain(`AND Id > '${earlier.get('500000000009999')}' ORDER BY Id`);
  });
});
