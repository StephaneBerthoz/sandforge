import { describe, expect, it, vi } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { PersonAccountOrg, type OrgRow } from '../../test/personAccountOrg.js';
import {
  PERSON_CONTACT_READS_PER_STATEMENT,
  accountUpdateOf,
  accountWrittenBy,
  accountsGiven,
  accountsStillWithout,
  deletedWithTheirAccount,
  filledSince,
  isContact,
  mayHoldPersonContacts,
  noteAccountsWritten,
  personContactsAtTheGate,
  personContactsCheckLines,
  personContactsLines,
  personContactsNotes,
  personContactsOf,
  withPersonContacts,
  type PersonContactTie,
} from './personContacts.js';
import { SyncRunLinks, type WrittenAccount } from './syncRowPreparation.js';

const ADA = '001000000000002AAA';
const ADA_CONTACT = '003000000000002AAA';

/** Ada's contact, as the source reads it. */
const ada = (over: OrgRow = {}): OrgRow => ({
  Id: ADA_CONTACT,
  LastName: 'Lovelace',
  Email: 'ada@example.com',
  Level__c: 'Gold',
  Key__c: 'K-2',
  AccountId: ADA,
  IsPersonAccount: true,
  ...over,
});

const objectConfig = (
  objectApiName: string,
  over: Partial<SyncObjectConfig> = {},
): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
  ...over,
});

const written = (over: Partial<WrittenAccount> = {}): WrittenAccount => ({
  created: true,
  person: true,
  fields: new Set(['LastName']),
  ...over,
});

/** What {@link personContactsOf} finds of contacts sent as the source holds them. */
const met = (
  rows: OrgRow[],
  over: Partial<Parameters<typeof personContactsOf>[0]> = {},
): ReturnType<typeof personContactsOf> =>
  personContactsOf({
    config: objectConfig('Contact'),
    rows: rows.map((source) => ({ source, record: source })),
    links: new SyncRunLinks(),
    sourceHasPersonAccounts: async () => true,
    ...over,
  });

describe('the objects of a run', () => {
  it('are told whatever case the configuration names them in', () => {
    expect(isContact({ objectApiName: 'contact' })).toBe(true);
    expect(isContact({ objectApiName: 'Contact__c' })).toBe(false);
    const account = objectConfig('account', { operation: 'upsert' });
    expect(accountWrittenBy([objectConfig('Contact'), account])).toBe(account);
    expect(accountWrittenBy([objectConfig('Account', { operation: 'delete' })])).toBeUndefined();
  });

  it('give an account the update of the contacts’ batch size', () => {
    expect(accountUpdateOf({ batchSize: 50 })).toMatchObject({
      objectApiName: 'Account',
      operation: 'update',
      batchSize: 50,
    });
  });
});

describe('noteAccountsWritten', () => {
  it('keeps what each write of an account carried, a person told by its last name, and no refused one', () => {
    const links = new SyncRunLinks();
    noteAccountsWritten(
      { objectApiName: 'Account', operation: 'upsert' },
      [{ LastName: 'Lovelace' }, { Name: 'Acme' }, { LastName: 'Refused' }],
      [
        { success: true, id: 'a1', created: true },
        { success: true, id: 'a2', created: false },
        { success: false, id: 'a3' },
      ],
      links,
    );

    expect(links.accountWritten('a1')).toEqual(written());
    expect(links.accountWritten('a2')).toMatchObject({ created: false, person: false });
    expect(links.accountWritten('a3')).toBeUndefined();
  });

  it('keeps nothing of another object, nor of a delete', () => {
    const links = new SyncRunLinks();
    const done = [{ success: true, id: 'a1' }];
    noteAccountsWritten({ objectApiName: 'Lead', operation: 'insert' }, [{}], done, links);
    noteAccountsWritten({ objectApiName: 'Account', operation: 'delete' }, [{}], done, links);

    expect(links.accountWritten('a1')).toBeUndefined();
  });
});

describe('mayHoldPersonContacts', () => {
  it('asks the source only of contacts that do not say, and have an account', async () => {
    const asked = vi.fn(async () => true);

    expect(await mayHoldPersonContacts([ada()], asked)).toBe(true);
    expect(await mayHoldPersonContacts([ada({ IsPersonAccount: false })], asked)).toBe(false);
    expect(await mayHoldPersonContacts([{ Id: ADA_CONTACT }], asked)).toBe(false);
    expect(asked).not.toHaveBeenCalled();
    expect(await mayHoldPersonContacts([{ Id: ADA_CONTACT, AccountId: ADA }], asked)).toBe(true);
    expect(asked).toHaveBeenCalledTimes(1);
  });
});

