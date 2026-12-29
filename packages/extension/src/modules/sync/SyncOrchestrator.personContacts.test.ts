import { describe, it, expect } from 'vitest';
import type {
  SyncConfig,
  SyncExecutionResult,
  SyncObjectConfig,
  SyncObjectResult,
  SyncWriteCheck,
} from '@sandforge/shared';
import {
  NOT_A_PERSON_ACCOUNT,
  PersonAccountOrg,
  type OrgRow,
} from '../../test/personAccountOrg.js';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { DataSync } from './DataSync.js';
import type { SyncCountedWrite, SyncWriteGate } from './SyncRunGate.js';
import type { SyncCreationRecorder } from './SyncRunCreations.js';
import type { SyncIdMapStore } from './SyncIdMap.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { ConflictResolver } from './ConflictResolver.js';
import type { SyncDeltaReads, SyncDeltaState, SyncDeltaStore } from './SyncDelta.js';

/*
 * A Sync of accounts and contacts between two orgs with person accounts. Run
 * for real, the contact of each person account was sent as a contact of its
 * own beside the one the platform writes with the account, and refused:
 * "Cannot select a person account", 70 of 3,549. Every such run ended
 * partial, and the cases of those people were held back or written without
 * their contact. The target here answers as that org did.
 */

const ACME = '001000000000001AAA';
/** Ada, a person account, and her contact. */
const ADA = '001000000000002AAA';
const ADA_CONTACT = '003000000000002AAA';
/** Bob, a contact of Acme. */
const BOB = '003000000000001AAA';

const account = (over: OrgRow = {}): OrgRow => ({
  Id: ADA,
  Name: 'Ada Lovelace',
  LastName: 'Lovelace',
  FirstName: 'Ada',
  Phone: null,
  Industry: null,
  Number__c: 'A-2',
  Primary_Contact__c: null,
  PersonEmail: 'ada@example.com',
  Level__pc: 'Gold',
  Notes__pc: null,
  Key__pc: 'K-2',
  Mentor__pc: null,
  IsPersonAccount: true,
  PersonContactId: ADA_CONTACT,
  ...over,
});
const contact = (over: OrgRow = {}): OrgRow => ({
  Id: ADA_CONTACT,
  LastName: 'Lovelace',
  FirstName: 'Ada',
  Phone: null,
  Email: 'ada@example.com',
  Level__c: 'Gold',
  Notes__c: null,
  Key__c: 'K-2',
  Mentor__c: null,
  AccountId: ADA,
  ReportsToId: null,
  IsPersonAccount: true,
  ...over,
});

/** An account of the source as a run writes it: without what only the platform sets. */
function asWritten(record: OrgRow): OrgRow {
  const set = ['Id', 'IsPersonAccount', 'PersonContactId', 'Name'];
  return Object.fromEntries(Object.entries(record).filter(([name]) => !set.includes(name)));
}

/** Acme and Bob its contact, Ada a person account and her contact. */
function people(): Record<string, OrgRow[]> {
  return {
    Account: [
      { Id: ACME, Name: 'Acme', Number__c: 'A-1', IsPersonAccount: false, PersonContactId: null },
      account(),
    ],
    Contact: [
      {
        Id: BOB,
        LastName: 'Bolt',
        Key__c: 'K-1',
        AccountId: ACME,
        ReportsToId: ADA_CONTACT,
        IsPersonAccount: false,
      },
      contact(),
    ],
  };
}

function objectConfig(
  objectApiName: string,
  insertOrder: number,
  over: Partial<SyncObjectConfig> = {},
): SyncObjectConfig {
  return {
    objectApiName,
    operation: 'insert',
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 200,
    insertOrder,
    ...over,
  };
}

function configOf(objects: SyncObjectConfig[], over: Partial<SyncConfig> = {}): SyncConfig {
  return {
    id: 'config-people',
    name: 'People',
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    objects,
    conflictStrategy: 'source_wins',
    enableRollback: false,
    keepContactPoints: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...over,
  };
}

const ACCOUNTS_AND_CONTACTS = [objectConfig('Account', 0), objectConfig('Contact', 1)];

