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
import { PauseGate } from './PauseGate.js';
import { WriteCancelledError } from './WriteCancelledError.js';
import type { SyncCountedWrite, SyncWriteGate } from './SyncRunGate.js';
import type { SyncCreationRecorder } from './SyncRunCreations.js';
import { SyncIdMap, type SyncIdMapStore } from './SyncIdMap.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { ConflictResolver } from './ConflictResolver.js';
import type { SyncDeltaReads, SyncDeltaState, SyncDeltaStore } from './SyncDelta.js';
import { SyncConfigStore } from './SyncConfigStore.js';
import { removeSyncRun } from './SyncRunRemoval.js';
import type { SyncRunKept } from './SyncRunCreations.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';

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

  /** Ada and her contact alone, her level read on her contact only: her account is given it. */
  const adaAlone = (): Record<string, OrgRow[]> => ({
    Account: [account()].map(({ Level__pc: _, ...row }) => row),
    Contact: [contact()],
    Case: [{ Id: '500000000000001AAA', Subject: 'Notes', ContactId: ADA_CONTACT }],
  });
  const levelOf = (target: PersonAccountOrg): unknown =>
    target.one('Account', 'LastName', 'Lovelace').Level__pc;
  /** A user who stops the run once the target answered which contact her account has. */
  function stopped(target: PersonAccountOrg, when: string): Partial<SyncOrchestratorDeps> {
    const controller = new AbortController();
    const pauseGate = new PauseGate();
    return {
      signal: controller.signal,
      pauseGate,
      queryTargetRows: async (soql) => {
        const rows = await target.query(soql);
        if (soql.startsWith('SELECT Id, PersonContactId')) {
          if (when === 'as the target answers') controller.abort();
          else {
            pauseGate.pause();
            setTimeout(() => controller.abort(), 0);
          }
        }
        return rows;
      },
    };
  }
  const STOPS = ['as the target answers', 'while the run is paused'];

  describe.each(STOPS)('a run stopped %s before her account is given it', (when) => {
    it.each([
      ['the last object', ACCOUNTS_AND_CONTACTS],
      ['an object with others after it', [...ACCOUNTS_AND_CONTACTS, objectConfig('Case', 2)]],
    ])('says so, and the next insert gives it, her contact %s', async (_, objects) => {
      const target = new PersonAccountOrg();
      const idMap = keptPairs();

      const first = await orchestrator(target, adaAlone(), {
        idMap,
        ...stopped(target, when),
      }).execute(configOf(objects));

      expect(first).toMatchObject({ status: 'partial', cancelled: true });
      expect(first.error).toContain('before 1 person account was given');
      expect(resultOf(first, 'Contact').personContacts).toEqual({
        records: 1,
        given: 0,
        notReached: 1,
      });
      expect(target.all('Case')).toEqual([]);

      const again = await orchestrator(target, adaAlone(), { idMap }).execute(configOf(objects));

      expect(levelOf(target)).toBe('Gold');
      expect(resultOf(again, 'Contact').personContacts).toEqual({ records: 1, given: 1 });
      expect(target.all('Account')).toHaveLength(1);
      expect(again.status).toBe('success');

      const sent = target.sentOf('update', 'Account').length;
      const third = await orchestrator(target, adaAlone(), { idMap }).execute(configOf(objects));
      expect(target.sentOf('update', 'Account')).toHaveLength(sent);
      expect(resultOf(third, 'Contact').alreadyLinked).toBe(1);
    });

    it('leaves the watermark of the contacts where it was, and the next delta gives it', async () => {
      const target = new PersonAccountOrg();
      const { deltaStore, deltaReads, marks } = delta();
      const config = configOf(
        [
          objectConfig('Account', 0, { operation: 'upsert', externalIdField: 'Number__c' }),
          objectConfig('Contact', 1, { operation: 'upsert', externalIdField: 'Key__c' }),
        ],
        { mode: 'delta' },
      );

      const first = await orchestrator(target, adaAlone(), {
        deltaStore,
        deltaReads,
        ...stopped(target, when),
      }).execute(config);

      expect(first).toMatchObject({ status: 'partial', cancelled: true });
      expect(marks()).toEqual(['Account']);

      const again = await orchestrator(target, adaAlone(), { deltaStore, deltaReads }).execute(
        config,
      );
      expect(levelOf(target)).toBe('Gold');
      expect(marks()).toEqual(['Account', 'Contact']);
      expect(again.status).toBe('success');
    });
  });

  it('is given by the next insert to the accounts a stop left, and not again to the others', async () => {
    const target = new PersonAccountOrg();
    const idMap = keptPairs();
    const GRACE = { Id: '001000000000003AAA', LastName: 'Hopper', Number__c: 'A-3' };
    const rows = adaAlone();
    rows.Account.push({ ...rows.Account[0], ...GRACE, PersonContactId: '003000000000003AAA' });
    rows.Contact.push(
      contact({ Id: '003000000000003AAA', AccountId: GRACE.Id, LastName: 'Hopper', Key__c: 'K-3' }),
    );
    // The first of the two went before the stop.
    const cut = Object.assign(Object.create(target) as PersonAccountOrg, {
      update: async (object: string, records: OrgRow[]) => {
        throw new WriteCancelledError(object, await target.update(object, records.slice(0, 1)));
      },
    });

    const first = await orchestrator(cut, rows, { idMap }).execute(configOf(ACCOUNTS_AND_CONTACTS));

    expect(resultOf(first, 'Contact').personContacts).toEqual({
      records: 2,
      given: 1,
      notReached: 1,
    });
    expect(first).toMatchObject({ status: 'partial', cancelled: true });

    await orchestrator(target, rows, { idMap }).execute(configOf(ACCOUNTS_AND_CONTACTS));

    expect(target.sentOf('update', 'Account')).toEqual([
      { Id: target.one('Account', 'LastName', 'Lovelace').Id, Level__pc: 'Gold' },
      { Id: target.one('Account', 'LastName', 'Hopper').Id, Level__pc: 'Gold' },
    ]);
  });

  it('is given by the next insert when the target refused it to the first', async () => {
    const target = new PersonAccountOrg();
    const idMap = keptPairs();
    const refusing = Object.assign(Object.create(target) as PersonAccountOrg, {
      update: async (_object: string, records: OrgRow[]) =>
        records.map(() => ({ success: false, errors: ['UNABLE_TO_LOCK_ROW: busy'] })),
    });
    const config = configOf(ACCOUNTS_AND_CONTACTS);
    const first = await orchestrator(refusing, adaAlone(), { idMap }).execute(config);
    expect(first.status).toBe('partial');

    const dry = await orchestrator(target, adaAlone(), { idMap }).simulate(config);
    expect(dry.objects[1].personContacts).toEqual({ records: 1, given: 1 });
    expect(dry.objects[1].notes.join('\n')).toContain('Level__pc');

    const again = await orchestrator(target, adaAlone(), { idMap }).execute(config);
    expect(levelOf(target)).toBe('Gold');
    expect(again.status).toBe('success');
  });

  it('is left as someone set it in the target since the run that did not give it', async () => {
    const target = new PersonAccountOrg();
    const idMap = keptPairs();
    const config = configOf(ACCOUNTS_AND_CONTACTS);
    await orchestrator(target, adaAlone(), { idMap, ...stopped(target, STOPS[0]) }).execute(config);
    await target.update('Account', [
      { Id: target.one('Account', 'LastName', 'Lovelace').Id, Level__pc: 'Silver' },
    ]);

    const again = await orchestrator(target, adaAlone(), { idMap }).execute(config);

    expect(levelOf(target)).toBe('Silver');
    expect(resultOf(again, 'Contact').personContacts).toEqual({ records: 1, given: 0 });
    expect(again.status).toBe('success');
  });

  it('is left as someone set it between the read of the account and its update, and not counted given', async () => {
    const target = new PersonAccountOrg();
    const idMap = keptPairs();
    const config = configOf(ACCOUNTS_AND_CONTACTS);
    await orchestrator(target, adaAlone(), { idMap, ...stopped(target, STOPS[0]) }).execute(config);
    const theirs = { Id: target.one('Account', 'LastName', 'Lovelace').Id, Level__pc: 'Silver' };
    const describeTargetFields = async (object: string) => target.writeFields(object);

    const again = await orchestrator(target, adaAlone(), {
      idMap,
      dataSync: new DataSync({
        insert: (object, records) => target.insert(object, records),
        upsert: (object, key, records) => target.upsert(object, key, records),
        delete: (object, ids) => target.delete(object, ids),
        describeTargetFields,
        // As the writer of a run reads what each call writes over, right before it goes.
        update: async (object, records, _size, options) => {
          await target.update(object, [theirs]);
          for (const record of records) {
            const held = target.held.get(String(record.Id)) ?? {};
            for (const field of options?.leaves?.(record, held) ?? []) delete record[field];
          }
          return target.update(object, records);
        },
      }),
    }).execute(config);

    expect(levelOf(target)).toBe('Silver');
    expect(resultOf(again, 'Contact').personContacts).toEqual({ records: 1, given: 0 });
    expect(again.status).toBe('success');
  });

  it('is not given back where the account held it and someone emptied it since', async () => {
    const target = new PersonAccountOrg();
    const idMap = keptPairs();
    // The accounts alone first, her level read on hers.
    await orchestrator(target, people(), { idMap }).execute(configOf([objectConfig('Account', 0)]));
    await target.update('Account', [
      { Id: target.one('Account', 'LastName', 'Lovelace').Id, Level__pc: null },
    ]);
    const held = target.writeFields('Account').fields ?? [];

    const run = await orchestrator(target, people(), {
      idMap,
      sourceFields: async (object) => ({ fields: object === 'Account' ? held : [] }),
    }).execute(configOf(ACCOUNTS_AND_CONTACTS));

    expect(levelOf(target)).toBeNull();
    expect(resultOf(run, 'Contact').personContacts).toEqual({ records: 1, given: 0 });
  });

  it('is tried again by the next insert when what the account holds could not be read', async () => {
    const target = new PersonAccountOrg();
    const idMap = keptPairs();
    const config = configOf(ACCOUNTS_AND_CONTACTS);
    await orchestrator(target, adaAlone(), { idMap, ...stopped(target, STOPS[0]) }).execute(config);

    const unread = await orchestrator(target, adaAlone(), {
      idMap,
      queryTargetRows: async (soql) => {
        if (/^SELECT Id, .*Level__pc.* FROM Account/.test(soql)) {
          throw new Error('QUERY_TIMEOUT: too long');
        }
        return target.query(soql);
      },
    }).execute(config);
    expect(resultOf(unread, 'Contact').personContacts?.refusal).toContain('QUERY_TIMEOUT');
    expect(unread.status).toBe('partial');

    await orchestrator(target, adaAlone(), { idMap }).execute(config);
    expect(levelOf(target)).toBe('Gold');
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
  return {
    deltaStore,
    deltaReads,
    marks: () => state.entries.map((one) => one.objectApiName),
    watermarkOf: (object: string) =>
      state.entries.find((one) => one.objectApiName === object)?.watermark,
  };
}

describe('SyncOrchestrator — the contact of a person account, on a delta configuration', () => {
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

  it('has its change read again by the next run when the target refused it to its account', async () => {
    const target = new PersonAccountOrg();
    const { deltaStore, deltaReads, watermarkOf } = delta();
    const config = configOf(byKeys(), { mode: 'delta' });
    await orchestrator(target, people(), { deltaStore, deltaReads }).execute(config);
    const before = watermarkOf('Contact');

    // Her contact alone changed at ten, and the last change of the object is of noon.
    const extra: Partial<SyncOrchestratorDeps> = {
      deltaStore,
      deltaReads: { ...deltaReads, latestModstamp: async () => '2026-10-13T12:00:00.000Z' },
      querySource: async (_org, { objectApiName }, read) =>
        objectApiName === 'Contact' && (read?.changedSince ?? '') < '2026-10-13T10:00'
          ? [contact({ Level__c: 'Platinum' })]
          : [],
    };
    const refusing = Object.assign(Object.create(target) as PersonAccountOrg, {
      update: async (_object: string, records: OrgRow[]) =>
        records.map(() => ({ success: false, errors: ['UNABLE_TO_LOCK_ROW: busy'] })),
    });
    const refused = await orchestrator(refusing, {}, extra).execute(config);

    expect(refused.status).toBe('partial');
    expect(resultOf(refused, 'Contact').personContacts?.refusal).toContain('UNABLE_TO_LOCK_ROW');
    expect(resultOf(refused, 'Contact').delta?.recorded).toBeUndefined();
    expect(watermarkOf('Contact')).toBe(before);

    const next = await orchestrator(target, {}, extra).execute(config);

    expect(target.one('Account', 'LastName', 'Lovelace').Level__pc).toBe('Platinum');
    expect(next.status).toBe('success');
    expect(watermarkOf('Contact')).toBe('2026-10-13T12:00:00.000Z');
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

/** The source as an org that answers statements: these records, by their ids. */
function sourceOrg(rows: Record<string, OrgRow[]>): PersonAccountOrg {
  const org = new PersonAccountOrg();
  for (const [object, records] of Object.entries(rows)) {
    for (const { Id, ...record } of records) org.held.set(String(Id), { ...record, object });
  }
  return org;
}

/** The pairs a saved configuration keeps, as the store writes them to its file. */
function keptPairs(): SyncIdMap {
  const files = new Map<string, string>();
  return new SyncIdMap({
    storagePath: '/store',
    readFile: async (file) => {
      const text = files.get(file);
      if (text === undefined) throw Object.assign(new Error('no file'), { code: 'ENOENT' });
      return text;
    },
    writeFile: async (file, content) => void files.set(file, content),
    appendFile: async (file, content) => void files.set(file, (files.get(file) ?? '') + content),
    rename: async (from, to) => {
      files.set(to, files.get(from) ?? '');
      files.delete(from);
    },
    mkdir: async () => undefined,
    rm: async (file) => void files.delete(file),
    listFiles: async () => [],
  });
}

/** What the removal of a run keeps of the run: its configuration, and what it wrote, minutes ago. */
function keptRun(created: Record<string, string[]>, over: Partial<SyncRunKept> = {}): SyncRunKept {
  return {
    runId: 'run-1',
    configId: 'config-people',
    configName: 'People',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    startedAt: '2026-10-13T08:59:00.000Z',
    lastWrittenAt: '2026-10-13T09:00:01.000Z',
    end: { at: '2026-10-13T09:00:01.000Z', status: 'success' },
    created: Object.entries(created).map(([objectApiName, ids]) => ({ objectApiName, ids })),
    ...over,
  };
}

/** Remove a run through the removal the panel and the command line run, from an org that holds what `target` does. */
async function removed(
  target: PersonAccountOrg,
  run: SyncRunKept,
  input: Partial<Parameters<typeof removeSyncRun>[0]>,
) {
  const org = new MemoryRemovalOrg({
    Account: [
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Case', field: 'AccountId' },
    ],
    Contact: [{ childSObject: 'Case', field: 'ContactId' }],
  });
  for (const [Id, { object, ...row }] of target.held) org.add(object, { ...row, Id });
  const outcome = await removeSyncRun({
    run,
    org,
    includeChanged: false,
    store: { updateRemoval: async () => undefined },
    ...input,
  });
  for (const [id, { object }] of [...target.held]) {
    if (!org.all(object).some((row) => row.Id === id)) target.held.delete(id);
  }
  return outcome;
}

describe('SyncOrchestrator — a record that names the contact of a person account the run does not read', () => {
  const ORGS = { sourceOrgId: 'src-org', targetOrgId: 'tgt-org' };
  /** Ada's case, Bob's, and one of nobody's. */
  const ADAS = '500000000000001AAA';
  const cases = (): OrgRow[] => [
    { Id: ADAS, Subject: 'Notes', ContactId: ADA_CONTACT, AccountId: ADA },
    { Id: '500000000000002AAA', Subject: 'Bolts', ContactId: BOB, AccountId: ACME },
    { Id: '500000000000003AAA', Subject: 'Nobody', ContactId: null, AccountId: ACME },
  ];
  const THREE = [...ACCOUNTS_AND_CONTACTS, objectConfig('Case', 2)];
  /** The same people, Bob reporting to nobody. */
  const apart = (): Record<string, OrgRow[]> => ({
    ...people(),
    Contact: people().Contact.map((row) => ({ ...row, ReportsToId: null })),
  });
  /** A run of accounts, contacts and cases whose filter leaves her contact out. */
  function filtered(
    target: PersonAccountOrg,
    extra: Partial<SyncOrchestratorDeps> = {},
    rows: Record<string, OrgRow[]> = { ...people(), Case: cases() },
  ) {
    const source = sourceOrg(rows);
    const read = {
      ...rows,
      Contact: (rows.Contact ?? []).filter((row) => row.IsPersonAccount !== true),
    };
    return {
      source,
      sync: orchestrator(target, read, {
        querySourceRows: (soql) => source.query(soql),
        sourceFields: async (object) => ({ fields: source.describe(object).fields }),
        ...extra,
      }),
    };
  }
  const WITHOUT_PERSONS = THREE.map((object) =>
    object.objectApiName === 'Contact' ? { ...object, where: 'IsPersonAccount = false' } : object,
  );
  const saysNothingLeft = (run: SyncExecutionResult): void => {
    for (const { errors, lookupsLeftOut } of run.objectResults) {
      expect({ errors, lookupsLeftOut }).toEqual({ errors: [], lookupsLeftOut: undefined });
    }
  };

  it('is linked to the contact the target holds, left out of the run by its filter', async () => {
    const target = new PersonAccountOrg();
    const { copies, recorder } = memoryRecorder();
    const { sync } = filtered(target, { creations: recorder });

    const run = await sync.execute(configOf(WITHOUT_PERSONS));

    expect(target.one('Case', 'Subject', 'Notes').ContactId).toBe(adaThere(target));
    expect(target.one('Case', 'Subject', 'Nobody').ContactId ?? null).toBeNull();
    saysNothingLeft(run);
    expect(run.status).toBe('success');
    // The verification of the run reads the case's contact against hers.
    expect(copies.get(ADA_CONTACT)).toBe(adaThere(target));
  });

  it('is linked in a Sync of cases alone, whose accounts an earlier run copied', async () => {
    const target = new PersonAccountOrg();
    const idMap = keptPairs();
    await filtered(target, { idMap }).sync.execute(configOf(WITHOUT_PERSONS.slice(0, 2)));

    const { sync } = filtered(target, { idMap });
    const run = await sync.execute(configOf([objectConfig('Case', 0)]));

    expect(target.one('Case', 'Subject', 'Notes').ContactId).toBe(adaThere(target));
    saysNothingLeft(run);
  });

  it('is linked by a lookup the target requires, and by the one of a contact who reports to it', async () => {
    const target = new PersonAccountOrg();
    const rows = {
      ...people(),
      Visit__c: [{ Id: 'a01000000000001AAA', Name: 'V-1', Guest__c: ADA_CONTACT }],
    };
    const run = await filtered(target, {}, rows).sync.execute(
      configOf([...WITHOUT_PERSONS.slice(0, 2), objectConfig('Visit__c', 2)]),
    );

    expect(target.all('Visit__c')).toMatchObject([{ Guest__c: adaThere(target) }]);
    expect(target.one('Contact', 'LastName', 'Bolt').ReportsToId).toBe(adaThere(target));
    expect(run.status).toBe('success');
  });

  it('is linked to her new contact once the run that wrote the first is removed, left out by the filter', async () => {
    const target = new PersonAccountOrg();
    const idMap = keptPairs();
    const { created, recorder } = memoryRecorder();
    const rows = { ...people(), Case: cases() };
    const querySource: SyncOrchestratorDeps['querySource'] = async (_org, config) =>
      rows[config.objectApiName as keyof typeof rows].map((row) => ({ ...row }));
    await filtered(target, { idMap, creations: recorder, querySource }).sync.execute(
      configOf(THREE),
    );
    const first = adaThere(target);

    const { result } = await removed(target, keptRun(created), { links: idMap });
    expect(result.status).toBe('success');
    expect(target.held.size).toBe(0);

    const run = await filtered(target, { idMap }).sync.execute(configOf(WITHOUT_PERSONS));

    expect(adaThere(target)).not.toBe(first);
    expect(target.one('Case', 'Subject', 'Notes').ContactId).toBe(adaThere(target));
    saysNothingLeft(run);
    expect(run.status).toBe('success');
  });

  it('is linked to her new contact once the run is removed, unchanged since on a delta configuration', async () => {
    const target = new PersonAccountOrg();
    const idMap = keptPairs();
    const { created, recorder } = memoryRecorder();
    const configs = new SyncConfigStore(new ConfigStore(new InMemoryConfigStoreBackend()));
    const config = configOf(THREE, { mode: 'delta' });
    configs.save(config);
    // Person accounts alone: the run creates no contact, and her level is read on hers only.
    const rows: Record<string, OrgRow[]> = {
      Account: [account()].map(({ Level__pc: _, ...row }) => row),
      Contact: [contact()],
      Case: cases().slice(0, 1),
    };
    const extra: Partial<SyncOrchestratorDeps> = {
      idMap,
      deltaStore: configs.deltaStore(),
      deltaReads: delta().deltaReads,
      // Nothing changed since the first run: an object read as a delta answers no record.
      querySource: async (_org, { objectApiName }, read) =>
        read?.changedSince === undefined ? rows[objectApiName].map((row) => ({ ...row })) : [],
    };
    await filtered(target, { ...extra, creations: recorder }, rows).sync.execute(config);
    expect(created.Contact).toBeUndefined();

    const { result } = await removed(target, keptRun(created), { links: idMap, configs });
    expect(target.held.size).toBe(0);
    // Her contact went with her account: what it alone holds is read again too.
    expect([...(result.readWhole ?? [])].sort()).toEqual(['Account', 'Case', 'Contact']);

    const run = await filtered(target, extra, rows).sync.execute(config);

    expect(target.one('Case', 'Subject', 'Notes').ContactId).toBe(adaThere(target));
    expect(target.one('Account', 'LastName', 'Lovelace').Level__pc).toBe('Gold');
    saysNothingLeft(run);
    expect(run.status).toBe('success');
  });

  /** A target an earlier version wrote her case to without its contact, and the pairs it kept. */
  async function writtenWithout(contactId: string | null = null) {
    const target = new PersonAccountOrg();
    const idMap = keptPairs();
    const ada = target.hold('Account', asWritten(account()));
    const acme = target.hold('Account', { Name: 'Acme' });
    const bob = target.hold('Contact', { LastName: 'Bolt', AccountId: acme });
    const held = (row: OrgRow, ContactId: string | null): string =>
      target.hold('Case', { Subject: row.Subject, ContactId, AccountId: acme });
    const [adas, bobs, nobodys] = cases();
    const pairs = [held(adas, contactId), held(bobs, bob), held(nobodys, null)];
    await idMap.record('config-people', ORGS, 'Account', [
      [ACME, acme],
      [ADA, ada],
    ]);
    await idMap.record('config-people', ORGS, 'Contact', [[BOB, bob]]);
    await idMap.record(
      'config-people',
      ORGS,
      'Case',
      cases().map(({ Id }, at) => [String(Id), pairs[at]] as const),
    );
    return { target, idMap, bob };
  }

  it('is linked on the record an earlier run wrote without it, once', async () => {
    const { target, idMap } = await writtenWithout();

    const run = await filtered(target, { idMap }).sync.execute(configOf(WITHOUT_PERSONS));

    expect(target.one('Case', 'Subject', 'Notes').ContactId).toBe(adaThere(target));
    expect(target.sentOf('update', 'Case')).toHaveLength(1);
    expect(resultOf(run, 'Case').lookupsFromEarlierRuns).toEqual({
      set: 1,
      held: 0,
      kept: [],
      fields: ['ContactId'],
    });
    expect(run.status).toBe('success');

    // Emptied in the target since, by someone: the next run leaves it so.
    Object.assign(target.held.get(target.one('Case', 'Subject', 'Notes').Id) as OrgRow, {
      ContactId: null,
    });
    const { source, sync } = filtered(target, { idMap });
    const again = await sync.execute(configOf(WITHOUT_PERSONS));
    expect(target.one('Case', 'Subject', 'Notes').ContactId).toBeNull();
    expect(resultOf(again, 'Case').lookupsFromEarlierRuns).toBeUndefined();
    expect(source.asked).toEqual([]);
  });

  it('is linked on it all the same where the source’s user may not read IsPersonAccount', async () => {
    const { target, idMap } = await writtenWithout();
    const { source, sync } = filtered(target, { idMap });
    source.hide('Contact', 'IsPersonAccount');

    const run = await sync.execute(configOf(WITHOUT_PERSONS));

    expect(target.one('Case', 'Subject', 'Notes').ContactId).toBe(adaThere(target));
    expect(resultOf(run, 'Case').lookupsFromEarlierRuns).toMatchObject({ set: 1, held: 0 });
    expect(run.status).toBe('success');
  });

  it('is said not to be looked for when the source refuses the statement, and linked by the next run', async () => {
    const { target, idMap } = await writtenWithout();
    const refusing = filtered(target, {
      idMap,
      querySourceRows: async (soql) => {
        if (soql.includes('(SELECT Id FROM Contact')) {
          throw new Error('MALFORMED_QUERY: unexpected token');
        }
        return [];
      },
    });

    const run = await refusing.sync.execute(configOf(WITHOUT_PERSONS));

    expect(resultOf(run, 'Case').errors).toEqual([
      'Whether earlier runs left records without the contact of a person account could not be ' +
        'told (MALFORMED_QUERY: unexpected token): the next run looks again.',
    ]);
    expect(target.one('Case', 'Subject', 'Notes').ContactId).toBeNull();

    await filtered(target, { idMap }).sync.execute(configOf(WITHOUT_PERSONS));
    expect(target.one('Case', 'Subject', 'Notes').ContactId).toBe(adaThere(target));
  });

  it('is linked on a record the source did not change since, by a delta configuration', async () => {
    const { target, idMap } = await writtenWithout();
    const { deltaStore, deltaReads } = delta();
    // Nothing changed: the run reads no record.
    const { sync } = filtered(target, {
      idMap,
      querySource: async () => [],
      countSource: async () => 0,
      deltaStore,
      deltaReads,
    });

    const run = await sync.execute(
      configOf(
        WITHOUT_PERSONS.map((object) => ({
          ...object,
          operation: 'upsert' as const,
          externalIdField: object.objectApiName === 'Case' ? 'Id' : 'Key__c',
        })),
        { mode: 'delta' },
      ),
    );

    expect(resultOf(run, 'Case').lookupsFromEarlierRuns).toMatchObject({ set: 1 });
    expect(target.one('Case', 'Subject', 'Notes').ContactId).toBe(adaThere(target));
  });

  it('stays what someone put there meanwhile, unsaid', async () => {
    const { target, idMap, bob } = await writtenWithout('003TGT00000990AAAA');
    Object.assign(target.held.get(target.one('Case', 'Subject', 'Notes').Id) as OrgRow, {
      ContactId: bob,
    });

    const run = await filtered(target, { idMap }).sync.execute(configOf(WITHOUT_PERSONS));

    expect(target.one('Case', 'Subject', 'Notes').ContactId).toBe(bob);
    expect(target.sentOf('update', 'Case')).toEqual([]);
    expect(resultOf(run, 'Case').lookupsFromEarlierRuns).toBeUndefined();
  });

  it('is said by a dry run of the record an earlier run wrote without it, and nothing is written or kept', async () => {
    const { target, idMap } = await writtenWithout();
    const { gate, counted } = countingGate();
    const { sync } = filtered(target, { idMap, writeGate: gate });

    const simulation = await sync.simulate(configOf(WITHOUT_PERSONS));

    const said = simulation.objects.find((object) => object.objectApiName === 'Case');
    expect(said?.notes).toEqual([
      '1 record(s) an earlier run of this configuration left without ContactId: a run would set it.',
    ]);
    // Bob too, whom that version wrote without the contact he reports to.
    expect(counted[0].owedLookups).toEqual([
      { objectApiName: 'Contact', rows: 1, batchSize: 200 },
      { objectApiName: 'Case', rows: 1, batchSize: 200 },
    ]);
    expect(target.sent).toEqual([]);
    expect([...(await idMap.personsLooked('config-people', ORGS))]).toEqual([]);
  });

  it('is said of nothing by a dry run whose cases go with their contact', async () => {
    const target = new PersonAccountOrg();

    const simulation = await filtered(target).sync.simulate(configOf(WITHOUT_PERSONS));

    const said = simulation.objects.find((object) => object.objectApiName === 'Case');
    expect(said).toMatchObject({ insert: 3, refused: 0, notes: [] });
  });

  it('holds back the record when the run could not write its person account', async () => {
    const target = new PersonAccountOrg();
    const insert = target.insert;
    const refusing = Object.assign(Object.create(target) as PersonAccountOrg, {
      insert: async (object: string, records: OrgRow[]) =>
        (
          await Promise.all(
            records.map((record) =>
              object === 'Account' && record.LastName
                ? [{ success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no'] }]
                : insert(object, [record]),
            ),
          )
        ).flat(),
    });
    const rows = { ...apart(), Case: cases().map((row) => ({ ...row, AccountId: null })) };

    const run = await filtered(refusing, {}, rows).sync.execute(configOf(WITHOUT_PERSONS));

    expect(target.all('Case').map(({ Subject }) => Subject)).toEqual(['Bolts', 'Nobody']);
    expect(resultOf(run, 'Case').errors.join('\n')).toContain(
      'PARENT_REFUSED: 1 Case record held back, not sent: its ContactId names the contact of a ' +
        'person account this run could not write. The lines of Account say why',
    );
  });

  it('holds back the record when the contact could not be looked up, which the next run writes', async () => {
    const target = new PersonAccountOrg();
    const idMap = keptPairs();
    const rows = { ...apart(), Case: cases() };
    const querySourceRows = async (): Promise<never> => {
      throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
    };
    const failing = filtered(target, { idMap, querySourceRows }, rows);

    const run = await failing.sync.execute(configOf(WITHOUT_PERSONS));

    expect(resultOf(run, 'Case')).toMatchObject({ success: 2, failed: 1 });
    expect(resultOf(run, 'Case').errors.join('\n')).toMatch(
      /^PERSON_CONTACT_NOT_LOOKED_UP: 1 Case record held back, not sent: its ContactId may name .*QUERY_TIMEOUT.* Run the Sync again\.$/,
    );

    await filtered(target, { idMap }, rows).sync.execute(configOf(WITHOUT_PERSONS));
    expect(target.one('Case', 'Subject', 'Notes').ContactId).toBe(adaThere(target));
  });

  it('goes without it where the target holds no such account, as any record the target lacks', async () => {
    const target = new PersonAccountOrg();
    const rows = { ...people(), Case: cases().map((row) => ({ ...row, AccountId: null })) };

    const run = await filtered(target, {}, rows).sync.execute(configOf([objectConfig('Case', 0)]));

    expect(target.one('Case', 'Subject', 'Notes').ContactId ?? null).toBeNull();
    expect(resultOf(run, 'Case').lookupsLeftOut).toEqual([
      { records: 2, fields: ['ContactId'], reason: 'notInTarget' },
    ]);
  });

  it('asks the source nothing for a target without person accounts', async () => {
    const target = new PersonAccountOrg(false);
    const { source, sync } = filtered(target, { idMap: keptPairs() });

    await sync.execute(configOf(WITHOUT_PERSONS));

    expect(source.asked).toEqual([]);
  });

  it('counts by field the records a dry run would write without a lookup', async () => {
    const target = new PersonAccountOrg();
    const rows = {
      ...people(),
      Case: cases().map((row): OrgRow => ({ ...row, AccountId: '001000000000009AAA' })),
    };
    // One case alone names a contact the target lacks; the three, an account.
    rows.Case[1].ContactId = '003000000000009AAA';
    rows.Case[0].ContactId = null;

    const simulation = await filtered(target, {}, rows).sync.simulate(
      configOf([objectConfig('Case', 0)]),
    );

    expect(simulation.objects[0].notes).toEqual([
      '3 record(s) would be written without AccountId (3), ContactId (1): a lookup held an id ' +
        'from the source org that the target does not have, and the run writes the record ' +
        'without the lookups it did not settle.',
    ]);
  });
});