describe('personContactsOf', () => {
  it('ties the contact to the one the target holds with the copy of its account', async () => {
    const org = new PersonAccountOrg();
    const copy = org.hold('Account', { LastName: 'Lovelace' });
    const links = new SyncRunLinks();
    links.noteWritten(ADA, copy);
    links.noteAccountWritten(copy, written());

    const found = await met([ada(), ada({ Id: 'c9', AccountId: null, IsPersonAccount: false })], {
      links,
      query: org.query,
    });

    expect(found).toEqual({
      ties: [
        {
          at: 0,
          contactId: org.held.get(copy)?.PersonContactId,
          accountId: copy,
          written: written(),
        },
      ],
      held: [],
      untold: [],
    });
  });

  it('reads two hundred accounts a statement', async () => {
    const asked: string[] = [];
    const rows = Array.from({ length: PERSON_CONTACT_READS_PER_STATEMENT + 1 }, (_, n) =>
      ada({ Id: `c${n}`, AccountId: `001${String(n).padStart(12, '0')}AAA` }),
    );

    const found = await met(rows, {
      query: async (soql) => {
        asked.push(soql);
        return [];
      },
    });

    expect(asked).toHaveLength(2);
    expect(found.held).toHaveLength(rows.length);
  });

  it('holds back one whose account the target does not hold, and says to add Account', async () => {
    const { ties, held } = await met([ada()], { query: new PersonAccountOrg().query });

    expect(ties).toEqual([]);
    expect(held[0].why.say(1)).toBe(
      'PERSON_ACCOUNT_NOT_WRITTEN: 1 Contact record held back, not sent: it is the contact of a ' +
        'person account, which the platform writes with its account, and the target holds no such ' +
        'account. Add Account to the objects of the Sync, with a filter that reads those accounts: ' +
        'the contacts come with them.',
    );
    expect(held[0].why.say(2)).toContain('2 Contact records held back');
  });

  it('holds back one whose account this run could not write, and sends to its lines', async () => {
    const links = new SyncRunLinks();
    links.noteRefused(ADA, 'Account');

    const { held } = await met([ada()], { links, query: new PersonAccountOrg().query });

    expect(held[0].why.say(1)).toContain('The lines of Account say why');
  });

  it('holds back one whose account could not be read, in the target’s words', async () => {
    const refused = async (): Promise<never> => {
      throw new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.');
    };

    const { held } = await met([ada()], { query: refused });

    expect(held[0].why.say(1)).toMatch(
      /^PERSON_CONTACT_NOT_LOOKED_UP: .*REQUEST_LIMIT_EXCEEDED.*Run the Sync again\.$/,
    );
  });

  it('finds an updated one by the key the write matches on, of a single contact', async () => {
    const org = new PersonAccountOrg();
    const held = org.hold('Account', { LastName: 'Lovelace', Key__pc: 'k-2' });
    const config = objectConfig('Contact', { operation: 'upsert', externalIdField: 'Key__c' });

    const { ties } = await met([ada()], { config, query: org.query });
    expect(ties).toEqual([
      { at: 0, contactId: org.held.get(held)?.PersonContactId, accountId: held },
    ]);

    // Two of them: which is hers is not known.
    org.hold('Account', { LastName: 'Byron', Key__pc: 'K-2' });
    const twice = await met([ada()], { config, query: org.query });
    expect(twice.ties).toEqual([]);
    expect(twice.held).toHaveLength(1);
  });

  it('sends as any contact one whose account the target took as a business one', async () => {
    const org = new PersonAccountOrg();
    org.hold('Account', { Name: 'Lovelace' }, ADA);

    expect(await met([ada()], { query: org.query })).toEqual({ ties: [], held: [], untold: [] });
  });

  it('tells one the source does not say of by the target’s account, when it is its only contact', async () => {
    const org = new PersonAccountOrg();
    org.hold('Account', { LastName: 'Lovelace' }, ADA);
    const unsaid = ada();
    delete unsaid.IsPersonAccount;

    expect((await met([unsaid], { query: org.query })).ties).toHaveLength(1);
    const two = await met([unsaid, { ...unsaid, Id: 'c2' }], { query: org.query });
    expect(two).toEqual({ ties: [], held: [], untold: [] });
    const none = { sourceHasPersonAccounts: async () => false, query: org.query };
    expect((await met([unsaid], none)).ties).toEqual([]);
  });

  it('stands, in a simulation, for the contact of an account the run would write', async () => {
    const asked = vi.fn(async () => []);
    const links = new SyncRunLinks();
    links.noteWritten(ADA, ADA);
    links.noteAccountWritten(ADA, written());

    const { ties } = await met([ada()], { links, query: asked, simulated: true });

    expect(ties).toEqual([{ at: 0, contactId: ADA_CONTACT, accountId: ADA, written: written() }]);
    expect(asked).not.toHaveBeenCalled();
  });

  it('leaves one a delete reads, unless the target holds it as a contact of its own', async () => {
    const org = new PersonAccountOrg();
    org.hold('Contact', { LastName: 'Lovelace' }, ADA_CONTACT);
    const config = objectConfig('Contact', { operation: 'delete' });

    expect((await met([ada()], { config, query: org.query })).ties).toEqual([]);
    const { ties } = await met([ada()], { config, query: new PersonAccountOrg().query });
    expect(ties.map(({ at }) => at)).toEqual([0]);
  });
});