function orchestrator(
  target: PersonAccountOrg,
  rows: Record<string, OrgRow[]>,
  extra: Partial<SyncOrchestratorDeps> = {},
): SyncOrchestrator {
  const describeTargetFields = async (object: string) => target.writeFields(object);
  const personsOf = (object: string): OrgRow[] =>
    (rows[object] ?? []).filter((row) => row.IsPersonAccount === true);
  return new SyncOrchestrator({
    dataSync: new DataSync({
      insert: (object, records) => target.insert(object, records),
      update: (object, records) => target.update(object, records),
      upsert: (object, key, records) => target.upsert(object, key, records),
      delete: (object, ids) => target.delete(object, ids),
      describeTargetFields,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, config) =>
      (rows[config.objectApiName] ?? []).map((row) => ({ ...row })),
    queryTarget: async () => [],
    queryTargetRows: (soql) => target.query(soql),
    describeTargetFields,
    countSource: async (_org, config) => rows[config.objectApiName]?.length ?? 0,
    countPersonAccounts: async (config) => personsOf(config.objectApiName).length,
    readSourceIds: async (config) =>
      (config.where?.includes('IsPersonAccount = true')
        ? personsOf(config.objectApiName)
        : (rows[config.objectApiName] ?? [])
      ).map((row) => String(row.Id)),
    findInTarget: async (_org, config, field, keys) => {
      const held = new Map<string, number>();
      for (const key of keys) {
        const count = target
          .all(config.objectApiName)
          .filter((row) => String(row[field]).slice(0, 15) === String(key).slice(0, 15)).length;
        if (count > 0) held.set(String(key).toLowerCase(), count);
      }
      return held;
    },
    ...extra,
  });
}

const resultOf = (run: SyncExecutionResult, object: string): SyncObjectResult => {
  const result = run.objectResults.find((one) => one.objectApiName === object);
  if (!result) throw new Error(`no result of ${object}`);
  return result;
};

/** The contact the target wrote with Ada's account. */
const adaThere = (target: PersonAccountOrg): string =>
  String(target.one('Account', 'LastName', 'Lovelace').PersonContactId);

/** A gate that lets the run write, and keeps what it was handed to count. */
function countingGate() {
  const counted: SyncCountedWrite[] = [];
  const check = (write: SyncCountedWrite): SyncWriteCheck => {
    const rows = [
      ...write.objects,
      ...(write.personAccountsUpdated
        ? [{ objectApiName: 'Account', rows: write.personAccountsUpdated.rows }]
        : []),
    ];
    const objects = [...new Set(rows.map(({ objectApiName }) => objectApiName))]
      .map((objectApiName) => ({
        objectApiName,
        rows: rows
          .filter((one) => one.objectApiName === objectApiName)
          .reduce((sum, one) => sum + one.rows, 0),
      }))
      .filter((object) => object.rows > 0);
    return {
      objects,
      total: objects.reduce((sum, object) => sum + object.rows, 0),
      alreadyCopied: write.alreadyCopied,
      ...(write.personContactsLinked !== undefined
        ? { personContactsLinked: write.personContactsLinked }
        : {}),
      ...(write.personAccountsUpdated !== undefined
        ? { personAccountsUpdated: write.personAccountsUpdated.rows }
        : {}),
      storage: { verdict: 'fits', estimateMB: 0 },
      emails: [],
      verdict: 'writes',
    };
  };
  const gate: SyncWriteGate = {
    measure: async (write) => {
      counted.push(write);
      return check(write);
    },
    hold: async (write) => {
      counted.push(write);
      return { check: check(write), answer: { go: true, asked: false } };
    },
  };
  return { counted, gate };
}

/** What a run keeps of what it created, and the copies it names. */
function memoryRecorder() {
  const created: Record<string, string[]> = {};
  const copies = new Map<string, string>();
  const recorder: SyncCreationRecorder = {
    runId: 'run-1',
    note: (objectApiName, ids) => {
      (created[objectApiName] ??= []).push(...ids);
    },
    copies: (_object, pairs) => {
      for (const [source, held] of pairs) copies.set(source, held);
    },
    flush: async () => undefined,
  };
  return { created, copies, recorder };
}

/** The pairs of source and target records a saved configuration keeps, in memory. */
function memoryPairs(): SyncIdMapStore & {
  pairs: Map<string, { target: string; linked: boolean }>;
} {
  const pairs = new Map<string, { target: string; linked: boolean }>();
  return {
    pairs,
    load: async () =>
      new Map([...pairs].map(([source, { target }]) => [source.slice(0, 15), target])),
    linked: async () =>
      new Set([...pairs].filter(([, { linked }]) => linked).map(([source]) => source.slice(0, 15))),
    record: async (_config, _orgs, _object, kept, linked) => {
      for (const [source, target] of kept) pairs.set(source, { target, linked: linked === true });
    },
  };
}

describe('SyncOrchestrator — the contact of a person account', () => {
  it('is never sent, is tied to the one the platform wrote, and the run succeeds', async () => {
    const target = new PersonAccountOrg();
    const { created, copies, recorder } = memoryRecorder();

    const run = await orchestrator(target, people(), { creations: recorder }).execute(
      configOf(ACCOUNTS_AND_CONTACTS),
    );

    expect(target.sentOf('insert', 'Contact').map((row) => row.LastName)).toEqual(['Bolt']);
    expect(target.all('Contact')).toHaveLength(2);
    const contacts = resultOf(run, 'Contact');
    expect(contacts).toMatchObject({ processed: 1, success: 1, failed: 0, skipped: 1, errors: [] });
    expect(contacts.personContacts).toEqual({ records: 1, given: 0 });
    expect(run.status).toBe('success');
    // A contact that reports to her names the one the target holds.
    expect(target.one('Contact', 'LastName', 'Bolt').ReportsToId).toBe(adaThere(target));
    // The removal of the run deletes her account, never her contact by itself.
    expect(created.Contact).toEqual([target.one('Contact', 'LastName', 'Bolt').Id]);
    // And its verification knows which contact stands for hers.
    expect(copies.get(ADA_CONTACT)).toBe(adaThere(target));
    for (const object of ['Contact', 'Account']) {
      const taken = await target.delete(object, created[object]);
      expect(taken.flatMap(({ errors }) => errors)).toEqual([]);
    }
    expect(target.held.size).toBe(0);
  });

  it('keeps the link of a case, a task, a role, a relation and an object of the customer’s', async () => {
    const target = new PersonAccountOrg();
    const deal = '006000000000001AAA';
    const rows = {
      ...people(),
      Opportunity: [{ Id: deal, Name: 'Engine', AccountId: ACME }],
      Case: [{ Id: '500000000000001AAA', Subject: 'Notes', ContactId: ADA_CONTACT }],
      Task: [{ Id: '00T000000000001AAA', Subject: 'Call', WhoId: ADA_CONTACT }],
      Visit__c: [{ Id: 'a01000000000001AAA', Name: 'V-1', Guest__c: ADA_CONTACT }],
      OpportunityContactRole: [
        {
          Id: '00K000000000001AAA',
          OpportunityId: deal,
          ContactId: ADA_CONTACT,
          Role: 'Influencer',
        },
      ],
      AccountContactRelation: [
        {
          Id: '07k000000000001AAA',
          AccountId: ACME,
          ContactId: ADA_CONTACT,
          IsDirect: false,
          Roles: 'Adviser',
        },
      ],
    };

    const run = await orchestrator(target, rows).execute(
      configOf(Object.keys(rows).map((name, at) => objectConfig(name, at))),
    );

    const ada = adaThere(target);
    expect(target.all('Case')).toMatchObject([{ ContactId: ada }]);
    expect(target.all('Task')).toMatchObject([{ WhoId: ada }]);
    expect(target.all('Visit__c')).toMatchObject([{ Guest__c: ada }]);
    expect(target.all('OpportunityContactRole')).toMatchObject([
      { ContactId: ada, Role: 'Influencer' },
    ]);
    expect(target.all('AccountContactRelation')).toMatchObject([
      { ContactId: ada, Roles: 'Adviser' },
    ]);
    expect(run.status).toBe('success');
  });

  it('is tied in a Sync of contacts alone, to the contact of the account the target holds, whose fields stay', async () => {
    const target = new PersonAccountOrg();
    const ada = asWritten(account());
    // Two sandboxes of one production: the account has the same id in both.
    target.hold('Account', { ...ada, Level__pc: 'Silver' }, ADA);
    target.hold('Account', { Name: 'Acme' }, ACME);

    const run = await orchestrator(target, people()).execute(
      configOf([objectConfig('Contact', 0)]),
    );

    expect(target.sentOf('insert', 'Contact')).toHaveLength(1);
    expect(target.sentOf('update', 'Account')).toEqual([]);
    expect(target.one('Account', 'LastName', 'Lovelace').Level__pc).toBe('Silver');
    const contacts = resultOf(run, 'Contact');
    expect(contacts.failed).toBe(0);
    expect(contacts.personContacts).toEqual({ records: 1, given: 0, kept: 1 });
    expect(target.one('Contact', 'LastName', 'Bolt').ReportsToId).toBe(adaThere(target));
    expect(run.status).toBe('success');
  });

  it('is held back, with the way out, where the target holds no such account, and what hangs from it says why', async () => {
    const target = new PersonAccountOrg();
    target.hold('Account', { Name: 'Acme' }, ACME);
    const rows = {
      Contact: people().Contact.map((row) => ({ ...row, ReportsToId: null })),
      Case: [{ Id: '500000000000001AAA', Subject: 'Notes', ContactId: ADA_CONTACT }],
    };

    const run = await orchestrator(target, rows).execute(
      configOf([objectConfig('Contact', 0), objectConfig('Case', 1)]),
    );

    expect(target.sentOf('insert', 'Contact').map((row) => row.LastName)).toEqual(['Bolt']);
    const contacts = resultOf(run, 'Contact');
    expect(contacts).toMatchObject({ success: 1, failed: 1 });
    expect(contacts.errors.join('\n')).toMatch(
      /^PERSON_ACCOUNT_NOT_WRITTEN: 1 Contact record held back, not sent: .*add Account to the/i,
    );
    expect(resultOf(run, 'Case').errors.join('\n')).toContain(
      'PARENT_REFUSED: 1 Case record held back, not sent: the Contact record their ContactId names',
    );
    expect(run.status).toBe('partial');
  });

  it('is not tied where the run’s own write of its account was refused', async () => {
    const target = new PersonAccountOrg();
    const insert = target.insert;
    const refusing = Object.assign(Object.create(target) as PersonAccountOrg, {
      insert: async (object: string, records: OrgRow[]) =>
        object === 'Account'
          ? (
              await Promise.all(
                records.map((record) =>
                  record.LastName
                    ? [{ success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no'] }]
                    : insert(object, [record]),
                ),
              )
            ).flat()
          : insert(object, records),
    });
    const rows = {
      ...people(),
      Case: [{ Id: '500000000000001AAA', Subject: 'Notes', ContactId: ADA_CONTACT }],
    };

    const run = await orchestrator(refusing, rows).execute(
      configOf([...ACCOUNTS_AND_CONTACTS, objectConfig('Case', 2)]),
    );

    const contacts = resultOf(run, 'Contact');
    expect(contacts.personContacts).toBeUndefined();
    expect(contacts.errors.join('\n')).toContain('PERSON_ACCOUNT_NOT_WRITTEN: 1 Contact record');
    expect(contacts.errors.join('\n')).not.toContain(NOT_A_PERSON_ACCOUNT);
    expect(resultOf(run, 'Case').errors.join('\n')).toContain('PARENT_REFUSED: 1 Case record');
  });

  it('is tied whatever the order the configuration lists the two in, a cycle of lookups included', async () => {
    const target = new PersonAccountOrg();
    const rows = people();
    // Acme names Ada its primary contact, and contacts name their accounts.
    rows.Account[0].Primary_Contact__c = ADA_CONTACT;

    const run = await orchestrator(target, rows).execute(
      configOf([objectConfig('Contact', 0), objectConfig('Account', 1)]),
    );

    expect(resultOf(run, 'Contact')).toMatchObject({ failed: 0, personContacts: { records: 1 } });
    expect(target.one('Account', 'Name', 'Acme').Primary_Contact__c).toBe(adaThere(target));
    expect(run.status).toBe('success');
  });

  it('goes in as any contact where the target has no person accounts', async () => {
    const target = new PersonAccountOrg(false);

    const run = await orchestrator(target, people()).execute(configOf(ACCOUNTS_AND_CONTACTS));

    expect(target.sentOf('insert', 'Contact')).toHaveLength(2);
    expect(resultOf(run, 'Contact')).toMatchObject({ success: 2, failed: 0 });
    expect(resultOf(run, 'Contact').personContacts).toBeUndefined();
    expect(target.asked.filter((soql) => soql.includes('PersonContactId'))).toEqual([]);
  });

  it('is told by the target’s own account where the source’s user may not read IsPersonAccount', async () => {
    const target = new PersonAccountOrg();
    const rows = people();
    rows.Contact = rows.Contact.map(({ IsPersonAccount: _, ...row }) => row);

    const run = await orchestrator(target, rows, {
      sourceFields: async () => ({ fields: [{ name: 'LastName' }, { name: 'PersonContactId' }] }),
    }).execute(configOf(ACCOUNTS_AND_CONTACTS));

    expect(target.sentOf('insert', 'Contact').map((row) => row.LastName)).toEqual(['Bolt']);
    expect(resultOf(run, 'Contact')).toMatchObject({ failed: 0, personContacts: { records: 1 } });
    expect(run.status).toBe('success');
  });

  it('asks the target of no contact when the source has no person accounts', async () => {
    const target = new PersonAccountOrg();
    const rows = {
      Account: [{ Id: ACME, Name: 'Acme' }],
      Contact: [{ Id: BOB, LastName: 'Bolt', AccountId: ACME }],
    };

    await orchestrator(target, rows, {
      sourceFields: async () => ({ fields: [{ name: 'Name' }] }),
    }).execute(configOf(ACCOUNTS_AND_CONTACTS));

    expect(target.asked.filter((soql) => soql.includes('PersonContactId'))).toEqual([]);
    expect(target.sentOf('insert', 'Contact')).toHaveLength(1);
  });

  it('is not written twice by the next run of a saved configuration, which leaves it as it is', async () => {
    const target = new PersonAccountOrg();
    const idMap = memoryPairs();
    await orchestrator(target, people(), { idMap }).execute(configOf(ACCOUNTS_AND_CONTACTS));
    const held = target.held.size;

    const again = await orchestrator(target, people(), { idMap }).execute(
      configOf(ACCOUNTS_AND_CONTACTS),
    );

    expect(target.held.size).toBe(held);
    expect(resultOf(again, 'Contact')).toMatchObject({ success: 0, failed: 0, alreadyLinked: 1 });
    expect(again.status).toBe('success');
  });

  it('is left to go with its account when the run deletes contacts', async () => {
    const target = new PersonAccountOrg();
    const ada = asWritten(account());
    target.hold('Account', ada, ADA);

    const run = await orchestrator(target, { Contact: [contact()] }).execute(
      configOf([objectConfig('Contact', 0, { operation: 'delete' })]),
    );

    expect(target.sentOf('delete', 'Contact')).toEqual([]);
    expect(resultOf(run, 'Contact')).toMatchObject({
      failed: 0,
      skipped: 1,
      personContacts: { records: 1, given: 0 },
    });
    expect(run.status).toBe('success');
  });

  it('is held back, and said, when the target would not say which contact its account has', async () => {
    const target = new PersonAccountOrg();

    const run = await orchestrator(target, people(), {
      queryTargetRows: async () => {
        throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
      },
    }).execute(configOf(ACCOUNTS_AND_CONTACTS));

    expect(target.sentOf('insert', 'Contact').map((row) => row.LastName)).toEqual([]);
    expect(resultOf(run, 'Contact').errors.join('\n')).toMatch(
      /PERSON_CONTACT_NOT_LOOKED_UP: 1 Contact record held back, not sent: .*QUERY_TIMEOUT/,
    );
    expect(run.status).toBe('partial');
  });
});

describe('SyncOrchestrator — what the contact of a person account holds and its account does not', () => {
  /** Ada, a person account the target holds under an id of its own. */
  const holdAda = (target: PersonAccountOrg, over: OrgRow = {}): string => {
    return target.hold('Account', asWritten(account(over)));
  };

  it('is written on the account by an upsert on a key its contact holds', async () => {
    const target = new PersonAccountOrg();
    const ada = holdAda(target, { Level__pc: 'Silver', Notes__pc: 'Kept no more' });
    const rows = { Contact: [contact({ Level__c: 'Platinum', Email: 'countess@example.com' })] };
    const { created, recorder } = memoryRecorder();

    const run = await orchestrator(target, rows, { creations: recorder }).execute(
      configOf([objectConfig('Contact', 0, { operation: 'upsert', externalIdField: 'Key__c' })]),
    );

    expect(target.sentOf('upsert', 'Contact')).toEqual([]);
    expect(target.held.get(ada)).toMatchObject({
      Level__pc: 'Platinum',
      PersonEmail: 'countess@example.com',
      Notes__pc: null,
    });
    expect(target.one('Contact', 'Key__c', 'K-2').Level__c).toBe('Platinum');
    expect(resultOf(run, 'Contact')).toMatchObject({
      failed: 0,
      skipped: 1,
      personContacts: { records: 1, given: 1 },
    });
    expect(run.status).toBe('success');
    expect(created).toEqual({});
  });

  it('is written on the account by an update, whose id both orgs share', async () => {
    const target = new PersonAccountOrg();
    const ada = asWritten(account());
    target.hold('Account', ada, ADA);

    await orchestrator(target, { Contact: [contact({ Level__c: 'Platinum' })] }).execute(
      configOf([objectConfig('Contact', 0, { operation: 'update' })]),
    );

    expect(target.sentOf('update', 'Contact')).toEqual([]);
    expect(target.held.get(ADA)?.Level__pc).toBe('Platinum');
  });

  it('is written on an account the run created, when its own write left the field out', async () => {
    const target = new PersonAccountOrg();
    const rows = people();
    // The user who reads the source sees the field on the contact alone.
    rows.Account = rows.Account.map(({ Level__pc: _, ...row }) => row);

    const run = await orchestrator(target, rows).execute(configOf(ACCOUNTS_AND_CONTACTS));

    expect(target.sentOf('update', 'Account')).toEqual([
      { Id: target.one('Account', 'LastName', 'Lovelace').Id, Level__pc: 'Gold' },
    ]);
    expect(resultOf(run, 'Contact').personContacts).toEqual({ records: 1, given: 1 });
  });

  it('is not written where the configuration keeps the field from the account', async () => {
    const target = new PersonAccountOrg();

    await orchestrator(target, people()).execute(
      configOf([
        objectConfig('Account', 0, { excludedFields: ['Level__pc'] }),
        objectConfig('Contact', 1),
      ]),
    );

    expect(target.sentOf('update', 'Account')).toEqual([]);
    expect(target.one('Account', 'LastName', 'Lovelace').Level__pc).toBeUndefined();
  });

  it('names the target’s own record in a lookup of the contact', async () => {
    const target = new PersonAccountOrg();
    const rows = people();
    rows.Account = rows.Account.map(({ Mentor__pc: _, ...row }) => row);
    rows.Contact[1].Mentor__c = BOB;

    const run = await orchestrator(target, rows).execute(configOf(ACCOUNTS_AND_CONTACTS));

    expect(target.one('Account', 'LastName', 'Lovelace').Mentor__pc).toBe(
      target.one('Contact', 'LastName', 'Bolt').Id,
    );
    expect(resultOf(run, 'Contact').personContacts).toEqual({ records: 1, given: 1 });
  });

  it('says what the target answered when it refuses the update, the contact tied all the same', async () => {
    const target = new PersonAccountOrg();
    const ada = holdAda(target);
    const refusing = Object.assign(Object.create(target) as PersonAccountOrg, {
      update: async (_object: string, records: OrgRow[]) =>
        records.map(() => ({ success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no'] })),
    });
    const rows = {
      Contact: [contact({ Level__c: 'Platinum' })],
      Case: [{ Id: '500000000000001AAA', Subject: 'Notes', ContactId: ADA_CONTACT }],
    };

    const run = await orchestrator(refusing, rows).execute(
      configOf([
        objectConfig('Contact', 0, { operation: 'upsert', externalIdField: 'Key__c' }),
        objectConfig('Case', 1),
      ]),
    );

    const said = resultOf(run, 'Contact').personContacts;
    expect(said).toMatchObject({ records: 1, given: 0 });
    expect(said?.refusal).toContain('FIELD_CUSTOM_VALIDATION_EXCEPTION: no');
    expect(target.all('Case')).toMatchObject([
      { ContactId: target.held.get(ada)?.PersonContactId },
    ]);
    expect(run.status).toBe('partial');
  });

  it('goes to the account masked as the account’s, and nothing of the contact in clear', async () => {
    const target = new PersonAccountOrg();
    const rows = people();
    rows.Account = rows.Account.map(
      ({ PersonEmail: _e, Notes__pc: _n, Level__pc: _l, ...row }) => row,
    );
    rows.Contact[1].Notes__c = 'Ada Lovelace asked to be written to at ada@example.com';

    const run = await orchestrator(target, rows, {
      anonymization: { mode: 'everything', salt: async () => ({ salt: 'a salt', source: 'file' }) },
    }).execute(configOf(ACCOUNTS_AND_CONTACTS));

    expect(resultOf(run, 'Contact').personContacts).toEqual({ records: 1, given: 1 });
    const sent = JSON.stringify(target.sent);
    expect(sent).not.toContain('Lovelace');
    expect(sent).not.toContain('ada@example.com');
    const [there] = target.all('Account').filter((row) => row.IsPersonAccount === true);
    expect(there.PersonEmail).toEqual(expect.stringContaining('@'));
    expect(there.Notes__pc).toEqual(expect.any(String));
  });
});

describe('SyncOrchestrator — the names of person accounts, in the texts of other records', () => {
  /** The source as the names of its people are read from it. */
  const namesOf = (rows: Record<string, OrgRow[]>, described: PersonAccountOrg) => ({
    describe: async (object: string) => ({
      fields: described.describe(object).fields.map(({ name }) => ({ name, filterable: true })),
    }),
    query: async (soql: string) => {
      const [, columns, object] = /^SELECT (.+?) FROM (\w+)/.exec(soql) ?? [];
      const named = columns.split(', ');
      const ids = [...soql.matchAll(/'(\w{15,18})'/g)].map(([, id]) => id.slice(0, 15));
      return {
        done: true,
        records: (rows[object] ?? [])
          .filter((row) => ids.length === 0 || ids.includes(String(row.Id).slice(0, 15)))
          .map((row) => Object.fromEntries(named.map((name) => [name, row[name] ?? null]))),
      };
    },
    queryMore: async () => ({ done: true, records: [] }),
  });

  it.each([
    ['with their accounts', ACCOUNTS_AND_CONTACTS],
    ['without their accounts', [objectConfig('Contact', 1)]],
  ])('are replaced in the case that names one, in a Sync of contacts %s', async (_, objects) => {
    const target = new PersonAccountOrg();
    if (objects.length === 1) {
      target.hold('Account', asWritten(account()), ADA);
      target.hold('Account', { Name: 'Acme' }, ACME);
    }
    const rows = {
      ...people(),
      Case: [
        {
          Id: '500000000000001AAA',
          Subject: 'Ada Lovelace called',
          ContactId: ADA_CONTACT,
          AccountId: ADA,
        },
      ],
    };

    const run = await orchestrator(target, rows, {
      anonymization: {
        mode: 'everything',
        salt: async () => ({ salt: 'a salt', source: 'file' }),
        names: namesOf(rows, target),
      },
    }).execute(configOf([...objects, objectConfig('Case', 2)]));

    const [called] = target.all('Case');
    expect(called.Subject).toMatch(/^\S+ .+ called$/);
    expect(called.Subject).not.toMatch(/Ada|Lovelace/);
    expect(called.ContactId).toBe(
      target.all('Account').find((row) => row.IsPersonAccount === true)?.PersonContactId,
    );
    expect(run.status).toBe('success');
  });
});

describe('SyncOrchestrator — the contact of a person account, on a delta configuration', () => {
  /** A saved configuration's watermarks, and a source that says what changed. */
  function delta(extra: { deleted?: OrgRow[]; idsByKey?: Map<string, string[]> } = {}) {
    let state: SyncDeltaState = { version: 1, entries: [] };
    const deltaStore: SyncDeltaStore = {
      load: () => ({ kind: 'stored', state }),
      record: (_id, mark) => {
        const others = state.entries.filter((one) => one.objectApiName !== mark.objectApiName);
        state = { ...state, entries: [...others, mark] };
      },
    };
    const deltaReads: SyncDeltaReads = {
      latestModstamp: async () => '2026-10-13T09:00:00.000Z',
      deletedRows: async () => ({ records: extra.deleted ?? [], truncated: false }),
      heldInSource: async () => new Set(),
      targetIdsByKey: async () => extra.idsByKey ?? new Map(),
    };
    return { deltaStore, deltaReads, marks: () => state.entries.map((one) => one.objectApiName) };
  }
  const byKeys = (): SyncObjectConfig[] => [
    objectConfig('Account', 0, { operation: 'upsert', externalIdField: 'Number__c' }),
    objectConfig('Contact', 1, { operation: 'upsert', externalIdField: 'Key__c' }),
  ];

  it('gives its account what changed on the contact alone, and moves the watermark past it', async () => {
    const target = new PersonAccountOrg();
    const { deltaStore, deltaReads, marks } = delta();
    const config = configOf(byKeys(), { mode: 'delta' });
    await orchestrator(target, people(), { deltaStore, deltaReads }).execute(config);
    expect(marks()).toEqual(['Account', 'Contact']);

    // The account has not moved: its own read returns nothing.
    const moved = { Account: [], Contact: [contact({ Level__c: 'Platinum' })] };
    const run = await orchestrator(target, moved, { deltaStore, deltaReads }).execute(config);

    expect(target.sentOf('upsert', 'Contact').map((row) => row.LastName)).toEqual(['Bolt']);
    expect(target.one('Account', 'LastName', 'Lovelace').Level__pc).toBe('Platinum');
    expect(resultOf(run, 'Contact')).toMatchObject({
      failed: 0,
      personContacts: { records: 1, given: 1 },
      delta: { recorded: '2026-10-13T09:00:00.000Z' },
    });
  });

  it('stays in the target when the source deleted it, and is said to go with its account', async () => {
    const target = new PersonAccountOrg();
    await orchestrator(target, people()).execute(configOf(byKeys()));
    const ada = adaThere(target);
    const bolt = target.one('Contact', 'LastName', 'Bolt').Id;
    const { deltaStore, deltaReads } = delta({
      deleted: [contact(), { Id: BOB, Key__c: 'K-1' }],
      idsByKey: new Map([
        ['k-1', [bolt]],
        ['k-2', [ada]],
      ]),
    });
    const config = configOf([byKeys()[1]], { mode: 'delta', propagateDeletes: true });
    const none = { Contact: [] };
    await orchestrator(target, none, { deltaStore, deltaReads }).execute(config);

    const run = await orchestrator(target, none, { deltaStore, deltaReads }).execute(config);

    expect(target.sentOf('delete', 'Contact')).toEqual([{ Id: bolt }]);
    expect(target.held.has(ada)).toBe(true);
    const contacts = resultOf(run, 'Contact');
    expect(contacts.delta).toMatchObject({ deleted: 1, deleteFailed: 0 });
    expect(contacts.errors.join('\n')).toContain('1 contact(s) deleted in the source not deleted');
    expect(run.status).toBe('success');
  });
});

describe('SyncOrchestrator — the contacts of person accounts, counted', () => {
  it('are out of what the gate counts to write, and said apart', async () => {
    const target = new PersonAccountOrg();
    const { counted, gate } = countingGate();

    await orchestrator(target, people(), { writeGate: gate }).execute(
      configOf(ACCOUNTS_AND_CONTACTS),
    );

    expect(counted[0].personContactsLinked).toBe(1);
    expect(counted[0].personAccountsUpdated).toBeUndefined();
    expect(counted[0].objects).toMatchObject([
      { objectApiName: 'Account', rows: 2, personAccounts: 1 },
      { objectApiName: 'Contact', rows: 1 },
    ]);
    expect(counted[0].objects[1].personAccounts).toBeUndefined();
  });

  it('counts the accounts an upsert of contacts alone updates', async () => {
    const target = new PersonAccountOrg();
    const { counted, gate } = countingGate();

    await orchestrator(target, { Contact: [contact()] }, { writeGate: gate }).execute(
      configOf([objectConfig('Contact', 0, { operation: 'upsert', externalIdField: 'Key__c' })]),
    );

    expect(counted[0].objects).toMatchObject([{ objectApiName: 'Contact', rows: 0 }]);
    expect(counted[0].personContactsLinked).toBe(1);
    expect(counted[0].personAccountsUpdated).toEqual({ rows: 1, batchSize: 200 });
  });

  it('leaves in the count the contacts of an org without person accounts', async () => {
    const target = new PersonAccountOrg(false);
    const { counted, gate } = countingGate();

    await orchestrator(target, people(), { writeGate: gate }).execute(
      configOf(ACCOUNTS_AND_CONTACTS),
    );

    expect(counted[0].personContactsLinked).toBeUndefined();
    expect(counted[0].objects[1]).toMatchObject({ rows: 2, personAccounts: 1 });
  });

  it('counts each once, an earlier run’s tied contact among those left as they are', async () => {
    const target = new PersonAccountOrg();
    const idMap = memoryPairs();
    await orchestrator(target, people(), { idMap }).execute(configOf(ACCOUNTS_AND_CONTACTS));
    const { counted, gate } = countingGate();

    await orchestrator(target, people(), { idMap, writeGate: gate }).execute(
      configOf(ACCOUNTS_AND_CONTACTS),
    );

    expect(counted[0].personContactsLinked).toBeUndefined();
    expect(counted[0].alreadyLinked).toBe(1);
    expect(counted[0].objects.map(({ rows }) => rows)).toEqual([0, 0]);
  });

  it('are said by a dry run as the run says them, and nothing is written', async () => {
    const target = new PersonAccountOrg();
    const { gate } = countingGate();
    const rows = {
      ...people(),
      Case: [{ Id: '500000000000001AAA', Subject: 'Notes', ContactId: ADA_CONTACT }],
    };

    const dry = await orchestrator(target, rows, { writeGate: gate }).simulate(
      configOf([...ACCOUNTS_AND_CONTACTS, objectConfig('Case', 2)]),
    );

    const contacts = dry.objects.find((object) => object.objectApiName === 'Contact');
    expect(contacts).toMatchObject({
      read: 2,
      insert: 1,
      refused: 0,
      skipped: 1,
      personContacts: { records: 1, given: 0 },
    });
    expect(contacts?.notes.join('\n')).toContain(
      'written by the platform with their person account',
    );
    expect(dry.objects.find((object) => object.objectApiName === 'Case')).toMatchObject({
      insert: 1,
      refused: 0,
    });
    expect(dry.writeCheck).toMatchObject({ total: 4, personContactsLinked: 1 });
    expect(dry.writeCheck?.notWritten).toBeUndefined();
    expect(target.sent).toEqual([]);
  });

  it('counts in a dry run the accounts it would update, and the fields', async () => {
    const target = new PersonAccountOrg();
    const ada = asWritten(account());
    target.hold('Account', ada);
    const { gate } = countingGate();

    const dry = await orchestrator(
      target,
      { Contact: [contact({ Level__c: 'Platinum' })] },
      { writeGate: gate },
    ).simulate(
      configOf([objectConfig('Contact', 0, { operation: 'upsert', externalIdField: 'Key__c' })]),
    );

    expect(dry.objects[0]).toMatchObject({
      insert: 0,
      update: 0,
      skipped: 1,
      personContacts: { records: 1, given: 1 },
    });
    expect(dry.objects[0].notes.join('\n')).toContain('Level__pc');
    expect(dry.writeCheck).toMatchObject({
      total: 1,
      objects: [{ objectApiName: 'Account', rows: 1 }],
      personContactsLinked: 1,
      personAccountsUpdated: 1,
    });
    expect(target.sent).toEqual([]);
  });
});