describe('accountsGiven', () => {
  const target = new PersonAccountOrg().writeFields('Account');
  const tie = (over: Partial<PersonContactTie> = {}): PersonContactTie => ({
    at: 0,
    contactId: 'c1',
    accountId: 'a1',
    written: written({ fields: new Set(['LastName', 'PersonEmail']) }),
    ...over,
  });
  const given = (
    source: OrgRow,
    over: Partial<Parameters<typeof accountsGiven>[0]> = {},
  ): ReturnType<typeof accountsGiven> =>
    accountsGiven({
      config: objectConfig('Contact'),
      ties: [tie()],
      rowAt: () => ({ source, record: source }),
      target,
      ...over,
    });

  it('gives an account it created what its write did not carry, by the account’s names', async () => {
    const { given: rows, kept } = await given(ada({ Notes__c: null, Unknown__c: 'x' }));

    expect(kept).toBe(0);
    expect(rows.map(({ record }) => record)).toEqual([
      { Id: 'a1', Level__pc: 'Gold', Key__pc: 'K-2' },
    ]);
    expect(rows[0].source).toMatchObject({
      Id: ADA,
      PersonContactId: ADA_CONTACT,
      Level__pc: 'Gold',
    });
  });

  it('writes over no account an insert found in the target, and over one an update did, empty fields too', async () => {
    const found = [tie({ written: undefined })];
    expect(await given(ada(), { ties: found })).toEqual({ given: [], kept: 1 });

    const { given: rows } = await given(ada({ Notes__c: null }), {
      ties: found,
      config: objectConfig('Contact', { operation: 'update' }),
    });
    expect(rows[0].record).toMatchObject({ PersonEmail: 'ada@example.com', Notes__pc: null });
  });

  it('leaves such an account the values it holds, and one that lacks nothing alone', async () => {
    const org = new PersonAccountOrg();
    const [grace, ...others] = ['Hopper', 'Turing'].map((LastName) =>
      org.hold('Account', { LastName, Level__pc: 'Silver' }),
    );
    org.held.set(grace, { ...org.held.get(grace), object: 'Account', Level__pc: null });
    const rows = [grace, ...others].map((accountId) => ({
      tie: tie({ accountId, written: undefined, earlier: true }),
      record: { Id: accountId, Level__pc: 'Gold', LastName: 'Lovelace' },
      source: {},
    }));
    // One this run created goes as it is, and is not read.
    const own = { tie: tie(), record: { Id: 'a1', Level__pc: 'Gold' }, source: {} };

    const left = await accountsStillWithout([own, ...rows], org.query);

    expect(left.map(({ record }) => record)).toEqual([
      own.record,
      { Id: grace, Level__pc: 'Gold' },
    ]);
    expect(org.asked).toEqual([
      `SELECT Id, Level__pc, LastName FROM Account WHERE Id IN ('${grace}', '${others[0]}')`,
    ]);
    expect(await accountsStillWithout([own], undefined)).toEqual([own]);
    await expect(accountsStillWithout(rows, undefined)).rejects.toThrow('cannot be read');
  });

  it('takes an unticked box for empty, and gives no currency by itself', async () => {
    const row = {
      tie: tie({ written: undefined, earlier: true }),
      record: { Id: 'a1', Vip__pc: true, Income__pc: 5, CurrencyIsoCode: 'EUR' },
      source: {},
    };
    const holding = (over: OrgRow) => async () => [
      { Id: 'a1', Vip__pc: false, Income__pc: 9, ...over },
    ];

    const [left] = await accountsStillWithout([row], holding({}));
    expect(left.record).toEqual({ Id: 'a1', Vip__pc: true, CurrencyIsoCode: 'EUR' });
    expect(await accountsStillWithout([row], holding({ Vip__pc: true }))).toEqual([]);
  });

  it('leaves what someone gave an account of an earlier run since it was read, and that account alone', () => {
    const of = (id: string, earlier?: true) => ({
      tie: tie({ accountId: id, written: undefined, ...(earlier ? { earlier } : {}) }),
      record: { Id: id },
      source: {},
    });
    const { leaves, none } = filledSince([of('a1', true), of('a2')]);
    const row = { Id: 'a1', Level__pc: 'Gold', Vip__pc: true, CurrencyIsoCode: 'EUR' };

    expect(leaves(row, { Id: 'a1', Level__pc: null, Vip__pc: false })).toEqual([]);
    expect(leaves(row, { Id: 'a1', Level__pc: 'Silver', Vip__pc: false })).toEqual(['Level__pc']);
    // What a call of the run wrote before its answer was lost is no one else's.
    expect(leaves(row, { Id: 'a1', Level__pc: 'Gold', Vip__pc: false })).toEqual([]);
    expect(none('a1')).toBe(false);
    // Nothing left to give: no currency goes by itself.
    expect(
      leaves({ Id: 'a1', Level__pc: 'Gold', CurrencyIsoCode: 'EUR' }, { Level__pc: 'S' }),
    ).toEqual(['Level__pc', 'CurrencyIsoCode']);
    expect(none('a1')).toBe(true);
    // One this run wrote takes what its contact holds, as any row of the run.
    expect(leaves({ ...row, Id: 'a2' }, { Id: 'a2', Level__pc: 'Silver' })).toEqual([]);
    expect(none('a2')).toBe(false);
  });

  it('gives none the configuration leaves out of the account, maps elsewhere or matches it on', async () => {
    const account = objectConfig('Account', {
      operation: 'upsert',
      externalIdField: 'Key__pc',
      excludedFields: ['Level__pc'],
    });

    expect((await given(ada(), { account })).given).toEqual([]);
  });

  it('gives an amount with the currency it is in, and never a currency by itself', async () => {
    const priced = {
      creatable: new Set(['Budget__pc', 'CurrencyIsoCode']),
      updatable: new Set(['Budget__pc', 'CurrencyIsoCode']),
    };
    const row = { Id: ADA_CONTACT, AccountId: ADA, CurrencyIsoCode: 'EUR' };

    expect((await given({ ...row, Budget__c: 12 }, { target: priced })).given[0].record).toEqual({
      Id: 'a1',
      Budget__pc: 12,
      CurrencyIsoCode: 'EUR',
    });
    expect((await given(row, { target: priced })).given).toEqual([]);
  });

  it('writes what the account’s rule makes of a value, drops a text that may name someone, and keeps the contact’s own rule', async () => {
    const read = ada({ Notes__c: 'Ada called', Mentor__c: null });
    const sent = { ...read, Key__c: 'set by a rule' };

    const { given: rows } = await given(read, {
      config: objectConfig('Contact', {
        transformRules: [{ field: 'Key__c', type: 'constant', config: {} }] as never,
      }),
      rowAt: () => ({ source: read, record: sent }),
      asRead: () => read,
      anonymize: async (accounts) => {
        for (const one of accounts) {
          if ('Level__pc' in one) one.Level__pc = 'masked';
          if ('Key__pc' in one) one.Key__pc = 'masked';
        }
        return accounts.map(() => new Set(['Notes__pc']));
      },
    });

    expect(rows[0].record).toEqual({ Id: 'a1', Level__pc: 'masked', Key__pc: 'set by a rule' });
  });
});

describe('deletedWithTheirAccount', () => {
  it('leaves out the contacts of person accounts, and says where they go', async () => {
    const org = new PersonAccountOrg();
    const account = org.hold('Account', { LastName: 'Lovelace' });
    const contact = String(org.held.get(account)?.PersonContactId);
    const plain = org.hold('Contact', { LastName: 'Bolt' });

    expect(await deletedWithTheirAccount([contact, plain], org.query)).toEqual({
      ids: [plain],
      note: expect.stringMatching(/^1 contact\(s\) deleted in the source not deleted here/),
    });
    expect(await deletedWithTheirAccount([plain], org.query)).toEqual({ ids: [plain] });
  });
});

describe('what a run says of them', () => {
  const result = {
    objectApiName: 'Contact',
    operation: 'insert' as const,
    processed: 1,
    success: 1,
    failed: 0,
    skipped: 1,
    conflictCount: 0,
    errors: [],
  };

  it('counts them skipped, neither written nor failed', () => {
    const said = { records: 70, given: 2 };
    expect(withPersonContacts(result, said)).toEqual({
      ...result,
      skipped: 71,
      personContacts: said,
    });
    expect(withPersonContacts(result, undefined)).toBe(result);
    expect(withPersonContacts(result, { records: 0, given: 0 })).toBe(result);
  });

  it('says how many were linked, given, kept and refused', () => {
    expect(personContactsLines(result)).toEqual([]);
    const lines = personContactsLines({
      operation: 'insert',
      personContacts: {
        records: 70,
        given: 2,
        kept: 1,
        without: { records: 1, fields: ['Level__pc'] },
        refusal: 'FIELD_INTEGRITY_EXCEPTION: no',
      },
    });

    expect(lines[0]).toMatch(/^70 record\(s\) written by the platform with their person account/);
    expect(lines[1]).toMatch(/^1 of the accounts was in the target before/);
    expect(lines[2]).toContain('given without Level__pc');
    expect(lines[3]).toContain('FIELD_INTEGRITY_EXCEPTION: no');
    expect(
      personContactsLines({
        operation: 'insert',
        personContacts: { records: 70, given: 2, notReached: 1 },
      })[1],
    ).toBe(
      '1 of the accounts was not given the fields of its contact: the run was stopped first, and ' +
        'the next run gives them.',
    );
    const [left] = personContactsLines({
      operation: 'delete',
      personContacts: { records: 3, given: 0 },
    });
    expect(left).toMatch(/^3 record\(s\) left as they are/);
  });

  it('says of a simulation what would be, and the fields', () => {
    const contact = objectConfig('Contact');
    expect(personContactsNotes(contact, { records: 0, given: 0 }, [])).toEqual([]);
    const notes = personContactsNotes(contact, { records: 2, given: 1 }, ['Level__pc']);
    expect(notes[0]).toContain('would be linked to the contact the target holds');
    expect(notes[1]).toBe(
      '1 of the accounts would be given what its contact holds and its own write does not carry ' +
        '(Level__pc).',
    );
  });

  it('says them under the gate, and nothing of a run that has none', () => {
    expect(personContactsCheckLines({})).toEqual([]);
    expect(
      personContactsCheckLines({ personContactsLinked: 70, personAccountsUpdated: 12 }),
    ).toHaveLength(2);
  });
});

describe('personContactsAtTheGate', () => {
  const target = new PersonAccountOrg().writeFields('Account');
  const count = (
    over: Partial<Parameters<typeof personContactsAtTheGate>[0]> = {},
  ): ReturnType<typeof personContactsAtTheGate> =>
    personContactsAtTheGate({
      contact: objectConfig('Contact'),
      account: objectConfig('Account'),
      target,
      persons: 70,
      copied: async () => 0,
      wholeAccounts: true,
      sourceFields: async (object) =>
        object === 'Contact' ? ['Id', 'LastName', 'Level__c'] : ['Id', 'LastName', 'Level__pc'],
      ...over,
    });

  it('counts those linked, less those an earlier run copied, their accounts carrying all they hold', async () => {
    expect(await count()).toEqual({ linked: 70, updated: 0 });
    expect(await count({ copied: async () => 20 })).toEqual({ linked: 50, updated: 0 });
    expect(await count({ copied: async () => 70 })).toBeUndefined();
  });

  it('counts their accounts where the source’s user reads a field of the contact alone', async () => {
    const sourceFields = async (object: string): Promise<string[]> =>
      object === 'Contact' ? ['LastName', 'Level__c'] : ['LastName'];

    expect(await count({ sourceFields })).toEqual({ linked: 70, updated: 70 });
    // Left out of the contact, it is given to no account.
    const contact = objectConfig('Contact', { excludedFields: ['Level__c'] });
    expect(await count({ sourceFields, contact })).toEqual({ linked: 70, updated: 0 });
  });

  it('counts every account an update or an upsert reaches by its contact alone', async () => {
    const contact = objectConfig('Contact', { operation: 'upsert', externalIdField: 'Key__c' });

    expect(await count({ contact, account: undefined })).toEqual({ linked: 70, updated: 70 });
    expect(await count({ contact, wholeAccounts: false })).toEqual({ linked: 70, updated: 70 });
    expect(await count({ contact })).toEqual({ linked: 70, updated: 0 });
    // An insert writes over no account it did not create.
    expect(await count({ account: undefined })).toEqual({ linked: 70, updated: 0 });
  });

  it('counts none in a target without person accounts', async () => {
    const without = new PersonAccountOrg(false).writeFields('Account');
    expect(await count({ target: without })).toBeUndefined();
    expect(await count({ target: undefined })).toBeUndefined();
    expect(await count({ persons: 0 })).toBeUndefined();
  });
});
